export const CONSENT_VERSIONS = {
  terms: '2026-12-16',
  privacy: '2026-12-16',
} as const;
// Installed app builds still send this one. The text they show is the published one, so the
// current version is what gets recorded.
const OLDER_VERSION = '2026-09-01';
export function validateNewAccountConsent(input: any): boolean {
  return (
    input.termsAccepted === true &&
    input.privacyAccepted === true &&
    [CONSENT_VERSIONS.terms, OLDER_VERSION].includes(input.termsVersion) &&
    [CONSENT_VERSIONS.privacy, OLDER_VERSION].includes(input.privacyVersion)
  );
}
export function assertNewAccountConsent(input: any): void {
  if (!validateNewAccountConsent(input)) {
    const error = new Error('Current Terms and Privacy consent is required');
    (error as any).statusCode = 400;
    (error as any).code = 'CONSENT_REQUIRED';
    throw error;
  }
}
export function consentFields() {
  const acceptedAt = new Date();
  return {
    termsAcceptedAt: acceptedAt,
    termsVersion: CONSENT_VERSIONS.terms,
    privacyAcceptedAt: acceptedAt,
    privacyVersion: CONSENT_VERSIONS.privacy,
  };
}
