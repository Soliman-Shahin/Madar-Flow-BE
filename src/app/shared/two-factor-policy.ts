/**
 * With TWO_FACTOR_REQUIRED_FOR_STAFF=true, a staff account that has not set up
 * two-factor sign-in gets no staff powers: it acts as an ordinary user until it does.
 */
export const staffTwoFactorRequired = (): boolean =>
  process.env.TWO_FACTOR_REQUIRED_FOR_STAFF === 'true';

export function effectiveRole<R extends string | undefined>(user: {
  role?: R;
  twoFactorEnabled?: boolean;
}): R | 'user' {
  const staff = !!user.role && user.role !== 'user';
  return staff && staffTwoFactorRequired() && !user.twoFactorEnabled
    ? 'user'
    : (user.role as R);
}
