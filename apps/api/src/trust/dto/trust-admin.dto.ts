import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { LocationPolicy } from '@prisma/client';

/**
 * `PATCH /trust/settings`. The ranges match the database's CHECKs, so a bad
 * value is a clear 400 here rather than a constraint error underneath.
 */
export class UpdateTrustSettingsDto {
  @IsOptional()
  @IsEnum(LocationPolicy)
  locationPolicy?: LocationPolicy;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(1000)
  maxAccuracyMeters?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  fenceMarginMeters?: number;

  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(2000)
  maxSpeedKmh?: number;
}

/** `POST /offices/:id/networks` — an address or range, as an admin types it. */
export class CreateOfficeNetworkDto {
  /** "105.127.12.242", "105.127.12.0/24", or an IPv6 equivalent. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  cidr!: string;

  /** "Main office fibre", "Backup 4G router". */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;
}
