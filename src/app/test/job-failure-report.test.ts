import * as Sentry from '@sentry/node';
import { jobRuns } from '../jobs/job-runs';

jest.mock('@sentry/node', () => ({ captureException: jest.fn() }));

// Job errors never reach the Express handler, so the registry has to report them.
it('reports a failed job, thrown or swallowed', async () => {
  const thrown = new Error('thrown');
  const swallowed = new Error('swallowed');
  await jobRuns.track('reportThrown', async () => {
    throw thrown;
  });
  await jobRuns.track('reportSwallowed', async () => {
    jobRuns.fail('reportSwallowed', swallowed);
  });
  expect(Sentry.captureException).toHaveBeenCalledWith(thrown);
  expect(Sentry.captureException).toHaveBeenCalledWith(swallowed);
});
