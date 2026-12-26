import logger from './services/logger.service';
import express from 'express';
import passport from 'passport';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import compression from 'compression';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { swaggerSpec } from './config/swagger.config';
import { BRAND } from './config/brand.config';
import { conditionalCsrfProtection } from './middleware/csrf.middleware';
import routes from './routes';
import healthRoutes from './routes/health.route';
import accountPageRoutes from './routes/account-page.route';
import legalPageRoutes from './routes/legal-page.route';
import { enhancedErrorHandler } from './middleware/error-handler-enhanced';
// Import sync middleware to apply them to the correct routes only
import {
  trackSyncOperation,
  handleSyncError,
  validateSyncData,
  rateLimitSync,
  addSyncHeaders,
} from './middleware/sync.middleware';

import { corsOptions } from './config/corsConfig';
import './config/passport-config';
import dotenv from 'dotenv';
import { advancedEncryptionMiddleware } from './middleware/encryption-advanced.middleware';
import mongoSanitize from 'express-mongo-sanitize';
import { sendError } from './shared/helper';
import { exceedsDepth } from './shared/search';
import { requestLogger } from './middleware/request-logger.middleware';

dotenv.config();
function configureExpressApp(): express.Application {
  const app = express();
  const isProduction = process.env.NODE_ENV === 'production';

  // Needed for secure cookies when behind a proxy (Railway/Render/Heroku)
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      contentSecurityPolicy: false,
    })
  );

  // Enable gzip compression for all responses
  app.use(compression());

  // Request/Response logging
  app.use(requestLogger);

  app.use(passport.initialize());

  // Public HTML account pages (Google Play account-deletion URL). Mounted
  // before CORS/CSRF/encryption; see routes/account-page.route.ts.
  app.use('/account', accountPageRoutes);

  // Public Privacy Policy / Terms pages (Google Play privacy-policy URL), rendered from the
  // dashboard-managed App content. Same placement rules as the account pages.
  app.use(legalPageRoutes);

  app.use(cors(corsOptions));
  app.options(/^.*$/, cors(corsOptions));

  // Add COOP headers to allow OAuth popup communication
  app.use((req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Cross-Origin-Embedder-Policy', 'unsafe-none');
    next();
  });

  // Small default so anonymous callers (login, signup) cannot make the server
  // buffer huge bodies. Only routes that carry images or sync batches get more.
  const jsonDefault = express.json({ limit: '1mb' });
  const jsonLarge = express.json({ limit: '5mb' });
  const largeBodyPrefixes = ['/v1/receipts', '/v1/sync', '/v1/vault'];
  app.use((req, res, next) =>
    (largeBodyPrefixes.some(
      (p) => req.path === p || req.path.startsWith(`${p}/`)
    )
      ? jsonLarge
      : jsonDefault)(req, res, next)
  );
  app.use(express.urlencoded({ limit: '1mb', extended: true }));
  app.use(cookieParser());

  // Express 5 leaves req.body undefined when a request has no body; handlers expect an object.
  app.use((req, res, next) => {
    req.body ??= {};
    next();
  });

  // Sanitize data to prevent NoSQL injection
  // Note: Using direct sanitize() call instead of middleware because req.query
  // is a read-only getter in this Express version and the middleware crashes trying to reassign it.
  app.use((req: any, res: any, next: any) => {
    if (req.body && exceedsDepth(req.body, 40)) {
      return sendError(
        res,
        'Request body is nested too deeply',
        400,
        'BAD_REQUEST'
      );
    }
    if (req.body) mongoSanitize.sanitize(req.body);
    if (req.params) mongoSanitize.sanitize(req.params);
    next();
  });

  // Encryption Middleware (supports both full payload and field-level encryption)
  app.use(advancedEncryptionMiddleware);

  // Sync middleware is scoped to /v1/sync/* routes only (see routes/index.ts)

  // API Documentation (Swagger UI). Not served in production: it lists every route, admin included.
  if (!isProduction) {
    app.use(
      '/api-docs',
      swaggerUi.serve,
      swaggerUi.setup(swaggerSpec, {
        customCss: '.swagger-ui .topbar { display: none }',
        customSiteTitle: `${BRAND.productName} API Docs`,
      })
    );
  }

  // CSRF Protection (conditional - skips Bearer token routes and OAuth)
  app.use(conditionalCsrfProtection);

  // Add health routes outside of /v1 and inside /v1 just in case
  app.use('/health', healthRoutes);
  app.use('/v1/health', healthRoutes);

  app.use('/v1', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/v1', routes);
  app.use(handleSyncError);

  // 404 Handler
  app.use((req, res, next) => {
    res.status(404).json({ success: false, message: 'Endpoint not found' });
  });

  // Sentry's expressIntegration (initialised in instrument.ts) reports errors passed to
  // next(err) automatically, so no extra middleware is needed here.
  app.use(enhancedErrorHandler);

  return app;
}

export { configureExpressApp };
