import logger from '../services/logger.service';
// Allow overriding origins from environment variable (comma-separated)
const envOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// The installed apps' WebView origins. The hosted dashboard comes from ALLOWED_ORIGINS:
// never hardcode a hosting domain here, a released one can be claimed by someone else.
const appOrigins = [
  'http://localhost', // Android WebView default origin
  'https://localhost', // Capacitor Android when androidScheme is 'https'
  // Ionic/Capacitor mobile webview origins
  'capacitor://localhost',
  'ionic://localhost',
];

const allowedOrigins = new Set([...appOrigins, ...envOrigins]);

// Dev servers use any port; in production a local page on another port is not ours.
const isDevLocalhost = (origin: string) =>
  process.env.NODE_ENV !== 'production' &&
  /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

export const corsOptions = {
  origin: (
    origin: string | undefined,
    callback: (err: Error | null, allow?: boolean) => void
  ) => {
    // Allow server-to-server or non-browser requests (no origin)
    if (!origin) return callback(null, true);

    if (allowedOrigins.has(origin) || isDevLocalhost(origin)) {
      return callback(null, true);
    }

    // Temporary debug log to identify unexpected origins in production
    logger.warn(`[CORS] Blocked origin: ${origin}`);
    return callback(new Error('Not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'access-token',
    'refresh-token',
    '_id',
    'X-Requested-With',
    'X-Skip-Retry',
    'X-Silent-Error',
    'X-Auth-Transport',
    'X-Client-Platform',
    'X-Client-Device',
    'X-Auth-Persistence',
    'X-Auth-Cookie-Path',
    'X-CSRF-Token',
    'X-Auth-Retry',
  ],
  exposedHeaders: ['access-token', 'refresh-token', '_id'],
  credentials: true,
  preflightContinue: false,
  optionsSuccessStatus: 204,
};
