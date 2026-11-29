import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Applies pending Prisma migrations (production start or FIRST_RUN=true). */
export async function runMigrations(): Promise<void> {
  const { stdout, stderr } = await execFileAsync('npx', ['prisma', 'migrate', 'deploy'], { maxBuffer: 10 * 1024 * 1024 });
  if (stdout) console.log(stdout.trim());
  if (stderr && !stderr.includes('Already up to date')) console.warn(stderr.trim());
}
