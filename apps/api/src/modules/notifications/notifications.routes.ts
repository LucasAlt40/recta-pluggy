import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../../shared/db/prisma.js';
import { NotFoundError } from '../../shared/errors/index.js';

const status = z.enum(['UNREAD', 'READ', 'ARCHIVED']);
const idParam = z.object({ notificationId: z.string().uuid() });

export async function notificationRoutes(app: FastifyInstance) {
  app.get('/', async (request) => {
    const q = z
      .object({ status: status.optional(), limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).default(0) })
      .parse(request.query);
    const where = q.status ? { status: q.status } : { status: { not: 'ARCHIVED' as const } };
    const [data, total] = await Promise.all([
      prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, take: q.limit, skip: q.offset }),
      prisma.notification.count({ where }),
    ]);
    return { success: true, data, pagination: { total, limit: q.limit, offset: q.offset, hasMore: q.offset + data.length < total } };
  });

  app.get('/unread/count', async () => ({ success: true, data: { count: await prisma.notification.count({ where: { status: 'UNREAD' } }) } }));

  app.get('/:notificationId', async (request) => {
    const { notificationId } = idParam.parse(request.params);
    const n = await prisma.notification.findUnique({ where: { id: notificationId } });
    if (!n) throw new NotFoundError('Notification');
    return { success: true, data: n };
  });

  app.post('/:notificationId/read', async (request) => {
    const { notificationId } = idParam.parse(request.params);
    const n = await prisma.notification.update({ where: { id: notificationId }, data: { status: 'READ', readAt: new Date() } });
    return { success: true, data: n };
  });

  app.post('/read-all', async () => {
    const { count } = await prisma.notification.updateMany({ where: { status: 'UNREAD' }, data: { status: 'READ', readAt: new Date() } });
    return { success: true, data: { count } };
  });

  app.patch('/:notificationId/status', async (request) => {
    const { notificationId } = idParam.parse(request.params);
    const body = z.object({ status }).parse(request.body);
    const n = await prisma.notification.update({
      where: { id: notificationId },
      data: { status: body.status, ...(body.status === 'READ' ? { readAt: new Date() } : {}), ...(body.status === 'ARCHIVED' ? { archivedAt: new Date() } : {}) },
    });
    return { success: true, data: n };
  });

  app.delete('/:notificationId', async (request) => {
    const { notificationId } = idParam.parse(request.params);
    await prisma.notification.delete({ where: { id: notificationId } });
    return { success: true, data: { id: notificationId } };
  });
}
