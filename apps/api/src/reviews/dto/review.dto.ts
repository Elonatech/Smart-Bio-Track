import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

/** `GET /reviews/queue` — what HR wants to see. */
export class QueueQueryDto {
  /** One person's items only. */
  @IsOptional()
  @IsUUID()
  userId?: string;

  /** YYYY-MM-DD, local dates. Defaults: the last 30 days. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

/** `POST /reviews/punches/:id` — HR's ruling on a flagged punch. */
export class ReviewPunchDto {
  @IsIn(['UPHELD', 'REJECTED'])
  outcome!: 'UPHELD' | 'REJECTED';

  /** Required, so every ruling says why — it is the answer to a dispute. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note!: string;
}

/** `POST /reviews/attempts/:id/accept` — HR accepts a refused attempt. */
export class AcceptAttemptDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note!: string;
}
