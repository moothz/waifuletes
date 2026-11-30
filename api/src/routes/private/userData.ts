import { FastifyPluginAsync } from 'fastify';
import { UserDataService } from '../../services/UserDataService.js';
import { verifyApiKey } from '../../plugins/auth.js';

const userParams = {
  type: 'object',
  required: ['userId'],
  additionalProperties: false,
  properties: { userId: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

export const privateUserDataRoutes: FastifyPluginAsync = async (fastify) => {
  const service = new UserDataService(fastify.prisma);

  fastify.addHook('preHandler', verifyApiKey);

  fastify.post('/api/private/users/:userId/erase', {
    schema: {
      description:
        'Apaga o usuário e tudo dele (harém, kakera, extrato, wishlist, mercado). Personagens casados voltam a ficar livres, sem reembolso.',
      tags: ['Usuários (Privado)'],
      params: userParams,
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      return reply.send({ success: true, data: await service.erase(userId) });
    },
  });

  fastify.post('/api/private/users/:userId/move', {
    schema: {
      description:
        'Passa tudo do usuário para outro id (a conta principal). O que o destino tinha é apagado antes, como no erase.',
      tags: ['Usuários (Privado)'],
      params: userParams,
      body: {
        type: 'object',
        required: ['to'],
        additionalProperties: false,
        properties: { to: { type: 'string', minLength: 1, maxLength: 64 } },
      },
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const { to } = request.body as { to: string };
      return reply.send({ success: true, data: await service.move(userId, to) });
    },
  });
};
