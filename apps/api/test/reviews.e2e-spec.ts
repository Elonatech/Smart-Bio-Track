import request from 'supertest';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { UserRole } from '@prisma/client';
import {
  createTestApp,
  httpServer,
  registerOrganization,
  TestContext,
} from './helpers/test-app';
import { hashPassword } from '../src/common/password.util';
import { localMoment, toDbDate } from '../src/attendance/attendance-time';
import { shiftDays } from '../src/attendance/attendance-rules';

/**
 * Phase 4 M6 — HR's review queue, against a real database.
 *
 * Flagged punches come from the website (always flagged, D14); refused
 * attempts from a phone clock-in ~2 km from the office.
 */
describe('Review queue (integration)', () => {
  let ctx: TestContext;

  const OFFICE = { latitude: 7.38, longitude: 3.94 };
  const HOME = { latitude: 7.398, longitude: 3.94, accuracyMeters: 10 };

  const api = (token: string) => ({
    get: (path: string) =>
      request(httpServer(ctx))
        .get(`/api${path}`)
        .set('Authorization', `Bearer ${token}`),
    post: (path: string, body: object = {}) =>
      request(httpServer(ctx))
        .post(`/api${path}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body),
  });

  type Person = { id: string; token: string };

  const setUp = async (suffix: string) => {
    const email = `rv-owner-${suffix}@test.local`;
    const { accessToken: ownerToken } = await registerOrganization(ctx, {
      organizationName: `Reviews ${suffix}`,
      email,
      adminName: `Owner ${suffix}`,
    });
    const owner = await ctx.prisma.user.findUniqueOrThrow({ where: { email } });
    const office = await ctx.prisma.office.create({
      data: {
        name: 'Ibadan HQ',
        organizationId: owner.organizationId,
        ...OFFICE,
      },
    });
    const person = async (role: UserRole, tag: string): Promise<Person> => {
      const e = `rv-${suffix}-${tag}@test.local`;
      const user = await ctx.prisma.user.create({
        data: {
          employeeId: `EMP-RV-${suffix}-${tag}`,
          name: `${tag} ${suffix}`,
          email: e,
          role,
          status: 'ACTIVE',
          organizationId: owner.organizationId,
          officeId: office.id,
          passwordHash: await hashPassword('Passw0rd!'),
        },
      });
      const res = await request(httpServer(ctx))
        .post('/api/auth/login')
        .send({ identifier: e, password: 'Passw0rd!' })
        .expect(200);
      return { id: user.id, token: res.body.data.accessToken as string };
    };
    return {
      organizationId: owner.organizationId,
      owner: { id: owner.id, token: ownerToken } as Person,
      hr: await person(UserRole.HR_ADMIN, 'hr'),
      emp: await person(UserRole.EMPLOYEE, 'emp'),
      person,
    };
  };

  /** Registers a phone for `p` and returns a clock-in from home: refused. */
  const refusedPhoneClockIn = async (p: Person) => {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const signWith = (key: KeyObject, c: string) =>
      sign('sha256', Buffer.from(c, 'utf8'), key).toString('base64');
    const reg = await api(p.token)
      .post('/devices/challenges', { purpose: 'REGISTER' })
      .expect(201);
    await api(p.token)
      .post('/devices', {
        challengeId: reg.body.data.id,
        publicKey: pair.publicKey
          .export({ type: 'spki', format: 'der' })
          .toString('base64'),
        signature: signWith(pair.privateKey, reg.body.data.challenge),
        platform: 'ANDROID',
      })
      .expect(201);
    const c = await api(p.token)
      .post('/devices/challenges', { purpose: 'ATTENDANCE' })
      .expect(201);
    await api(p.token)
      .post('/attendance/clock-in', {
        ...HOME,
        challengeId: c.body.data.id,
        signature: signWith(pair.privateKey, c.body.data.challenge),
      })
      .expect(403);
    return ctx.prisma.attendanceAttempt.findFirstOrThrow({
      where: { userId: p.id },
    });
  };

  /** A web punch: counted, always flagged. Returns the punch id. */
  const webPunch = async (p: Person, path: string) =>
    (await api(p.token).post(`/attendance/${path}`, {}).expect(201)).body.data
      .punch.id as string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('shows HR flagged punches and refused attempts, with evidence but no IP', async () => {
    const s = await setUp('queue');
    const punchId = await webPunch(s.emp, 'clock-in');
    const other = await s.person(UserRole.EMPLOYEE, 'other');
    const attempt = await refusedPhoneClockIn(other);

    const res = await api(s.hr.token).get('/reviews/queue').expect(200);
    const items = res.body.data.items as {
      kind: string;
      id: string;
      reasons: unknown[];
    }[];
    expect(items.map((i) => [i.kind, i.id])).toEqual(
      expect.arrayContaining([
        ['FLAGGED_PUNCH', punchId],
        ['REFUSED_ATTEMPT', attempt.id],
      ]),
    );
    expect(items.every((i) => Array.isArray(i.reasons))).toBe(true);
    // Recorded, never served (Phase 2 #32).
    expect(JSON.stringify(res.body.data)).not.toMatch(/ipAddress|127\.0\.0\.1/);

    await api(s.emp.token).get('/reviews/queue').expect(403);
  });

  it('upholding keeps the punch counting and takes it off the queue', async () => {
    const s = await setUp('uphold');
    const punchId = await webPunch(s.emp, 'clock-in');

    await api(s.hr.token)
      .post(`/reviews/punches/${punchId}`, {
        outcome: 'UPHELD',
        note: 'Confirmed by the receptionist',
      })
      .expect(201);

    const today = await api(s.emp.token).get('/attendance/today').expect(200);
    expect(today.body.data.state).toBe('CLOCKED_IN');
    const queue = await api(s.hr.token).get('/reviews/queue').expect(200);
    expect(queue.body.data.items).toHaveLength(0);
    expect(
      await ctx.prisma.auditLog.findFirst({
        where: { action: 'ATTENDANCE_REVIEWED' },
      }),
    ).toMatchObject({ actorId: s.hr.id });
  });

  it('rejecting a clock-in takes it out of the day without editing it', async () => {
    const s = await setUp('reject');
    const punchId = await webPunch(s.emp, 'clock-in');

    await api(s.hr.token)
      .post(`/reviews/punches/${punchId}`, {
        outcome: 'REJECTED',
        note: 'Was at home — confirmed by phone',
      })
      .expect(201);

    const today = await api(s.emp.token).get('/attendance/today').expect(200);
    expect(today.body.data.state).toBe('NOT_STARTED');
    expect(today.body.data.punches).toHaveLength(0);
    expect(today.body.data.summary).toBeNull();
    // The punch is still there, exactly as recorded.
    expect(
      await ctx.prisma.punchEvent.findUniqueOrThrow({ where: { id: punchId } }),
    ).toMatchObject({ decision: 'FLAGGED', type: 'CLOCK_IN' });
    // And they can clock in again.
    await webPunch(s.emp, 'clock-in');
  });

  it('refuses a rejection that would leave the day inconsistent', async () => {
    const s = await setUp('middle');
    await webPunch(s.emp, 'clock-in');
    const breakStart = await webPunch(s.emp, 'break-start');
    await webPunch(s.emp, 'break-end');

    const res = await api(s.hr.token)
      .post(`/reviews/punches/${breakStart}`, {
        outcome: 'REJECTED',
        note: 'x',
      })
      .expect(409);
    expect(res.body.message).toMatch(/inconsistent/);
  });

  it('accepting a refused attempt creates an HR punch at the original time', async () => {
    const s = await setUp('accept');
    const attempt = await refusedPhoneClockIn(s.emp);

    const res = await api(s.hr.token)
      .post(`/reviews/attempts/${attempt.id}/accept`, {
        note: 'GPS was wrong; seen at the office',
      })
      .expect(201);

    const punch = await ctx.prisma.punchEvent.findUniqueOrThrow({
      where: { id: res.body.data.punchId },
    });
    expect(punch).toMatchObject({
      source: 'HR',
      decision: 'APPROVED',
      type: 'CLOCK_IN',
      occurredAt: attempt.occurredAt,
      deviceId: null,
    });
    const today = await api(s.emp.token).get('/attendance/today').expect(200);
    expect(today.body.data.state).toBe('CLOCKED_IN');
    expect(today.body.data.summary).not.toBeNull();

    // One ruling per attempt.
    await api(s.hr.token)
      .post(`/reviews/attempts/${attempt.id}/accept`, { note: 'again' })
      .expect(409);
    // The longest test here — three accounts, a phone registration, a refused
    // attempt, two rulings — and it brushed the 30 s default on a slow
    // connection to the test database (30 Nov). Passes in isolation; the
    // limit is raised so a slow day isn't read as a failure.
  }, 60_000);

  it('refuses accepting an attempt that would double the clock-in', async () => {
    const s = await setUp('double');
    const attempt = await refusedPhoneClockIn(s.emp);
    await webPunch(s.emp, 'clock-in');

    await api(s.hr.token)
      .post(`/reviews/attempts/${attempt.id}/accept`, { note: 'x' })
      .expect(409);
  });

  it('nobody reviews their own attendance; HR can’t review HR', async () => {
    const s = await setUp('self');
    const hrPunch = await webPunch(s.hr, 'clock-in');
    const hr2 = await s.person(UserRole.HR_ADMIN, 'hr2');

    const queue = await api(s.hr.token).get('/reviews/queue').expect(200);
    expect(queue.body.data.items).toHaveLength(0);
    await api(s.hr.token)
      .post(`/reviews/punches/${hrPunch}`, { outcome: 'UPHELD', note: 'me' })
      .expect(403);
    await api(hr2.token)
      .post(`/reviews/punches/${hrPunch}`, { outcome: 'UPHELD', note: 'x' })
      .expect(403);
    await api(s.owner.token)
      .post(`/reviews/punches/${hrPunch}`, { outcome: 'UPHELD', note: 'ok' })
      .expect(201);
  });

  it('even an Owner can’t rule on their own punch', async () => {
    // Owners don't record attendance, so this punch can only exist if that
    // ever changes — which is exactly when the self-review rule is the only
    // thing left between someone and approving their own clock-in. Written
    // directly, since the punch API refuses Owners.
    const s = await setUp('ownself');
    const own = await ctx.prisma.punchEvent.create({
      data: {
        organizationId: s.organizationId,
        userId: s.owner.id,
        type: 'CLOCK_IN',
        workDate: toDbDate(localMoment(new Date(), 'Africa/Lagos').date),
        source: 'WEB',
        decision: 'FLAGGED',
      },
    });

    await api(s.owner.token)
      .post(`/reviews/punches/${own.id}`, { outcome: 'UPHELD', note: 'me' })
      .expect(403);
  });

  it("can't see or rule on another company's attendance", async () => {
    const a = await setUp('orga');
    const b = await setUp('orgb');
    const punchId = await webPunch(a.emp, 'clock-in');

    const queue = await api(b.hr.token).get('/reviews/queue').expect(200);
    expect(queue.body.data.items).toHaveLength(0);
    await api(b.owner.token)
      .post(`/reviews/punches/${punchId}`, { outcome: 'REJECTED', note: 'x' })
      .expect(404);
  });

  it('rebuilds a past day: a rejected lone clock-in leaves the person absent', async () => {
    const s = await setUp('past');
    await ctx.prisma.workRule.create({
      data: {
        organizationId: s.organizationId,
        name: 'Every day',
        isDefault: true,
        workingDays: [1, 2, 3, 4, 5, 6, 7],
        startMinutes: 480,
        endMinutes: 1020,
      },
    });
    const yesterday = shiftDays(
      localMoment(new Date(), 'Africa/Lagos').date,
      -1,
    );
    const punch = await ctx.prisma.punchEvent.create({
      data: {
        organizationId: s.organizationId,
        userId: s.emp.id,
        type: 'CLOCK_IN',
        occurredAt: new Date(`${yesterday}T09:00:00+01:00`),
        workDate: toDbDate(yesterday),
        source: 'WEB',
        decision: 'FLAGGED',
      },
    });

    await api(s.hr.token)
      .post(`/reviews/punches/${punch.id}`, { outcome: 'REJECTED', note: 'x' })
      .expect(201);

    const summary = await ctx.prisma.attendanceSummary.findUniqueOrThrow({
      where: {
        userId_workDate: { userId: s.emp.id, workDate: toDbDate(yesterday) },
      },
    });
    expect(summary.status).toBe('ABSENT');
  });

  it('needs a note for every ruling', async () => {
    const s = await setUp('note');
    const punchId = await webPunch(s.emp, 'clock-in');

    await api(s.hr.token)
      .post(`/reviews/punches/${punchId}`, { outcome: 'UPHELD' })
      .expect(400);
  });
});
