import request from 'supertest';
import { UserRole } from '@prisma/client';
import {
  createTestApp,
  httpServer,
  registerOrganization,
  TestContext,
} from './helpers/test-app';
import { hashPassword } from '../src/common/password.util';

/**
 * Phase 4 M4 — the settings the Trust Score Engine reads: the organisation's
 * location policy and thresholds, and each office's approved networks.
 */
describe('Trust settings and office networks (integration)', () => {
  let ctx: TestContext;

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
    patch: (path: string, body: object) =>
      request(httpServer(ctx))
        .patch(`/api${path}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body),
    delete: (path: string) =>
      request(httpServer(ctx))
        .delete(`/api${path}`)
        .set('Authorization', `Bearer ${token}`),
  });

  /** An organisation with one office; its first user is the Owner. */
  const setUp = async (suffix: string) => {
    const email = `ta-owner-${suffix}@test.local`;
    const { accessToken: ownerToken } = await registerOrganization(ctx, {
      organizationName: `Trust admin ${suffix}`,
      email,
      adminName: `Owner ${suffix}`,
    });
    const { organizationId } = await ctx.prisma.user.findUniqueOrThrow({
      where: { email },
    });
    const office = await ctx.prisma.office.create({
      data: {
        name: 'Ibadan HQ',
        organizationId,
        latitude: 7.38,
        longitude: 3.94,
      },
    });
    return { ownerToken, organizationId, office };
  };

  const colleague = async (
    organizationId: string,
    role: UserRole,
    suffix: string,
  ) => {
    const email = `ta-${suffix}@test.local`;
    await ctx.prisma.user.create({
      data: {
        employeeId: `EMP-TA-${suffix}`,
        name: `Colleague ${suffix}`,
        email,
        role,
        status: 'ACTIVE',
        organizationId,
        passwordHash: await hashPassword('Passw0rd!'),
      },
    });
    const res = await request(httpServer(ctx))
      .post('/api/auth/login')
      .send({ identifier: email, password: 'Passw0rd!' })
      .expect(200);
    return (res.body.data as { accessToken: string }).accessToken;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await ctx.reset();
  });

  afterAll(async () => {
    await ctx.close();
  });

  describe('office networks', () => {
    it('adds a range in standard form, lists it, and records it', async () => {
      const { ownerToken, office } = await setUp('add');

      const res = await api(ownerToken)
        .post(`/offices/${office.id}/networks`, {
          cidr: '105.127.12.242/24',
          label: 'Main fibre',
        })
        .expect(201);
      // A host address with a mask is stored as its network.
      expect(res.body.data).toMatchObject({
        cidr: '105.127.12.0/24',
        label: 'Main fibre',
      });

      const list = await api(ownerToken)
        .get(`/offices/${office.id}/networks`)
        .expect(200);
      expect(list.body.data).toHaveLength(1);

      expect(
        await ctx.prisma.auditLog.findFirst({
          where: { action: 'OFFICE_NETWORK_ADDED', targetId: res.body.data.id },
        }),
      ).toMatchObject({ targetLabel: 'Ibadan HQ: 105.127.12.0/24' });
    });

    it('stores a bare address as a single-address range', async () => {
      const { ownerToken, office } = await setUp('single');

      const res = await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.242' })
        .expect(201);
      // Postgres displays a /32 without its mask, but it IS a /32: one
      // address, not the neighbour.
      expect(res.body.data.cidr).toBe('105.127.12.242');
      const [row] = await ctx.prisma.$queryRaw<{ len: number }[]>`
        SELECT masklen(cidr) AS len FROM "OfficeNetwork" WHERE id = ${res.body.data.id as string}
      `;
      expect(row.len).toBe(32);
      // And written with its mask, it's the same network.
      await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.242/32' })
        .expect(409);
    });

    it('refuses something that is not an address', async () => {
      const { ownerToken, office } = await setUp('junk');

      await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '999.1.1.0/24' })
        .expect(400);
      await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: 'office wifi' })
        .expect(400);
    });

    it('refuses a range too broad to mean "the office"', async () => {
      const { ownerToken, office } = await setUp('broad');

      const res = await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '0.0.0.0/0' })
        .expect(400);
      expect(res.body.message).toMatch(/too broad/);
      await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.0.0.0/8' })
        .expect(400);
    });

    it('refuses a private address the server could never see', async () => {
      const { ownerToken, office } = await setUp('private');

      const res = await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '192.168.1.0/24' })
        .expect(400);
      expect(res.body.message).toMatch(/private or local/);
    });

    it('refuses the same range twice for one office', async () => {
      const { ownerToken, office } = await setUp('dup');

      await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.0/24' })
        .expect(201);
      // Written differently, same network once standardised.
      await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.9/24' })
        .expect(409);
    });

    it('lets HR manage networks but not employees', async () => {
      const { organizationId, office } = await setUp('roles');
      const hr = await colleague(organizationId, UserRole.HR_ADMIN, 'roles-hr');
      const emp = await colleague(organizationId, UserRole.EMPLOYEE, 'roles-e');

      await api(hr)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.0/24' })
        .expect(201);
      await api(emp).get(`/offices/${office.id}/networks`).expect(403);
      await api(emp)
        .post(`/offices/${office.id}/networks`, { cidr: '41.58.0.0/24' })
        .expect(403);
    });

    it("can't see or change another company's office networks", async () => {
      const a = await setUp('orga');
      const b = await setUp('orgb');

      await api(b.ownerToken)
        .post(`/offices/${a.office.id}/networks`, { cidr: '105.127.12.0/24' })
        .expect(404);
      await api(b.ownerToken)
        .get(`/offices/${a.office.id}/networks`)
        .expect(404);

      const net = await api(a.ownerToken)
        .post(`/offices/${a.office.id}/networks`, { cidr: '105.127.12.0/24' })
        .expect(201);
      await api(b.ownerToken)
        .delete(`/offices/${a.office.id}/networks/${net.body.data.id}`)
        .expect(404);
    });

    it('removes a network and records it', async () => {
      const { ownerToken, office } = await setUp('remove');
      const net = await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.0/24' })
        .expect(201);

      await api(ownerToken)
        .delete(`/offices/${office.id}/networks/${net.body.data.id}`)
        .expect(204);
      expect(await ctx.prisma.officeNetwork.count()).toBe(0);
      expect(
        await ctx.prisma.auditLog.findFirst({
          where: { action: 'OFFICE_NETWORK_REMOVED' },
        }),
      ).not.toBeNull();
    });
  });

  describe('trust settings', () => {
    it('shows the defaults, and lets the Owner change them, recording from → to', async () => {
      const { ownerToken, organizationId } = await setUp('settings');

      const before = await api(ownerToken).get('/trust/settings').expect(200);
      expect(before.body.data).toEqual({
        locationPolicy: 'EITHER',
        maxAccuracyMeters: 50,
        fenceMarginMeters: 25,
        maxSpeedKmh: 300,
        networkCount: 0,
      });

      const after = await api(ownerToken)
        .patch('/trust/settings', { maxAccuracyMeters: 80 })
        .expect(200);
      expect(after.body.data.maxAccuracyMeters).toBe(80);

      expect(
        await ctx.prisma.auditLog.findFirst({
          where: { action: 'TRUST_SETTINGS_UPDATED', targetId: organizationId },
        }),
      ).toMatchObject({ targetLabel: 'accuracy 50 → 80' });
    });

    it('refuses values outside the allowed ranges', async () => {
      const { ownerToken } = await setUp('ranges');

      await api(ownerToken)
        .patch('/trust/settings', { maxAccuracyMeters: 0 })
        .expect(400);
      await api(ownerToken)
        .patch('/trust/settings', { maxSpeedKmh: 5 })
        .expect(400);
      await api(ownerToken)
        .patch('/trust/settings', { locationPolicy: 'SOMETIMES' })
        .expect(400);
    });

    it('lets HR read the settings but not change them', async () => {
      const { organizationId } = await setUp('hrread');
      const hr = await colleague(organizationId, UserRole.HR_ADMIN, 'hrread');

      await api(hr).get('/trust/settings').expect(200);
      await api(hr)
        .patch('/trust/settings', { maxAccuracyMeters: 80 })
        .expect(403);
    });

    it('refuses BOTH until the company has an office network (D11)', async () => {
      const { ownerToken, office } = await setUp('both');

      const res = await api(ownerToken)
        .patch('/trust/settings', { locationPolicy: 'BOTH' })
        .expect(400);
      expect(res.body.message).toMatch(/at least one office network/);

      await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.0/24' })
        .expect(201);
      await api(ownerToken)
        .patch('/trust/settings', { locationPolicy: 'BOTH' })
        .expect(200);
    });

    it('refuses removing the last network while BOTH is on (D11)', async () => {
      const { ownerToken, office } = await setUp('last');
      const net = await api(ownerToken)
        .post(`/offices/${office.id}/networks`, { cidr: '105.127.12.0/24' })
        .expect(201);
      await api(ownerToken)
        .patch('/trust/settings', { locationPolicy: 'BOTH' })
        .expect(200);

      await api(ownerToken)
        .delete(`/offices/${office.id}/networks/${net.body.data.id}`)
        .expect(409);

      await api(ownerToken)
        .patch('/trust/settings', { locationPolicy: 'EITHER' })
        .expect(200);
      await api(ownerToken)
        .delete(`/offices/${office.id}/networks/${net.body.data.id}`)
        .expect(204);
    });
  });

  it('the engine uses a network added here (end to end)', async () => {
    // Web punches are always flagged, but the network signal they record is
    // the engine reading this table: PASS once the caller's range is added.
    const { organizationId, office } = await setUp('engine');
    const emp = await colleague(organizationId, UserRole.EMPLOYEE, 'engine');
    // supertest calls come from loopback, which the API refuses to add as an
    // office range (rightly) — so this one is inserted directly.
    await ctx.prisma.$executeRaw`
      INSERT INTO "OfficeNetwork" (id, "organizationId", "officeId", cidr, "updatedAt")
      VALUES (gen_random_uuid()::text, ${organizationId}, ${office.id}, '127.0.0.0/8'::inet, now())
    `;

    const res = await api(emp).post('/attendance/clock-in', {}).expect(201);
    const network = (
      res.body.data.trust.reasons as { signal: string; result: string }[]
    ).find((s) => s.signal === 'network');
    expect(network?.result).toBe('PASS');
  });
});
