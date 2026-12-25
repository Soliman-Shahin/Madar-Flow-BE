/**
 * Emergency: turn two-factor sign-in off for an account locked out of it
 * (lost phone and recovery codes). Its sessions are ended.
 *
 *   npm run reset:2fa -- someone@yourdomain.com
 */
import { config } from 'dotenv';
import { connectToDB } from '../db';
import { User } from '../models/user.model';
import { TwoFactorService } from '../services/two-factor.service';
import { UserService } from '../services/user.service';
import { maskEmail, normalizeEmail } from '../shared/email';
import logger from '../services/logger.service';

config();

async function resetTwoFactor() {
  const email = normalizeEmail(process.argv[2]);
  if (!email) throw new Error('Usage: npm run reset:2fa -- <email>');
  await connectToDB();
  const user = await User.findOne({ email });
  if (!user) throw new Error('No such account');
  await TwoFactorService.disable(user._id);
  await UserService.endAllAccess(user, 'two_factor_reset');
  logger.info(`Two-factor sign-in turned off for ${maskEmail(email)}`);
}

resetTwoFactor().then(
  () => process.exit(0),
  (error) => {
    logger.error(error.message);
    process.exit(1);
  }
);
