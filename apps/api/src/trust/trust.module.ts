import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { TrustService } from './trust.service';
import { TrustAdminService } from './trust-admin.service';
import { TrustAdminController } from './trust-admin.controller';

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [TrustAdminController],
  providers: [TrustService, TrustAdminService],
  exports: [TrustService],
})
export class TrustModule {}
