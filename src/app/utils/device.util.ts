/** Anything with Express's req.get(header) — keeps the helpers easy to test. */
type HeaderReader = { get(name: string): string | string[] | undefined };

export type ClientPlatform = 'web' | 'android' | 'ios';

/** Platform the app says it runs on (native apps send x-client-platform). */
export function clientPlatform(req: HeaderReader): ClientPlatform {
  const value = String(req.get('x-client-platform') ?? '');
  return value === 'android' || value === 'ios' ? value : 'web';
}

/**
 * The name a native app says its device has (X-Client-Device, URL-encoded), e.g.
 * "Galaxy S25 Ultra". Only native apps are believed; the value is cleaned to one
 * short line. A browser has no such header and is described by its User-Agent.
 */
export function declaredDevice(req: HeaderReader): string | undefined {
  if (clientPlatform(req) === 'web') return undefined;
  const raw = String(req.get('x-client-device') ?? '');
  if (!raw || raw.length > 400) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  const cleaned = decoded
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // a name is text, never an expression: no leading "$" (defence in depth; the
    // renewal also stores it as a $literal)
    .replace(/^\$+/, '')
    .trim()
    .slice(0, 60);
  return cleaned || undefined;
}

/**
 * A short, human label for the device that signed in, so a user with two
 * browsers (or two phones) can tell the sessions apart. Built from the
 * User-Agent only; nothing precise (no IP, no full UA) is stored.
 */
export function describeDevice(req: HeaderReader): string | undefined {
  const declared = declaredDevice(req);
  if (declared) return declared;
  const ua = String(req.get('user-agent') || '');
  if (!ua) return undefined;

  const android = /Android[^;)]*;\s*([^;)]+?)(?:\sBuild|\)|;)/.exec(ua);
  const model = android?.[1]?.trim();
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /iPhone|iPad|iPod/i.test(ua)
    ? 'iOS'
    : /Android/i.test(ua)
    ? 'Android'
    : /Mac OS X|Macintosh/i.test(ua)
    ? 'macOS'
    : /CrOS/i.test(ua)
    ? 'ChromeOS'
    : /Linux/i.test(ua)
    ? 'Linux'
    : undefined;

  const browser = /Edg(?:e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
    ? 'Opera'
    : /Firefox\/|FxiOS\//.test(ua)
    ? 'Firefox'
    : /Chrome\/|CriOS\//.test(ua)
    ? 'Chrome'
    : /Safari\//.test(ua)
    ? 'Safari'
    : undefined;

  let label: string | undefined;
  if (model && os === 'Android' && model !== 'K') {
    // an Android app's "Chrome" is only its WebView: name the phone alone
    const native = clientPlatform(req) !== 'web';
    label = `${model}${browser && !native ? ` · ${browser}` : ''}`;
  } else if (browser && os) {
    label = `${browser} on ${os}`;
  } else {
    label = browser || os;
  }
  return label ? label.slice(0, 60) : undefined;
}
