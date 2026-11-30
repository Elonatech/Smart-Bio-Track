import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { TrustAdminService } from './trust-admin.service';
import {
  CreateOfficeNetworkDto,
  UpdateTrustSettingsDto,
} from './dto/trust-admin.dto';

interface AuthenticatedRequest {
  user: { id: string; name: string; role: UserRole; organizationId: string };
  ip?: string;
}

/**
 * The settings the Trust Score Engine reads (Phase 4 M4).
 *
 * HR Managers can see the policy and manage office networks — they're the
 * ones fielding "why was I refused?". Changing the policy itself is the
 * Organization Owner's, like every other company-wide setting.
 */
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.HR_ADMIN)
export class TrustAdminController {
  constructor(private readonly trustAdmin: TrustAdminService) {}

  @Get('trust/settings')
  getSettings(@Req() req: AuthenticatedRequest) {
    return this.trustAdmin.getSettings(req.user.organizationId);
  }

  @Patch('trust/settings')
  @Roles(UserRole.SUPER_ADMIN)
  updateSettings(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateTrustSettingsDto,
  ) {
    return this.trustAdmin.updateSettings(req.user, dto, req.ip);
  }

  @Get('offices/:officeId/networks')
  listNetworks(
    @Req() req: AuthenticatedRequest,
    @Param('officeId', ParseUUIDPipe) officeId: string,
  ) {
    return this.trustAdmin.listNetworks(req.user.organizationId, officeId);
  }

  @Post('offices/:officeId/networks')
  addNetwork(
    @Req() req: AuthenticatedRequest,
    @Param('officeId', ParseUUIDPipe) officeId: string,
    @Body() dto: CreateOfficeNetworkDto,
  ) {
    return this.trustAdmin.addNetwork(req.user, officeId, dto, req.ip);
  }

  @Delete('offices/:officeId/networks/:networkId')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeNetwork(
    @Req() req: AuthenticatedRequest,
    @Param('officeId', ParseUUIDPipe) officeId: string,
    @Param('networkId', ParseUUIDPipe) networkId: string,
  ) {
    return this.trustAdmin.removeNetwork(req.user, officeId, networkId, req.ip);
  }
}
