import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  PunchSource,
  ReviewOutcome,
  TrustDecision,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AttendanceService } from '../attendance/attendance.service';
import { COUNTED_PUNCH, sequenceProblem } from '../attendance/counted-punches';
import { shiftDays } from '../attendance/attendance-rules';
import {
  fromDbDate,
  localMoment,
  toDbDate,
} from '../attendance/attendance-time';
import { ROLE_AUTHORITY_MATRIX } from '../users/users.service';
import { ROLE_LABEL_PLURAL } from '../common/role-labels';
import type {
  AcceptAttemptDto,
  QueueQueryDto,
  ReviewPunchDto,
} from './dto/review.dto';

export interface ReviewCaller {
  id: string;
  name: string;
  role: UserRole;
  organizationId: string;
}

const DEFAULT_QUEUE_DAYS = 30;
const MAX_QUEUE_DAYS = 93;
const QUEUE_LIMIT = 200;

/** Same budget as the punch path — rulings take the same per-user lock. */
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

const USER_SELECT = {
  id: true,
  name: true,
  employeeId: true,
  role: true,
} satisfies Prisma.UserSelect;

/**
 * HR's review queue (PRTS FR-007; Phase 4 M6, decisions D2, D6, D7).
 *
 * Two kinds of item wait here: punches the Trust Score Engine counted but
 * flagged, and attempts it refused. HR upholds or rejects a flagged punch,
 * and may accept a refused attempt. Every ruling is an AttendanceReview —
 * append-only in the database — so a decision is never edited, and the punch
 * or attempt it rules on is never touched.
 *
 * Who may rule on whom follows staff management (ROLE_AUTHORITY_MATRIX): HR
 * Managers for Team Leads and Employees, Owners for anyone. Nobody rules on
 * their own attendance.
 *
 * The caller's IP address is not part of the evidence served here (Phase 2
 * #32: recorded, never served). The engine's reasons already say whether the
 * person was on an office network, which is the question that matters.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly attendance: AttendanceService,
  ) {}

  /**
   * Items waiting for a ruling, newest first, that THIS caller may rule on.
   * Refused attempts nobody accepts simply age out of the default window —
   * declining one needs no action, it stays refused.
   */
  async queue(caller: ReviewCaller, query: QueueQueryDto) {
    const { timezone } = await this.prisma.organization.findUniqueOrThrow({
      where: { id: caller.organizationId },
      select: { timezone: true },
    });
    const today = localMoment(new Date(), timezone).date;
    const to = query.to ?? today;
    const from = query.from ?? shiftDays(to, -(DEFAULT_QUEUE_DAYS - 1));
    for (const d of [from, to]) {
      if (shiftDays(d, 0) !== d) {
        throw new BadRequestException(`${d} is not a real date.`);
      }
    }
    if (from > to) {
      throw new BadRequestException('"from" must not be after "to".');
    }
    if (shiftDays(from, MAX_QUEUE_DAYS - 1) < to) {
      throw new BadRequestException(
        `The queue covers at most ${MAX_QUEUE_DAYS} days at a time.`,
      );
    }

    const whose: Prisma.UserWhereInput = {
      role: { in: ROLE_AUTHORITY_MATRIX[caller.role] ?? [] },
      id: { not: caller.id },
      ...(query.userId && { AND: [{ id: query.userId }] }),
    };
    const range = { gte: toDbDate(from), lte: toDbDate(to) };

    const [punches, attempts] = await Promise.all([
      this.prisma.punchEvent.findMany({
        where: {
          organizationId: caller.organizationId,
          decision: TrustDecision.FLAGGED,
          review: { is: null },
          workDate: range,
          user: whose,
        },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: QUEUE_LIMIT,
        select: {
          id: true,
          type: true,
          occurredAt: true,
          workDate: true,
          source: true,
          trustScore: true,
          trustReasons: true,
          latitude: true,
          longitude: true,
          accuracyMeters: true,
          user: { select: USER_SELECT },
        },
      }),
      this.prisma.attendanceAttempt.findMany({
        where: {
          organizationId: caller.organizationId,
          review: { is: null },
          workDate: range,
          user: whose,
        },
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        take: QUEUE_LIMIT,
        select: {
          id: true,
          type: true,
          occurredAt: true,
          workDate: true,
          source: true,
          trustScore: true,
          trustReasons: true,
          latitude: true,
          longitude: true,
          accuracyMeters: true,
          user: { select: USER_SELECT },
        },
      }),
    ]);

    const items = [
      ...punches.map((p) => present('FLAGGED_PUNCH', p)),
      ...attempts.map((a) => present('REFUSED_ATTEMPT', a)),
    ].sort(
      (a, b) =>
        b.occurredAt.getTime() - a.occurredAt.getTime() ||
        b.id.localeCompare(a.id),
    );

    return { from, to, timeZone: timezone, items };
  }

  /**
   * Upholds or rejects a flagged punch. Rejecting it takes it out of the
   * day — the summary is rebuilt without it — provided what's left still
   * makes sense as a day; otherwise HR is told which punch to deal with first.
   */
  async reviewPunch(
    caller: ReviewCaller,
    punchId: string,
    dto: ReviewPunchDto,
    ip?: string,
  ) {
    const punch = await this.prisma.punchEvent.findFirst({
      where: { id: punchId, organizationId: caller.organizationId },
      select: {
        id: true,
        type: true,
        occurredAt: true,
        workDate: true,
        decision: true,
        user: { select: USER_SELECT },
      },
    });
    if (!punch) throw new NotFoundException('Punch not found');
    this.assertMayRule(caller, punch.user);
    if (punch.decision !== TrustDecision.FLAGGED) {
      throw new BadRequestException('Only flagged punches are reviewed.');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, punch.user.id, caller.organizationId);

      if (dto.outcome === 'REJECTED') {
        const remaining = await tx.punchEvent.findMany({
          where: {
            organizationId: caller.organizationId,
            userId: punch.user.id,
            workDate: punch.workDate,
            id: { not: punch.id },
            ...COUNTED_PUNCH,
          },
          select: { type: true, occurredAt: true },
        });
        const problem = sequenceProblem(remaining);
        if (problem) {
          throw new ConflictException(
            `Rejecting this punch would leave the day inconsistent: ${problem} Review the later punches first.`,
          );
        }
      }

      const review = await this.createReview(tx, {
        organizationId: caller.organizationId,
        punchEventId: punch.id,
        outcome: dto.outcome,
        note: dto.note,
        reviewerId: caller.id,
      });

      if (dto.outcome === 'REJECTED') {
        await this.attendance.rebuildDay(
          tx,
          {
            id: punch.user.id,
            organizationId: caller.organizationId,
          },
          punch.workDate,
        );
      }

      await this.record(tx, caller, review.id, {
        label: `${punch.user.name}: ${LABEL[punch.type]} ${dto.outcome === 'UPHELD' ? 'upheld' : 'rejected'} (${dto.note})`,
        ip,
      });

      return { id: review.id, outcome: review.outcome, punchId: punch.id };
    }, TRANSACTION_OPTIONS);
  }

  /**
   * Accepts a refused attempt: a new punch is created at the attempt's
   * original time, source HR, attributed to the reviewer through the ruling
   * (D7). The attempt itself is untouched. Refused if slotting it in would
   * leave the day inconsistent — e.g. the employee already clocked in again
   * successfully after being refused.
   */
  async acceptAttempt(
    caller: ReviewCaller,
    attemptId: string,
    dto: AcceptAttemptDto,
    ip?: string,
  ) {
    const attempt = await this.prisma.attendanceAttempt.findFirst({
      where: { id: attemptId, organizationId: caller.organizationId },
      select: {
        id: true,
        type: true,
        occurredAt: true,
        workDate: true,
        latitude: true,
        longitude: true,
        accuracyMeters: true,
        trustScore: true,
        trustReasons: true,
        user: { select: USER_SELECT },
      },
    });
    if (!attempt) throw new NotFoundException('Attempt not found');
    this.assertMayRule(caller, attempt.user);

    return this.prisma.$transaction(async (tx) => {
      await this.lockUser(tx, attempt.user.id, caller.organizationId);

      const day = await tx.punchEvent.findMany({
        where: {
          organizationId: caller.organizationId,
          userId: attempt.user.id,
          workDate: attempt.workDate,
          ...COUNTED_PUNCH,
        },
        select: { type: true, occurredAt: true },
      });
      const problem = sequenceProblem([
        ...day,
        { type: attempt.type, occurredAt: attempt.occurredAt },
      ]);
      if (problem) {
        throw new ConflictException(
          `Accepting this would make the day inconsistent: ${problem}`,
        );
      }

      const reasons = Array.isArray(attempt.trustReasons)
        ? attempt.trustReasons
        : [];
      const punch = await tx.punchEvent.create({
        data: {
          organizationId: caller.organizationId,
          userId: attempt.user.id,
          type: attempt.type,
          occurredAt: attempt.occurredAt,
          workDate: attempt.workDate,
          latitude: attempt.latitude,
          longitude: attempt.longitude,
          accuracyMeters: attempt.accuracyMeters,
          source: PunchSource.HR,
          decision: TrustDecision.APPROVED,
          trustScore: attempt.trustScore,
          // What the engine saw, plus why it now counts.
          trustReasons: [
            ...reasons,
            {
              signal: 'review',
              result: 'PASS',
              reason: `Accepted by ${caller.name}: ${dto.note}`,
            },
          ] as Prisma.InputJsonValue,
        },
        select: { id: true },
      });

      const review = await this.createReview(tx, {
        organizationId: caller.organizationId,
        attendanceAttemptId: attempt.id,
        outcome: ReviewOutcome.ACCEPTED,
        note: dto.note,
        reviewerId: caller.id,
        createdPunchId: punch.id,
      });

      await this.attendance.rebuildDay(
        tx,
        {
          id: attempt.user.id,
          organizationId: caller.organizationId,
        },
        attempt.workDate,
      );

      await this.record(tx, caller, review.id, {
        label: `${attempt.user.name}: refused ${LABEL[attempt.type].toLowerCase()} accepted (${dto.note})`,
        ip,
      });

      return { id: review.id, outcome: review.outcome, punchId: punch.id };
    }, TRANSACTION_OPTIONS);
  }

  private assertMayRule(
    caller: ReviewCaller,
    subject: { id: string; role: UserRole },
  ) {
    if (subject.id === caller.id) {
      throw new ForbiddenException(
        'You can’t review your own attendance. Ask another HR Manager or the Organization Owner.',
      );
    }
    if (!(ROLE_AUTHORITY_MATRIX[caller.role] ?? []).includes(subject.role)) {
      throw new ForbiddenException(
        `${ROLE_LABEL_PLURAL[caller.role]} can’t review ${ROLE_LABEL_PLURAL[subject.role]}’ attendance.`,
      );
    }
  }

  /**
   * The same per-user lock a punch takes, so a ruling and a live punch for
   * the same person can't interleave and leave the day's summary stale.
   */
  private async lockUser(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
  ) {
    await tx.$queryRaw`
      SELECT id FROM "User"
      WHERE id = ${userId} AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;
  }

  /**
   * One ruling per punch or attempt: the unique index decides a race between
   * two reviewers, and the loser hears it plainly.
   */
  private async createReview(
    tx: Prisma.TransactionClient,
    data: Prisma.AttendanceReviewUncheckedCreateInput,
  ) {
    try {
      return await tx.attendanceReview.create({
        data,
        select: { id: true, outcome: true },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException('This has already been reviewed.');
      }
      throw e;
    }
  }

  private record(
    tx: Prisma.TransactionClient,
    caller: ReviewCaller,
    reviewId: string,
    entry: { label: string; ip?: string },
  ) {
    return this.audit.record(
      {
        organizationId: caller.organizationId,
        actor: { id: caller.id, name: caller.name, role: caller.role },
        action: 'ATTENDANCE_REVIEWED',
        targetType: 'AttendanceReview',
        targetId: reviewId,
        targetLabel: entry.label,
        ipAddress: entry.ip,
      },
      tx,
    );
  }
}

const LABEL = {
  CLOCK_IN: 'Clock-in',
  CLOCK_OUT: 'Clock-out',
  BREAK_START: 'Break start',
  BREAK_END: 'Break end',
} as const;

function present(
  kind: 'FLAGGED_PUNCH' | 'REFUSED_ATTEMPT',
  row: {
    id: string;
    type: keyof typeof LABEL;
    occurredAt: Date;
    workDate: Date;
    source: PunchSource;
    trustScore: number | null;
    trustReasons: Prisma.JsonValue;
    latitude: number | null;
    longitude: number | null;
    accuracyMeters: number | null;
    user: { id: string; name: string; employeeId: string; role: UserRole };
  },
) {
  return {
    kind,
    id: row.id,
    type: row.type,
    occurredAt: row.occurredAt,
    workDate: fromDbDate(row.workDate),
    source: row.source,
    trustScore: row.trustScore,
    reasons: row.trustReasons,
    location:
      row.latitude !== null && row.longitude !== null
        ? {
            latitude: row.latitude,
            longitude: row.longitude,
            accuracyMeters: row.accuracyMeters,
          }
        : null,
    user: {
      id: row.user.id,
      name: row.user.name,
      employeeId: row.user.employeeId,
    },
  };
}
