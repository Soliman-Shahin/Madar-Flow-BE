import { AuditLog } from '../models';
import { AuditAction } from '../models/audit-log.model';
import {
  AuditLogRetentionJob,
  DEFAULT_AUDIT_LOG_RETENTION_DAYS,
  MIN_AUDIT_LOG_RETENTION_DAYS,
  resolveAuditLogRetentionDays,
} from '../jobs/audit-log-retention.job';

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

describe('audit log retention', () => {
  it('resolves the retention period with a safe lower bound', () => {
    expect(resolveAuditLogRetentionDays(undefined)).toBe(
      DEFAULT_AUDIT_LOG_RETENTION_DAYS
    );
    expect(resolveAuditLogRetentionDays('not-a-number')).toBe(
      DEFAULT_AUDIT_LOG_RETENTION_DAYS
    );
    expect(resolveAuditLogRetentionDays('180')).toBe(180);
    expect(resolveAuditLogRetentionDays('1')).toBe(
      MIN_AUDIT_LOG_RETENTION_DAYS
    );
  });

  it('deletes only logs older than the retention period', async () => {
    await AuditLog.create([
      { action: AuditAction.USER_LOGIN, timestamp: daysAgo(400) },
      { action: AuditAction.USER_LOGIN, timestamp: daysAgo(366) },
      { action: AuditAction.USER_LOGIN, timestamp: daysAgo(364) },
      { action: AuditAction.USER_LOGIN, timestamp: daysAgo(1) },
    ] as any);

    const deleted = await new AuditLogRetentionJob().execute(365);

    expect(deleted).toBe(2);
    expect(await AuditLog.countDocuments()).toBe(2);
  });
});
