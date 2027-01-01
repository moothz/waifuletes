import { FastifyPluginAsync } from 'fastify';
import { HaremService } from '../../services/HaremService.js';
import { CharacterService } from '../../services/CharacterService.js';
import { UserLabelService } from '../../services/UserLabelService.js';
import { verifyApiKey } from '../../plugins/auth.js';
import { setAttrs } from '../../telemetry.js';

export const privateHaremRoutes: FastifyPluginAsync = async (fastify) => {
  const characterService = new CharacterService(fastify.prisma);
  const haremService = new HaremService(fastify.prisma, characterService);
  const labelService = new UserLabelService(fastify.prisma);

  fastify.addHook('preHandler', verifyApiKey);

  // Acesso compartilhado por etiqueta: o bot consulta se `viewerId` tem
  // uma etiqueta (ligada) aplicada pelo dono `userId` do harém alvo.
  fastify.get('/harem/:userId/shared-access', {
    schema: {
      description: 'Indica se o visualizador tem etiqueta compartilhada do dono (pode ver harém privado)',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        required: ['viewerId'],
        additionalProperties: false,
        properties: { viewerId: { type: 'string', minLength: 1 } },
      },
    },
    handler: async (request) => {
      const { userId } = request.params as { userId: string };
      const { viewerId } = request.query as { viewerId: string };
      return { success: true, data: { hasSharedAccess: await labelService.hasSharedHaremAccess(userId, viewerId) } };
    },
  });

  fastify.get('/harem/:userId', {
    schema: {
      description: 'Lista todos os personagens pertencentes ao harém global do usuário',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'string' } },
      },
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1, maximum: 1000, default: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          sort: { type: 'string', enum: ['keys', 'date', 'date-asc', 'rarity'], default: 'keys' },
          withoutCollection: { type: 'boolean', default: false },
          soulmate: { type: 'boolean', default: false },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const query = request.query as any;

      const withoutCol = query.withoutCollection === true || query.withoutCollection === 'true' || query.withoutCollection === 1 || query.withoutCollection === '1';
      const soulmateOnly = query.soulmate === true || query.soulmate === 'true' || query.soulmate === 1 || query.soulmate === '1';
      setAttrs({ 'waifu.harem.only_soulmates': soulmateOnly });

      const [result, user] = await Promise.all([
        haremService.getUserHarem(
          userId,
          query.page ? Number(query.page) : 1,
          query.limit ? Number(query.limit) : 20,
          query.sort || 'keys',
          withoutCol,
          undefined,
          true,
          soulmateOnly
        ),
        fastify.prisma.user.findUnique({
          where: { id: userId },
          select: { haremName: true, name: true, haremPrivate: true },
        }),
      ]);

      return reply.send({
        success: true,
        data: {
          ...result,
          haremName: user?.haremName || null,
          userName: user?.name || null,
          haremPrivate: Boolean(user?.haremPrivate),
        },
      });
    },
  });

  fastify.patch('/harem/:userId/:characterId/favorite', {
    schema: {
      description: 'Define um personagem do harém como o favorito principal em destaque (firstmarry)',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'characterId'],
        properties: {
          userId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, characterId } = request.params as { userId: string; characterId: string };
      const result = await haremService.setFavorite(userId, characterId);

      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  fastify.patch('/harem/:userId/:characterId/note', {
    schema: {
      description: 'Adiciona ou edita uma anotação pessoal para o personagem no harém',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'characterId'],
        properties: {
          userId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['note'],
        properties: {
          note: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, characterId } = request.params as { userId: string; characterId: string };
      const { note } = request.body as { note: string };

      const result = await haremService.setNote(userId, characterId, note);

      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  fastify.get('/soulmates/:userId', {
    schema: {
      description: 'Lista todos os Soulmates (personagens com 10+ keys) do usuário',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'string' } },
      },
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const soulmates = await haremService.getSoulmates(userId);

      return reply.send({
        success: true,
        data: soulmates,
      });
    },
  });

  fastify.patch('/soulmates/:userId/:characterId', {
    schema: {
      description: 'Edita o apelido (alias) ou anotação de um Soulmate',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'characterId'],
        properties: {
          userId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        properties: {
          alias: { type: 'string' },
          note: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, characterId } = request.params as { userId: string; characterId: string };
      const { alias, note } = request.body as { alias?: string; note?: string };

      const result = await haremService.updateSoulmate(userId, characterId, alias, note);

      if (!result.success) {
        return reply.status(400).send(result);
      }

      return reply.send(result);
    },
  });

  /**
   * Altera a visibilidade privada do harém do usuário
   */
  fastify.patch('/harem/:userId/privacy', {
    schema: {
      description: 'Define se o harém do usuário é privado ou público',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['isPrivate'],
        additionalProperties: false,
        properties: {
          isPrivate: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const { isPrivate } = request.body as { isPrivate: boolean };

      const user = await fastify.prisma.user.update({
        where: { id: userId },
        data: { haremPrivate: isPrivate },
      });

      return reply.send({
        success: true,
        data: {
          userId: user.id,
          haremPrivate: user.haremPrivate,
          message: user.haremPrivate ? 'Harém definido como privado.' : 'Harém definido como público.',
        },
      });
    },
  });

  /**
   * Retorna opções de fotos de um personagem no harém
   */
  fastify.get('/harem/:userId/:characterId/photos', {
    schema: {
      description: 'Retorna todas as opções de foto de um personagem no harém (fotos do catálogo e casamento)',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'characterId'],
        properties: {
          userId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, characterId } = request.params as { userId: string; characterId: string };
      const data = await haremService.getPhotoOptions(userId, characterId);
      return reply.send({ success: true, data });
    },
  });

  /**
   * Fixa a foto escolhida do personagem no harém
   */
  fastify.put('/harem/:userId/:characterId/photo', {
    schema: {
      description: 'Define a foto fixa do personagem no harém ou restaura para aleatória',
      tags: ['Harém & Coleção (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'characterId'],
        properties: {
          userId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          photo: { type: ['string', 'number', 'null'] },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, characterId } = request.params as { userId: string; characterId: string };
      const { photo } = (request.body as { photo?: string | number | null }) || {};
      const result = await haremService.setPinnedPhoto(userId, characterId, photo);
      return reply.send(result);
    },
  });
};
