import { z } from 'zod';

export const signUpSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  username: z.string().trim().min(2).max(50).optional(),
  termsAccepted: z.literal(true),
  privacyAccepted: z.literal(true),
  termsVersion: z.string(),
  privacyVersion: z.string(),
});

/** An admin creates an account for someone else, so there is no terms acceptance here. */
export const adminCreateUserSchema = signUpSchema.pick({
  email: true,
  password: true,
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
  trustedDevice: z.string().max(64).optional(),
});
