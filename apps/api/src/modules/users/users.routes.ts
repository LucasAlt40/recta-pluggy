import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma, Preferences } from '../../generated/prisma/client.js';
import { prisma } from '../../shared/db/prisma.js';
import { OWNER } from '../auth/auth.service.js';

export const OWNER_ID = '00000000-0000-4000-8000-000000000002';

const widget = z.object({ id: z.string().max(40), enabled: z.boolean(), order: z.number().int().min(0) });

const preferencesSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  theme: z.enum(['light', 'dark']).optional(),
  baseCurrency: z.string().length(3).optional(),
  locale: z.string().max(10).optional(),
  country: z.string().length(2).optional(),
  dashboardPreferences: z.object({ widgets: z.array(widget), updatedAt: z.coerce.date().optional() }).optional(),
});

export async function getPreferences(): Promise<Preferences> {
  return prisma.preferences.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
}

/** The single owner, in the shape the web app's User type expects. */
export function ownerProfile(p: Preferences) {
  return {
    id: OWNER_ID,
    email: OWNER.email,
    firebaseUid: OWNER.uid,
    displayName: p.displayName,
    isPremium: true,
    onboardingCompleted: true,
    theme: p.theme,
    baseCurrency: p.baseCurrency,
    locale: p.locale,
    country: p.country,
    dashboardPreferences: p.dashboardPreferences ?? undefined,
    preferencesUpdatedAt: p.updatedAt,
    createdAt: new Date(0),
    updatedAt: p.updatedAt,
  };
}

export async function userRoutes(app: FastifyInstance) {
  app.get('/me', async () => ({ success: true, data: ownerProfile(await getPreferences()) }));

  app.put('/me/preferences', async (request) => {
    // Unknown legacy fields (onboarding, referral, recurring cron markers) are accepted and ignored.
    const input = preferencesSchema.parse(request.body);
    const data = {
      ...input,
      dashboardPreferences: input.dashboardPreferences as Prisma.InputJsonValue | undefined,
    };
    const p = await prisma.preferences.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
    return { success: true, data: ownerProfile(p) };
  });
}
