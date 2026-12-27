import { FastifyPluginAsync } from 'fastify';
import { verifyApiKey } from '../../plugins/auth.js';
import { CollectionService } from '../../services/CollectionService.js';
import { CharacterService } from '../../services/CharacterService.js';

export const privateCollectionRoutes: FastifyPluginAsync = async (fastify) => {
  const characterService = new CharacterService(fastify.prisma, fastify.redis);
  const collectionService = new CollectionService(fastify.prisma, characterService);

  /**
   * Lista coleções do usuário
   */
  fastify.get('/user/:userId/collections', {
    preHandler: verifyApiKey,
    schema: {
      description:
        'Lista todas as coleções de waifus pertencentes a um usuário. Com filtros (q, rarity, gender, favorite), retorna em characters apenas os personagens que casam com o filtro; characterCount permanece o total da pasta e matchedCount traz a quantidade encontrada',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId'],
        properties: {
          userId: { type: 'string' },
        },
      },
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          q: { type: 'string', minLength: 1, maxLength: 100 },
          rarity: { type: 'string', minLength: 1, maxLength: 20 },
          gender: { type: 'string', minLength: 1, maxLength: 20 },
          favorite: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const query = request.query as {
        q?: string;
        rarity?: string;
        gender?: string;
        favorite?: boolean;
      };
      const data = await collectionService.listUserCollections(userId, false, query);
      return reply.send({ success: true, data });
    },
  });

  /**
   * Cria uma nova coleção para o usuário (máx 100)
   */
  fastify.post('/user/:userId/collections', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Cria uma nova coleção de personagens para o usuário (limite de 100)',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId'],
        properties: {
          userId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 50 },
          description: { type: 'string', maxLength: 200 },
          isPrivate: { type: 'boolean' },
          isLocked: { type: 'boolean' },
          seriesKeywords: {
            type: 'array',
            maxItems: 20,
            items: { type: 'string', minLength: 1, maxLength: 50 },
          },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const body = request.body as { name: string; description?: string; isPrivate?: boolean; isLocked?: boolean; seriesKeywords?: string[] };
      const result = await collectionService.createCollection(
        userId,
        body.name,
        body.description,
        body.seriesKeywords,
        { isPrivate: body.isPrivate, isLocked: body.isLocked }
      );
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Atualiza nome e/ou descrição de uma coleção (campo omitido é preservado;
   * descrição vazia limpa o campo). Reutiliza CollectionService.updateCollection.
   */
  fastify.patch('/user/:userId/collections/:collectionId', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Atualiza o nome e/ou a descrição de uma coleção do usuário',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'collectionId'],
        properties: {
          userId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 50 },
          description: { type: 'string', maxLength: 200 },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, collectionId } = request.params as { userId: string; collectionId: string };
      const { name, description } = (request.body as { name?: string; description?: string }) || {};
      const result = await collectionService.updateCollection(userId, collectionId, { name, description });
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Apaga uma coleção (os personagens permanecem no harém geral)
   */
  fastify.delete('/user/:userId/collections/:collectionId', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Remove uma coleção do usuário, desvinculando os personagens de volta ao harém geral',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'collectionId'],
        properties: {
          userId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, collectionId } = request.params as { userId: string; collectionId: string };
      const result = await collectionService.deleteCollection(userId, collectionId);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Adiciona um personagem à coleção
   */
  fastify.post('/user/:userId/collections/:collectionId/characters', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Adiciona um personagem do harém à coleção especificada',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'collectionId'],
        properties: {
          userId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['characterId'],
        additionalProperties: false,
        properties: {
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, collectionId } = request.params as { userId: string; collectionId: string };
      const { characterId } = request.body as { characterId: string };
      const result = await collectionService.addCharacterToCollection(userId, collectionId, characterId);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Remove um personagem da coleção
   */
  fastify.delete('/user/:userId/collections/:collectionId/characters/:characterId', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Remove um personagem de sua coleção atual',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'characterId'],
        properties: {
          userId: { type: 'string' },
          collectionId: { type: 'string' },
          characterId: { type: 'string' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, characterId } = request.params as { userId: string; characterId: string };
      const result = await collectionService.removeCharacterFromCollection(userId, characterId);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Remove um personagem de qualquer coleção de volta ao harém geral
   */
  fastify.delete('/user/:userId/collections/characters/:characterId', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Remove um personagem de qualquer coleção em que esteja',
      tags: ['Coleções (Privado)'],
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
      const result = await collectionService.removeCharacterFromCollection(userId, characterId);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Define (ou limpa) as palavras-chave de série de uma coleção.
   * Personagens casados cuja série case com alguma palavra-chave entram
   * automaticamente na pasta; a regra também é aplicada retroativamente
   * aos personagens do harém que ainda não estão em nenhuma coleção.
   */
  fastify.patch('/user/:userId/collections/:collectionId/rules', {
    preHandler: verifyApiKey,
    schema: {
      description:
        'Define as palavras-chave de série de uma coleção (máx 20, até 50 caracteres cada). Lista vazia remove a regra. A regra é aplicada retroativamente ao harém e a novos casamentos',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'collectionId'],
        properties: {
          userId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        required: ['series'],
        additionalProperties: false,
        properties: {
          series: {
            type: 'array',
            maxItems: 20,
            items: { type: 'string', minLength: 1, maxLength: 50 },
          },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, collectionId } = request.params as { userId: string; collectionId: string };
      const { series } = request.body as { series: string[] };
      const result = await collectionService.setCollectionSeriesRules(userId, collectionId, series);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Reordena as coleções do usuário
   */
  fastify.put('/user/:userId/collections/order', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Reordena as coleções do usuário a partir da lista ordenada de IDs',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId'],
        properties: { userId: { type: 'string' } },
      },
      body: {
        type: 'object',
        required: ['order'],
        additionalProperties: false,
        properties: {
          order: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId } = request.params as { userId: string };
      const { order } = request.body as { order: string[] };
      const updated = await collectionService.reorderCollections(userId, order);
      return reply.send({ success: true, data: updated });
    },
  });

  /**
   * Alterna a visibilidade privada da coleção
   */
  fastify.patch('/user/:userId/collections/:collectionId/privacy', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Define a privacidade da coleção (privada ou pública)',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'collectionId'],
        properties: {
          userId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          isPrivate: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, collectionId } = request.params as { userId: string; collectionId: string };
      const { isPrivate } = (request.body as { isPrivate?: boolean }) || {};
      const result = await collectionService.setCollectionPrivacy(userId, collectionId, isPrivate);
      return reply.send({ success: true, data: result });
    },
  });

  /**
   * Alterna o bloqueio da coleção (divórcio e anúncios)
   */
  fastify.patch('/user/:userId/collections/:collectionId/lock', {
    preHandler: verifyApiKey,
    schema: {
      description: 'Define o bloqueio da coleção (bloqueada ou desbloqueada); sem isLocked, alterna o estado atual',
      tags: ['Coleções (Privado)'],
      params: {
        type: 'object',
        required: ['userId', 'collectionId'],
        properties: {
          userId: { type: 'string' },
          collectionId: { type: 'string' },
        },
      },
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          isLocked: { type: 'boolean' },
        },
      },
    },
    handler: async (request, reply) => {
      const { userId, collectionId } = request.params as { userId: string; collectionId: string };
      const { isLocked } = (request.body as { isLocked?: boolean }) || {};
      const result = await collectionService.setCollectionLock(userId, collectionId, isLocked);
      return reply.send({ success: true, data: result });
    },
  });
};
