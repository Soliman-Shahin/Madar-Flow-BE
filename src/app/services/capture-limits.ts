import { PlanLimits } from '../types/plan.types';

/**
 * Where a transaction came from. Only the two automatic sources are counted
 * against `maxAutoCapturedPerMonth` instead of `maxTransactionsPerMonth`.
 * A row with no source (saved before this existed) is a manual one.
 */
export const TRANSACTION_SOURCES = [
  'manual',
  'receipt',
  'notification',
  'sms',
  'voice',
  'recurring',
] as const;
export type TransactionSource = (typeof TRANSACTION_SOURCES)[number];

export const AUTO_CAPTURE_SOURCES: TransactionSource[] = [
  'notification',
  'sms',
];

export const isAutoCaptureSource = (source: unknown): boolean =>
  typeof source === 'string' &&
  (AUTO_CAPTURE_SOURCES as string[]).includes(source);

type Fallback = Record<string, number | null>;

const resolve = (
  value: number | null | undefined,
  fallback: Fallback,
  planSlug: string,
  unknownPlan: number
): number | null => {
  if (value !== undefined) return value;
  return planSlug in fallback ? fallback[planSlug] : unknownPlan;
};

const ACCOUNT_FALLBACK: Fallback = {
  free: 3,
  basic: 5,
  pro: 10,
  premium: null,
  enterprise: null,
};

/**
 * How many accounts a plan allows (null = unlimited). The dashboard sets
 * `maxAccounts` per plan; the table above only covers plans that have no value.
 */
export function accountLimitFor(
  limits: Partial<PlanLimits> | undefined,
  planSlug: string
): number | null {
  return resolve(limits?.maxAccounts, ACCOUNT_FALLBACK, planSlug, 3);
}

const AUTO_FALLBACK: Fallback = {
  free: 200,
  basic: 500,
  pro: 1000,
  premium: null,
  enterprise: null,
};

/**
 * How many automatically captured transactions a plan allows per month
 * (null = unlimited).
 */
export function autoCaptureLimitFor(
  limits: Partial<PlanLimits> | undefined,
  planSlug: string
): number | null {
  return resolve(
    limits?.maxAutoCapturedPerMonth,
    AUTO_FALLBACK,
    planSlug,
    200
  );
}
