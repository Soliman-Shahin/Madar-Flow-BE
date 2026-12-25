import { AnalyticsReportSchedule } from '../models/analytics-report-schedule.model';
import { User, UserRole } from '../models/user.model';
import {
  AnalyticsReportScheduleInput,
  analyticsReportScheduleService as reports,
} from '../services/analytics-report-schedule.service';
import { MailService } from '../services/mail.service';

/** Scheduled analytics reports, from the staff form to the sent email. */
const NOW = new Date('2026-03-04T10:00:00.000Z'); // a Wednesday
const DUE = new Date('2026-03-09T08:00:00.000Z'); // the next Monday, 08:00 UTC
const weekly: AnalyticsReportScheduleInput = {
  frequency: 'weekly',
  weekday: 1,
  hour: 8,
  timezone: 'UTC',
  days: 7,
  comparison: 'previous',
  language: 'en',
};
const minutesAfterDue = (n: number) => new Date(DUE.getTime() + n * 60_000);
const admin = async (extra = {}) =>
  String(
    (
      await User.create({
        email: `a${Math.random()}@report.test`,
        username: `a${Math.random()}`,
        password: 'not-used',
        role: UserRole.Admin,
        emailVerified: true,
        ...extra,
      })
    )._id
  );
const saved = (id: string) => AnalyticsReportSchedule.findById(id).lean();
let send: jest.SpyInstance;
beforeEach(() => {
  send = jest.spyOn(MailService, 'sendAnalyticsReport').mockResolvedValue();
});
afterEach(() => jest.restoreAllMocks());

it('sends a due report once, then waits for the next week', async () => {
  const owner = await admin();
  const { id } = await reports.create(owner, weekly, NOW);
  expect(await reports.runDue(NOW)).toBe(0);
  // Two servers wake up together: only one may send.
  const claimed = await Promise.all([reports.runDue(DUE), reports.runDue(DUE)]);
  expect(claimed[0] + claimed[1]).toBe(1);
  expect(send).toHaveBeenCalledTimes(1);
  const [, mail, key] = send.mock.calls[0];
  expect(mail.text).toContain('Mar 2, 2026');
  expect(mail.text).toContain('Mar 8, 2026');
  expect(key).toMatch(new RegExp(`^analytics-report/${id}/`));
  expect(await saved(id)).toMatchObject({
    lastDeliveryStatus: 'sent',
    leaseUntil: null,
    nextRunAt: new Date('2026-03-16T08:00:00.000Z'),
  });
});

it('writes an Arabic report right to left, with its filters', async () => {
  const owner = await admin();
  await reports.create(
    owner,
    {
      ...weekly,
      language: 'ar',
      comparison: 'yearAgo',
      plan: 'pro' as any,
      type: 'income',
    },
    NOW
  );
  await reports.runDue(DUE);
  const { html, subject } = send.mock.calls[0][1];
  expect(subject).toBe('تقرير تحليلات مدار فلو');
  expect(html).toContain('dir="rtl"');
  expect(html).toContain('<strong>pro</strong>');
  expect(html).toContain('فترة مماثلة قبل عام');
});

it('tries a failed email again with the same key, and stops after five', async () => {
  const owner = await admin();
  const { id } = await reports.create(owner, weekly, NOW);
  send.mockRejectedValue(new Error('mail is down'));
  await reports.runDue(DUE);
  expect(await saved(id)).toMatchObject({
    active: true,
    lastDeliveryStatus: 'failed',
    consecutiveFailures: 1,
  });
  expect(await reports.runDue(minutesAfterDue(5))).toBe(0); // too early
  for (let n = 1; n < 5; n++) await reports.runDue(minutesAfterDue(15 * n));
  expect(send).toHaveBeenCalledTimes(5);
  expect(new Set(send.mock.calls.map((c) => c[2])).size).toBe(1);
  expect(await saved(id)).toMatchObject({
    active: false,
    lastDeliveryStatus: 'paused',
    lastErrorCode: 'DELIVERY_FAILED',
  });
  expect(await reports.runDue(minutesAfterDue(600))).toBe(0);
  const resumed = await reports.setActive(
    owner,
    id,
    true,
    minutesAfterDue(600)
  );
  expect(resumed).toMatchObject({ active: true, consecutiveFailures: 0 });
});

it('never sends to someone who is no longer staff', async () => {
  const owner = await admin();
  const { id } = await reports.create(owner, weekly, NOW);
  await User.updateOne({ _id: owner }, { role: UserRole.User });
  await reports.runDue(DUE);
  expect(send).not.toHaveBeenCalled();
  expect(await saved(id)).toMatchObject({
    active: false,
    lastErrorCode: 'RECIPIENT_UNAVAILABLE',
  });
});

it('keeps each person to their own schedules, five at most', async () => {
  const [owner, other] = [await admin(), await admin()];
  const made = await Promise.allSettled(
    Array.from({ length: 6 }, () => reports.create(owner, weekly, NOW))
  );
  expect(made.filter((m) => m.status === 'fulfilled')).toHaveLength(5);
  const { id } = (await reports.list(owner)).schedules[0];
  const missing = { code: 'REPORT_SCHEDULE_NOT_FOUND', statusCode: 404 };
  for (const wrong of [id, 'not-an-id']) {
    await expect(reports.update(other, wrong, weekly)).rejects.toMatchObject(
      missing
    );
    await expect(reports.setActive(other, wrong, false)).rejects.toMatchObject(
      missing
    );
    expect(await reports.cancel(other, wrong)).toBe(false);
  }
  const changed = await reports.update(
    owner,
    id,
    { ...weekly, frequency: 'monthly', weekday: undefined, monthDay: 5 },
    NOW
  );
  expect(changed).toMatchObject({
    frequency: 'monthly',
    monthDay: 5,
    weekday: null,
    nextRunAt: '2026-03-05T08:00:00.000Z',
  });
  expect(await reports.setActive(owner, id, false)).toMatchObject({
    active: false,
    lastDeliveryStatus: 'paused',
  });
  expect(await reports.cancel(owner, id)).toBe(true);
  expect(await reports.cancel(owner, id)).toBe(false);
  expect((await reports.list(owner)).schedules).toHaveLength(4);
});

it('needs a verified email and a day that fits the frequency', async () => {
  await expect(
    reports.create(await admin({ emailVerified: false }), weekly, NOW)
  ).rejects.toMatchObject({ code: 'REPORT_RECIPIENT_NOT_VERIFIED' });
  const owner = await admin();
  for (const wrong of [{ weekday: 8 }, { monthDay: 3 }, { weekday: undefined }])
    await expect(
      reports.create(owner, { ...weekly, ...wrong }, NOW)
    ).rejects.toThrow('Choose a valid weekly day or monthly date.');
});
