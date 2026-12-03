import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { env, isDevelopment, isProduction, isTest } from './shared/config/env.js';
import { connectDatabase, disconnectDatabase, prisma } from './shared/db/prisma.js';
import { runMigrations } from './shared/db/migrations.js';
import { errorHandler } from './shared/errors/error-handler.js';
import { purgeOldAuthRecords } from './modules/auth/auth.service.js';
import { authMiddleware } from './shared/middleware/auth.middleware.js';

import { authRoutes } from './modules/auth/index.js';
import { userRoutes } from './modules/users/index.js';
import { accountRoutes } from './modules/accounts/index.js';
import { categoryRoutes } from './modules/categories/index.js';
import { transactionRoutes } from './modules/transactions/index.js';
import { budgetRoutes } from './modules/budgets/index.js';
import { savingsGoalRoutes } from './modules/savings-goals/index.js';
import { recurringTransactionRoutes } from './modules/recurring-transactions/index.js';
import { notificationRoutes } from './modules/notifications/index.js';
import { dashboardRoutes } from './modules/dashboard/index.js';
import { connectionRoutes } from './modules/connections/index.js';
import { reviewRoutes } from './modules/review/index.js';
import { ruleRoutes } from './modules/rules/index.js';
import { assetRoutes } from './modules/assets/index.js';
import { recurringSeriesRoutes } from './modules/recurring-series/index.js';
import { insightRoutes } from './modules/insights/index.js';
import { investmentRoutes } from './modules/investments/index.js';
import { inboxRoutes, syncStatusRoutes } from './modules/inbox/index.js';
import { pendingRoutes } from './modules/pending/index.js';
import { WALLET_TAP_ROUTE, walletRoutes } from './modules/wallet/index.js';
import { startPendingCleanup } from './sync/pending-cleanup.js';
import { startSyncScheduler } from './sync/scheduler.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The only API routes reachable without a session. Everything else is denied by default. */
const PUBLIC_ROUTES = new Set(['GET /api/health', 'POST /api/auth/login', 'POST /api/auth/logout']);

/** Called by the iPhone Shortcut with its own Bearer token (checked in the route), not a session. */
const TOKEN_ROUTES = new Set([WALLET_TAP_ROUTE]);

export interface BuildAppOptions {
  /** Called for every registered route (used by tests to sweep all routes). */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
}

/** Header every state-changing API call must carry (a cross-site form cannot set it). */
export const CSRF_HEADER = 'x-requested-with';

