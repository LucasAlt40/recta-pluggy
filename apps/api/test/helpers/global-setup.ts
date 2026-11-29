import { execSync } from 'node:child_process';

/**
 * Applies all migrations to the test database once per run.
 * The test database is created by docker/postgres-init (npm run db:up).
 */
export default function setup() {
  const url = process.env.TEST_DATABASE_URL ?? 'postgresql://recta:recta@localhost:5432/recta_test_v2';
  execSync('npx prisma migrate deploy', {
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: url },
  });
}
