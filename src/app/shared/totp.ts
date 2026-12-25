import crypto from 'crypto';

/** RFC 6238 time-based codes (SHA-1, 6 digits, 30 s): what authenticator apps read. */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_STEP_SECONDS = 30;

export function base32Encode(bytes: Buffer): string {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((chunk) => ALPHABET[parseInt(chunk.padEnd(5, '0'), 2)])
    .join('');
}

export function base32Decode(text: string): Buffer {
  const bits = [...text]
    .map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}

export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto
    .createHmac('sha1', new Uint8Array(base32Decode(secret)))
    .update(new Uint8Array(counter))
    .digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const number = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

/** The time step the code belongs to (one step of clock drift either way), or null. */
export function matchTotp(
  secret: string,
  code: string,
  now = Date.now()
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / 1000 / TOTP_STEP_SECONDS);
  const given = new Uint8Array(Buffer.from(code));
  for (const step of [current, current - 1, current + 1]) {
    const expected = new Uint8Array(Buffer.from(totpAt(secret, step)));
    if (crypto.timingSafeEqual(expected, given)) return step;
  }
  return null;
}
