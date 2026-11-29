import { z } from 'zod';

const booleanFromString = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

const envSchema = z.object({
  DATABASE_URL: z.string().url(),

  PORT: z.coerce.number().default(3000),
  // Interface to listen on. 127.0.0.1 keeps it local; use 0.0.0.0 to serve the LAN/VPN.
  HOST: z.string().default('127.0.0.1'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

  // Session lifetime in minutes (absolute, never extended by activity).
  SESSION_TTL_MINUTES: z.coerce.number().int().min(1).max(24 * 60).default(30),
  // Only enable when running behind a reverse proxy (Caddy) that sets X-Forwarded-*.
  TRUST_PROXY: booleanFromString,

  // Folder with the built web app (apps/web/dist). When set, the API also serves the SPA.
  WEB_DIST_DIR: z.string().optional(),

  RATE_LIMIT_MAX: z.coerce.number().default(process.env.NODE_ENV === 'production' ? 300 : 1000),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60000),

  FIRST_RUN: z.coerce.boolean().optional(),
  // Production applies pending migrations on start. The Docker setup turns this off: a separate
  // one-shot container migrates first, and the app only starts if it succeeds.
  MIGRATE_ON_START: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),

  // Pluggy (Meu Pluggy app credentials). Without them, bank sync is off.
  PLUGGY_CLIENT_ID: z.string().optional(),
  PLUGGY_CLIENT_SECRET: z.string().optional(),
  PLUGGY_BASE_URL: z.string().url().default('https://api.pluggy.ai'),
  // Cron expression for the background check (default: every 3 hours at minute 17).
  SYNC_CRON: z.string().default('17 */3 * * *'),
  // false = never talk to Pluggy: no schedule, no check on login, no manual sync.
  SYNC_ENABLED: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
});

function validateEnv() {
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    console.error('❌ Invalid environment variables:');
    Object.entries(fieldErrors).forEach(([field, errors]) => {
      console.error(`  - ${field}: ${errors?.join(', ') || 'invalid'}`);
    });
    process.exit(1);
  }

  return parsed.data;
}

export const env = validateEnv();

export const isProduction = env.NODE_ENV === 'production';
export const isDevelopment = env.NODE_ENV === 'development';
export const isTest = env.NODE_ENV === 'test';
