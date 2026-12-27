import bcrypt from 'bcryptjs';
import { Budget, User } from '../models';
import { AccountDeletionService } from '../services/account-deletion.service';
import { sessionCleanupJob } from '../jobs/session-cleanup.job';

it('finishes a deletion that failed half way', async () => {
  const user = await User.create({
    email: 'gone@retry.test',
    password: await bcrypt.hash('Retry-Me-42!', 4),
  });
  jest
    .spyOn(Budget, 'deleteMany')
    .mockRejectedValueOnce(new Error('db blip') as never);
  await expect(
    AccountDeletionService.deleteOwnAccount({
      userId: String(user._id),
      password: 'Retry-Me-42!',
      confirmation: 'DELETE',
    })
  ).rejects.toMatchObject({ code: 'DELETION_INCOMPLETE' });
  jest.restoreAllMocks();

  await sessionCleanupJob.execute();

  expect(await User.exists({ _id: user._id })).toBeNull();
});
