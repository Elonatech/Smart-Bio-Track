import { Injectable } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { ListAuditLogsDto } from './dto/list-audit-logs.dto';

/**
 * Every action worth answering for later.
 *
 * A union rather than a Prisma enum: Phase 3 adds CLOCK_IN, PUNCH_APPROVED,
 * DEVICE_REVOKED and more, and an enum would mean a database migration per
 * action. This keeps the write side type-safe — a typo is a compile error —
 * while the column stays a plain string.
 */
export const AUDIT_ACTIONS = [
  'USER_PROVISIONED',
  'USER_SUSPENDED',
  'USER_RESTORED',
  'USER_DELETED',
  'INVITATION_RESENT',
  // Details changed on an existing staff record — name, role, department or
  // office (#30). Distinct from the status actions because it answers a
  // different question: not "was this person switched off" but "was what the
  // record says about them altered, and by whom". A role change recorded only
  // as a generic update would be invisible in the one place it matters.
  'USER_UPDATED',
  // Brought back from DELETED (#23). Deliberately NOT reusing USER_RESTORED,
  // which means un-suspended. Conflating them would leave the trail unable to
  // distinguish "their access was switched back on" from "somebody who had
  // been removed from the company was given an account again" — two events of
  // very different weight, and the second is the one an auditor asks about.
  'USER_REINSTATED',
  // The first entry no person performs. Written by the system when repeated
  // failed sign-ins lock an account (#9), which is precisely the kind of event
  // an administrator needs to see without anyone having thought to report it:
  // one locked account is a forgotten password, thirty in an hour is an attack.
  'USER_LOCKED_OUT',
  // Attendance (Phase 3). One action per punch type rather than a single
  // PUNCH_RECORDED, so the trail can be filtered to "every clock-in this
  // week" without reading inside a payload. targetType is PunchEvent and
  // targetId the punch, so each entry points at the evidence it describes.
  'CLOCK_IN',
  'CLOCK_OUT',
  'BREAK_START',
  'BREAK_END',
  // Configuration that decides how attendance is judged (Phase 3 M2). These
  // matter in a dispute as much as the punches do: "was I late?" depends on
  // what the rule said, and who changed it, and when.
  'WORK_RULE_CREATED',
  'WORK_RULE_UPDATED',
  'WORK_RULE_DELETED',
  'HOLIDAY_CREATED',
  'HOLIDAY_UPDATED',
  'HOLIDAY_DELETED',
  'ORGANIZATION_UPDATED',
  // Written by the end-of-day job (M6), one per organisation per day it
  // changed, with no actor ("System"). The label carries the counts — how many
  // were marked absent, how many left a day unfinished.
  'ATTENDANCE_DAY_CLOSED',
  // A phone bound to an employee, and released from them (Phase 4, D4).
  // targetType is Device; the label names the person and the phone, because
  // "whose phone, and which one" is the question a buddy-punching dispute
  // turns on.
  'DEVICE_REGISTERED',
  'DEVICE_REVOKED',
  // A punch the Trust Score Engine refused (Phase 4 M3, D6). targetType is
  // AttendanceAttempt, which holds the evidence; the punch never existed.
  'ATTENDANCE_REJECTED',
  // What the engine judges against (Phase 4 M4). A refusal on Tuesday is
  // explained by what the policy and the office's networks were on Tuesday,
  // so changes to either are as much evidence as the punches.
  'TRUST_SETTINGS_UPDATED',
  'OFFICE_NETWORK_ADDED',
  'OFFICE_NETWORK_REMOVED',
  // HR's ruling on a flagged punch or a refused attempt (Phase 4 M6, D7).
  // targetType is AttendanceReview; the label names the person, the punch,
  // the outcome and the reviewer's note.
  'ATTENDANCE_REVIEWED',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Who did it. Absent for actions the system takes on its own. */
export interface AuditActor {
  id: string;
  name: string;
  role: UserRole;
}

export interface AuditEntry {
  organizationId: string;
  actor: AuditActor | null;
  action: AuditAction;
  targetType?: string;
  targetId?: string;
  /** How the target read at the time — a name, not an id to resolve later. */
  targetLabel?: string;
  ipAddress?: string;
}

/**
 * The minimum a Prisma transaction client needs to expose for `record` to run
 * inside it. Typed this narrowly so the method accepts both `PrismaService`
 * and the `tx` handed to a `$transaction` callback.
 */
type AuditWriter = {
  auditLog: {
    create: (args: { data: Prisma.AuditLogUncheckedCreateInput }) => unknown;
  };
};

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes one audit row.
   *
   * **Call this inside the same transaction as the action it describes.** Every
   * caller passes its `tx`, which means a failed audit write rolls the action
   * back with it. That is deliberate and it is the whole point: an audit trail
   * with gaps is worse than useless, because it invites the assumption that
   * anything missing never happened. Better to refuse the suspension than to
   * perform one nobody can account for.
   *
   * There is no update and no delete. Not because nothing needs them, but
   * because an append-only table is the only kind whose contents can be relied
   * on in a dispute.
   */
  record(entry: AuditEntry, tx?: AuditWriter): unknown {
    const client = tx ?? (this.prisma as unknown as AuditWriter);

    return client.auditLog.create({
      data: {
        organizationId: entry.organizationId,
        actorId: entry.actor?.id ?? null,
        // "System" rather than null, so a reader never has to guess whether a
        // blank actor means an automated action or a bug.
        actorName: entry.actor?.name ?? 'System',
        actorRole: entry.actor?.role ?? null,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        targetLabel: entry.targetLabel ?? null,
        ipAddress: entry.ipAddress ?? null,
      },
    });
  }

  /**
   * One page of an organization's trail, newest first.
   *
   * Scoped by organizationId like every other list in the system — one tenant's
   * admin reading another's audit trail would be a worse leak than the staff
   * directory, since this records what people did rather than merely who they
   * are.
   */
  async findAll(organizationId: string, query: ListAuditLogsDto) {
    const { page, limit } = query;
    const search = query.q?.trim();

    const where: Prisma.AuditLogWhereInput = {
      organizationId,
      ...(query.action ? { action: query.action } : {}),
      ...(search
        ? {
            OR: [
              { actorName: { contains: search, mode: 'insensitive' } },
              { targetLabel: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        // createdAt alone is not deterministic — two rows written inside the
        // same transaction share a timestamp, and would shuffle between pages.
        // Same reasoning as the user list; see the log's load-bearing section.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          createdAt: true,
          actorId: true,
          actorName: true,
          actorRole: true,
          action: true,
          targetType: true,
          targetId: true,
          targetLabel: true,
          // `ipAddress` is deliberately NOT selected (#32).
          //
          // It is still recorded on every entry — the column stays on the
          // model and `record()` still writes it — because "thirty failed
          // sign-ins from one address" is a question a security
          // investigation needs answerable, and #9's lockout entries are
          // where it gets asked.
          //
          // It is not *served*. The audit screen stopped displaying the IP on
          // 30 Sep 2026 for privacy, and leaving it in this select meant the
          // value still reached every super admin's browser and sat in their
          // network tab — the screen clean, the payload not. Hiding a field
          // in the UI while shipping it over the wire is not privacy, it is
          // the appearance of it.
          //
          // Reachable by a direct database query when somebody genuinely
          // needs it. See the log's load-bearing section before adding it
          // back here.
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return {
      items,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }
}
