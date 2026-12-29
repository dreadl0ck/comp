import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { TrustAccessService } from '../trust-portal/trust-access.service';

/** Checks the trust portal token before an upload is read. */
@Injectable()
export class TrustAccessTokenGuard implements CanActivate {
  constructor(private readonly trustAccessService: TrustAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { token } = context.switchToHttp().getRequest<Request>().query;
    if (typeof token !== 'string' || !token) {
      throw new BadRequestException('token is required');
    }
    await this.trustAccessService.validateAccessTokenAndGetOrganizationId(
      token,
    );
    return true;
  }
}
