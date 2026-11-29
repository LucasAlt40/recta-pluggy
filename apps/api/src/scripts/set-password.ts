#!/usr/bin/env tsx
/**
 * Sets (or replaces) the access password and signs out every open session.
 *
 *   npm run set-password            # prompts twice, input hidden
 *   RECTA_PASSWORD=... npm run set-password   # non-interactive (avoid: ends up in shell history)
 */
import 'dotenv/config';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { MIN_PASSWORD_LENGTH } from '../modules/auth/password.js';
import { setPassword } from '../modules/auth/auth.service.js';
import { prisma } from '../shared/db/prisma.js';

function askHidden(question: string): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

async function main() {
  let password = process.env.RECTA_PASSWORD ?? '';
  if (!password) {
    password = await askHidden('Nova senha: ');
    const again = await askHidden('Repita a senha: ');
    if (password !== again) {
      console.error('As senhas não conferem.');
      process.exit(1);
    }
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`A senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`);
    process.exit(1);
  }
  await setPassword(password);
  console.log('Senha definida. Todas as sessões abertas foram encerradas.');
}

main()
  .catch((error) => {
    console.error('Falha ao definir a senha:', error instanceof Error ? error.message : error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
