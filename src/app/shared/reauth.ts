import bcrypt from 'bcryptjs';

const WINDOW_MS = 10 * 60 * 1000;

/** Signed in by one of these methods within the last ten minutes. */
export function signedInRecently(
  user: { sessions: any[] },
  sessionId: string | undefined,
  methods: string[]
): boolean {
  const session = user.sessions.find((s) => s.sessionId === sessionId);
  // Never a fingerprint: an access token can enrol one of those.
  if (!methods.includes(String(session?.method))) return false;
  return Date.now() - (session.createdAt?.getTime() ?? 0) < WINDOW_MS;
}

export const GOOGLE_METHODS = ['google_web', 'google_native'];

export const passwordMatches = (hash: string, given: unknown) =>
  bcrypt.compare(String(given ?? ''), hash);
