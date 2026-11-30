import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { LocationPolicy, Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService, type AuditAction } from '../audit/audit.service';
import type {
  CreateOfficeNetworkDto,
  UpdateTrustSettingsDto,
} from './dto/trust-admin.dto';

export interface TrustAdminCaller {
  id: string;
  name: string;
  role: UserRole;
  organizationId: string;
}

/**
 * The narrowest office ranges worth calling "the office" (Phase 4 M4). A /16
 * is 65,536 IPv4 addresses — already a whole ISP block in places — and
 * anything wider would approve half a city as "on the office network".
 */
const MIN_PREFIX = { 4: 16, 6: 48 } as const;

/**
 * What the server can never see as a caller's address: private, loopback,
 * link-local and carrier-grade NAT space. Behind Vercel and Render the API
 * only ever sees the office's PUBLIC address, so a range from this list could
 * never match — refusing it saves an admin from a setting that silently does
 * nothing.
 */
const NON_PUBLIC = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '100.64.0.0/10',
  '::1/128',
  'fc00::/7',
  'fe80::/10',
];

const NETWORK_SELECT = {
  id: true,
  cidr: true,
  label: true,
  createdAt: true,
} satisfies Prisma.OfficeNetworkSelect;

/**
 * The settings the Trust Score Engine reads (Phase 4 M4): the organisation's
 * location policy and thresholds, and each office's approved networks.
 *
 * Every query is scoped to the caller's organisation. The one rule that spans
 * tables lives here, because the database can't express it (D11): an
 * organisation can't require BOTH location and network while it has no
 * networks — that would refuse every phone clock-in — and so can't remove its
 * last network while BOTH is on.
 */
