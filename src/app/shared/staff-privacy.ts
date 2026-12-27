import { Request } from 'express';
import { AuthenticatedRequest } from '../middleware/access.middleware';
import { ROLE_WEIGHTS, UserRole } from '../models/user.model';

/** What people spend and on what is shown to Admins and above; moderators get counts. */
export const seesFinancialData = (req: Request): boolean => {
  const role = (req as AuthenticatedRequest).user?.role as UserRole;
  return (ROLE_WEIGHTS[role] ?? 0) >= ROLE_WEIGHTS[UserRole.Admin];
};
