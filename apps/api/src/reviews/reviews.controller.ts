import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ReviewsService } from './reviews.service';
import {
  AcceptAttemptDto,
  QueueQueryDto,
  ReviewPunchDto,
} from './dto/review.dto';

interface AuthenticatedRequest {
  user: { id: string; name: string; role: UserRole; organizationId: string };
  ip?: string;
}

/**
 * HR's review queue (PRTS FR-007; Phase 4 M6). HR Managers and Organization
 * Owners only; which people each may rule on is decided in the service.
 */
@ApiBearerAuth()
@Controller('reviews')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.HR_ADMIN)
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get('queue')
  queue(@Req() req: AuthenticatedRequest, @Query() query: QueueQueryDto) {
    return this.reviews.queue(req.user, query);
  }

  @Post('punches/:id')
  reviewPunch(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewPunchDto,
  ) {
    return this.reviews.reviewPunch(req.user, id, dto, req.ip);
  }

  @Post('attempts/:id/accept')
  acceptAttempt(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptAttemptDto,
  ) {
    return this.reviews.acceptAttempt(req.user, id, dto, req.ip);
  }
}