/**
 * Build the Fastify application
 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: isTest
      ? false
      : {
          level: isProduction ? 'info' : 'debug',
          redact: {
            paths: [
              'req.headers.cookie',
              'req.headers.authorization',
              'req.headers["x-api-key"]',
              'res.headers["set-cookie"]',
              'password',
              '*.password',
              'clientSecret',
              '*.clientSecret',
              'apiKey',
              '*.apiKey',
            ],
            censor: '[redacted]',
          },
          transport: isProduction
            ? undefined
            : { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss Z', ignore: 'pid,hostname' } },
        },
    trustProxy: env.TRUST_PROXY,
  });

  if (options.onRoute) {
    const onRoute = options.onRoute;
    app.addHook('onRoute', (route) => onRoute({ method: route.method, url: route.url }));
  }

  await app.register(cookie);

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'",],
        fontSrc: ["'self'", 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: null,
      },
    },
    // The app may run over plain HTTP inside the LAN/VPN.
    strictTransportSecurity: false,
  });

  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
  });

  app.setErrorHandler(errorHandler);

  // ==========================================================================
  // API
  // ==========================================================================

  await app.register(
    async (api) => {
      // CSRF: SameSite=Strict cookies already stop cross-site requests; on top of that,
      // every state-changing call must carry X-Requested-With and, when the browser
      // sends an Origin, it must match the host.
      api.addHook('onRequest', async (request, reply) => {
        if (SAFE_METHODS.has(request.method)) return;
        // A Bearer token is not sent by the browser on its own, so it cannot be forged cross-site.
        if (TOKEN_ROUTES.has(`${request.method} ${request.routeOptions.url ?? request.url}`)) return;
        const origin = request.headers.origin;
        if (origin) {
          let originHost: string | null = null;
          try {
            originHost = new URL(origin).host;
          } catch {
            originHost = null;
          }
          if (originHost !== request.headers.host) {
            return reply.status(403).send({ success: false, error: { code: 'BAD_ORIGIN', message: 'Origin not allowed' } });
          }
        }
        if (!request.headers[CSRF_HEADER]) {
          return reply.status(403).send({ success: false, error: { code: 'CSRF_HEADER_MISSING', message: 'Missing X-Requested-With header' } });
        }
      });

      // Financial data is never kept by the browser or a proxy cache.
      api.addHook('onSend', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      });

      // Default-deny: runs before body validation, so unauthenticated callers learn nothing.
      const requireSession = authMiddleware();
      api.addHook('onRequest', async (request, reply) => {
        const routeUrl = request.routeOptions.url ?? request.url;
        if (PUBLIC_ROUTES.has(`${request.method} ${routeUrl}`) || TOKEN_ROUTES.has(`${request.method} ${routeUrl}`)) return;
        await requireSession(request, reply);
      });

      api.get('/health', async (_request, reply) => {
        let database = 'ok';
        try {
          await prisma.$queryRaw`SELECT 1`;
        } catch {
          database = 'error';
        }
        return reply.code(database === 'ok' ? 200 : 503).send({
          status: database === 'ok' ? 'ok' : 'degraded',
          database,
          timestamp: new Date().toISOString(),
          uptime: process.uptime(),
        });
      });

      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(userRoutes, { prefix: '/users' });
      await api.register(accountRoutes, { prefix: '/accounts' });
      await api.register(categoryRoutes, { prefix: '/categories' });
      await api.register(transactionRoutes, { prefix: '/transactions' });
      await api.register(budgetRoutes, { prefix: '/budgets' });
      await api.register(savingsGoalRoutes, { prefix: '/savings-goals' });
      await api.register(recurringTransactionRoutes, { prefix: '/recurring-transactions' });
      await api.register(notificationRoutes, { prefix: '/notifications' });
      await api.register(dashboardRoutes, { prefix: '/dashboard' });
      await api.register(connectionRoutes, { prefix: '/connections' });
      await api.register(reviewRoutes, { prefix: '/review' });
      await api.register(ruleRoutes, { prefix: '/rules' });
      await api.register(assetRoutes, { prefix: '/assets' });
      await api.register(recurringSeriesRoutes, { prefix: '/recurring-series' });
      await api.register(insightRoutes, { prefix: '/insights' });
      await api.register(investmentRoutes, { prefix: '/investments' });
      await api.register(inboxRoutes, { prefix: '/inbox' });
      await api.register(syncStatusRoutes, { prefix: '/sync' });
      await api.register(pendingRoutes, { prefix: '/pending' });
      await api.register(walletRoutes, { prefix: '/wallet' });
    },
    { prefix: '/api' },
  );

  // API docs only in development.
  if (isDevelopment) {
    await app.register(swagger, {
      openapi: { openapi: '3.0.0', info: { title: 'Recta API', version: '0.7.0' } },
    });
    await app.register(swaggerUi, { routePrefix: '/api/docs' });
  }

  // ==========================================================================
  // WEB APP (built SPA), same origin as the API
  // ==========================================================================

  const webDist = env.WEB_DIST_DIR ? resolve(env.WEB_DIST_DIR) : null;
  if (webDist && existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      // Hashed build files never change; everything else (index.html, sw.js, manifest) is revalidated
      // so an update shows up on the next load.
      cacheControl: false,
      setHeaders: (res, filePath) => {
        res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(filePath) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    app.setNotFoundHandler((request, reply) => {
      // A build file that no longer exists is a 404, never the page: a browser (or the service
      // worker) that keeps HTML in place of a script shows a blank screen.
      if (request.url.startsWith('/assets/')) {
        return reply.status(404).header('Cache-Control', 'no-store').type('text/plain').send('Not found');
      }
      if ((request.method === 'GET' || request.method === 'HEAD') && !request.url.startsWith('/api')) {
        return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
      }
      return reply.status(404).send({ success: false, error: { code: 'NOT_FOUND', message: 'Not found' } });
    });
  }

  return app;
}

/**
 * Start the server
 */
export async function startServer(): Promise<void> {
  if ((isProduction && env.MIGRATE_ON_START) || process.env.FIRST_RUN === 'true') {
    await runMigrations();
  }
  await connectDatabase();

  const app = await buildApp();
  await app.listen({ port: env.PORT, host: env.HOST });
  app.log.info(`Recta API on http://${env.HOST}:${env.PORT} (${env.NODE_ENV})`);

  startSyncScheduler(app.log);
  startPendingCleanup(app.log);

  await purgeOldAuthRecords().catch((error) => app.log.warn({ error }, 'auth cleanup failed'));
  const cleanup = setInterval(() => {
    purgeOldAuthRecords().catch((error) => app.log.warn({ error }, 'auth cleanup failed'));
  }, 6 * 3_600_000);
  cleanup.unref();

  const shutdown = async () => {
    await app.close();
    await disconnectDatabase();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
