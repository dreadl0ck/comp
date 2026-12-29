import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module';
import { DeferredBodyInterceptor } from '../utils/body-limits';
import { AuditLogController } from './audit-log.controller';
import { AuditLogInterceptor } from './audit-log.interceptor';

@Module({
  imports: [AuthModule],
  controllers: [AuditLogController],
  providers: [
    // Same list, so that the audit log below sees large bodies as well.
    {
      provide: APP_INTERCEPTOR,
      useClass: DeferredBodyInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditLogInterceptor,
    },
  ],
})
export class AuditModule {}