@Injectable()
export class TrustAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getSettings(organizationId: string) {
    const [org, networkCount] = await Promise.all([
      this.prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: {
          locationPolicy: true,
          trustMaxAccuracyMeters: true,
          trustFenceMarginMeters: true,
          trustMaxSpeedKmh: true,
        },
      }),
      this.prisma.officeNetwork.count({ where: { organizationId } }),
    ]);
    return {
      locationPolicy: org.locationPolicy,
      maxAccuracyMeters: org.trustMaxAccuracyMeters,
      fenceMarginMeters: org.trustFenceMarginMeters,
      maxSpeedKmh: org.trustMaxSpeedKmh,
      networkCount,
    };
  }

  async updateSettings(
    caller: TrustAdminCaller,
    dto: UpdateTrustSettingsDto,
    ip?: string,
  ) {
    const before = await this.getSettings(caller.organizationId);

    if (
      dto.locationPolicy === LocationPolicy.BOTH &&
      before.networkCount === 0
    ) {
      throw new BadRequestException(
        'Add at least one office network before requiring both location and network — otherwise every phone clock-in would be refused.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.organization.update({
        where: { id: caller.organizationId },
        data: {
          ...(dto.locationPolicy !== undefined && {
            locationPolicy: dto.locationPolicy,
          }),
          ...(dto.maxAccuracyMeters !== undefined && {
            trustMaxAccuracyMeters: dto.maxAccuracyMeters,
          }),
          ...(dto.fenceMarginMeters !== undefined && {
            trustFenceMarginMeters: dto.fenceMarginMeters,
          }),
          ...(dto.maxSpeedKmh !== undefined && {
            trustMaxSpeedKmh: dto.maxSpeedKmh,
          }),
        },
      });

      // Name what changed, from → to: "why was I refused on Tuesday?" turns
      // on what the policy said that day, and who changed it.
      const changes = (
        [
          ['policy', before.locationPolicy, dto.locationPolicy],
          ['accuracy', before.maxAccuracyMeters, dto.maxAccuracyMeters],
          ['margin', before.fenceMarginMeters, dto.fenceMarginMeters],
          ['speed', before.maxSpeedKmh, dto.maxSpeedKmh],
        ] as const
      )
        .filter(([, from, to]) => to !== undefined && to !== from)
        .map(([name, from, to]) => `${name} ${from} → ${to}`);

      await this.record(tx, caller, 'TRUST_SETTINGS_UPDATED', {
        targetType: 'Organization',
        targetId: caller.organizationId,
        label: changes.length ? changes.join(', ') : 'no change',
        ip,
      });
    });

    return this.getSettings(caller.organizationId);
  }

  async listNetworks(organizationId: string, officeId: string) {
    await this.officeIn(organizationId, officeId);
    return this.prisma.officeNetwork.findMany({
      where: { organizationId, officeId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: NETWORK_SELECT,
    });
  }

  async addNetwork(
    caller: TrustAdminCaller,
    officeId: string,
    dto: CreateOfficeNetworkDto,
    ip?: string,
  ) {
    const office = await this.officeIn(caller.organizationId, officeId);
    const cidr = await this.canonicalRange(dto.cidr);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const network = await tx.officeNetwork.create({
          data: {
            organizationId: caller.organizationId,
            officeId,
            cidr,
            label: dto.label ?? null,
          },
          select: NETWORK_SELECT,
        });
        await this.record(tx, caller, 'OFFICE_NETWORK_ADDED', {
          targetType: 'OfficeNetwork',
          targetId: network.id,
          label: `${office.name}: ${cidr}`,
          ip,
        });
        return network;
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(
          `${cidr} is already listed for ${office.name}.`,
        );
      }
      throw e;
    }
  }

  async removeNetwork(
    caller: TrustAdminCaller,
    officeId: string,
    networkId: string,
    ip?: string,
  ) {
    const office = await this.officeIn(caller.organizationId, officeId);

    await this.prisma.$transaction(async (tx) => {
      const network = await tx.officeNetwork.findFirst({
        where: {
          id: networkId,
          officeId,
          organizationId: caller.organizationId,
        },
        select: { id: true, cidr: true },
      });
      if (!network) throw new NotFoundException('Network not found');

      const org = await tx.organization.findUniqueOrThrow({
        where: { id: caller.organizationId },
        select: { locationPolicy: true },
      });
      const remaining = await tx.officeNetwork.count({
        where: { organizationId: caller.organizationId },
      });
      if (org.locationPolicy === LocationPolicy.BOTH && remaining <= 1) {
        throw new ConflictException(
          'This is the last office network while both location and network are required. Switch the policy to "either" first, or add another network.',
        );
      }

      await tx.officeNetwork.delete({ where: { id: network.id } });
      await this.record(tx, caller, 'OFFICE_NETWORK_REMOVED', {
        targetType: 'OfficeNetwork',
        targetId: network.id,
        label: `${office.name}: ${network.cidr}`,
        ip,
      });
    });
  }

  /**
   * Validates an address or range and returns it in standard form, using
   * Postgres's own inet parser — the same one the engine's `<<=` test uses,
   * so what's accepted here is exactly what will be matched. A host address
   * with a mask ("105.127.12.242/24") becomes its network ("105.127.12.0/24");
   * a bare address is a single-address range, which Postgres displays
   * without its "/32" (or "/128") — "105.127.12.242".
   */
  private async canonicalRange(input: string): Promise<string> {
    let row:
      | { canonical: string; family: 4 | 6; prefix: number; nonPublic: boolean }
      | undefined;
    try {
      [row] = await this.prisma.$queryRaw<
        {
          canonical: string;
          family: 4 | 6;
          prefix: number;
          nonPublic: boolean;
        }[]
      >`
        SELECT network(${input.trim()}::inet)::text AS canonical,
               family(${input.trim()}::inet) AS family,
               masklen(${input.trim()}::inet) AS prefix,
               ${input.trim()}::inet <<= ANY (${NON_PUBLIC}::inet[]) AS "nonPublic"
      `;
    } catch {
      throw new BadRequestException(
        `"${input}" is not an IP address or range. Use a form like 105.127.12.0/24 or 105.127.12.242.`,
      );
    }
    if (!row) throw new BadRequestException('Could not read that address.');

    if (row.prefix < MIN_PREFIX[row.family]) {
      throw new BadRequestException(
        `/${row.prefix} is too broad to identify an office (narrowest allowed: /${MIN_PREFIX[row.family]}).`,
      );
    }
    if (row.nonPublic) {
      throw new BadRequestException(
        `${row.canonical} is a private or local address. Use your office's public address — the one whatismyip.com shows from the office.`,
      );
    }
    return row.canonical;
  }

  private async officeIn(organizationId: string, officeId: string) {
    const office = await this.prisma.office.findFirst({
      where: { id: officeId, organizationId },
      select: { id: true, name: true },
    });
    if (!office) throw new NotFoundException('Office not found');
    return office;
  }

  private record(
    tx: Prisma.TransactionClient,
    caller: TrustAdminCaller,
    action: AuditAction,
    entry: { targetType: string; targetId: string; label: string; ip?: string },
  ) {
    return this.audit.record(
      {
        organizationId: caller.organizationId,
        actor: { id: caller.id, name: caller.name, role: caller.role },
        action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        targetLabel: entry.label,
        ipAddress: entry.ip,
      },
      tx,
    );
  }
}
