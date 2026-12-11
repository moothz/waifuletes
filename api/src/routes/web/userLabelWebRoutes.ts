import { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { WebSessionService } from '../../services/WebSessionService.js';
import { UserLabelService, LABEL_LIMITS } from '../../services/UserLabelService.js';
import { DomainError } from '../../errors/DomainError.js';

const idString = { type: 'string', minLength: 1, maxLength: 64 } as const;
const tokenString = { type: 'string', minLength: 1, maxLength: 200 } as const;

const ownerParams = {
  type: 'object',
  additionalProperties: false,
  required: ['publicId'],
  properties: { publicId: idString },
} as const;

const labelParams = {
  type: 'object',
  additionalProperties: false,
  required: ['publicId', 'labelId'],
  properties: { publicId: idString, labelId: idString },
} as const;

const targetParams = {
  type: 'object',
  additionalProperties: false,
  required: ['publicId', 'targetPublicId'],
  properties: { publicId: idString, targetPublicId: idString },
} as const;

const tokenQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { token: tokenString },
} as const;

const tokenBody = {
  type: 'object',
  additionalProperties: false,
  properties: { token: tokenString },
} as const;

const createLabelBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'color'],
  properties: {
    token: tokenString,
    name: { type: 'string', minLength: 1, maxLength: LABEL_LIMITS.maxNameLength },
    color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
  },
} as const;

const updateLabelBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    token: tokenString,
    name: { type: 'string', minLength: 1, maxLength: LABEL_LIMITS.maxNameLength },
    color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
  },
} as const;

const assignBody = {
  type: 'object',
  additionalProperties: false,
  required: ['targetPublicId', 'labelId'],
  properties: {
    token: tokenString,
    targetPublicId: idString,
    labelId: idString,
  },
} as const;

const searchQuery = {
  type: 'object',
  additionalProperties: false,
  required: ['q'],
  properties: { token: tokenString, q: { type: 'string', minLength: 1, maxLength: 40 } },
} as const;

export const userLabelWebRoutes: FastifyPluginAsync = async (fastify) => {
  const sessions = new WebSessionService(fastify.redis, fastify.prisma);
  const labels = new UserLabelService(fastify.prisma);

  async function sessionUserId(request: FastifyRequest): Promise<string> {
    const { publicId } = request.params as { publicId: string };
    const token = (request.body as { token?: string } | undefined)?.token ?? (request.query as { token?: string } | undefined)?.token;
    const session = await sessions.validateUserSession(publicId, token);
    if (!session.valid || !session.userId) {
      throw new DomainError('UNAUTHORIZED', 'Sessão web expirada ou inválida.', 401);
    }
    return session.userId;
  }

  fastify.get('/api/web/user/:publicId/labels', {
    schema: {
      description: 'Etiquetas do jogador e a quem cada uma foi aplicada (só o dono vê)',
      tags: ['Etiquetas (Web)'],
      params: ownerParams,
      querystring: tokenQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      return { success: true, data: await labels.list(meId) };
    },
  });

  fastify.post('/api/web/user/:publicId/labels', {
    schema: {
      description: `Cria uma etiqueta (máx. ${LABEL_LIMITS.maxLabels} por jogador, nome de até ${LABEL_LIMITS.maxNameLength} caracteres)`,
      tags: ['Etiquetas (Web)'],
      params: ownerParams,
      querystring: tokenQuery,
      body: createLabelBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { name, color } = request.body as { name: string; color: string };
      return { success: true, data: await labels.create(meId, name, color) };
    },
  });

  fastify.patch('/api/web/user/:publicId/labels/:labelId', {
    schema: {
      description: 'Renomeia ou recolora uma etiqueta própria',
      tags: ['Etiquetas (Web)'],
      params: labelParams,
      querystring: tokenQuery,
      body: updateLabelBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { labelId } = request.params as { labelId: string };
      const { name, color } = request.body as { name?: string; color?: string };
      return { success: true, data: await labels.update(meId, labelId, name, color) };
    },
  });

  fastify.delete('/api/web/user/:publicId/labels/:labelId', {
    schema: {
      description: 'Apaga uma etiqueta e remove-a de todos os jogadores etiquetados',
      tags: ['Etiquetas (Web)'],
      params: labelParams,
      querystring: tokenQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { labelId } = request.params as { labelId: string };
      await labels.remove(meId, labelId);
      return { success: true };
    },
  });

  fastify.post('/api/web/user/:publicId/labels/assign', {
    schema: {
      description: 'Aplica uma etiqueta a um jogador (substitui a etiqueta anterior do mesmo jogador)',
      tags: ['Etiquetas (Web)'],
      params: ownerParams,
      querystring: tokenQuery,
      body: assignBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { targetPublicId, labelId } = request.body as { targetPublicId: string; labelId: string };
      return { success: true, data: await labels.assign(meId, targetPublicId, labelId) };
    },
  });

  fastify.delete('/api/web/user/:publicId/labels/assign/:targetPublicId', {
    schema: {
      description: 'Remove a etiqueta aplicada a um jogador',
      tags: ['Etiquetas (Web)'],
      params: targetParams,
      querystring: tokenQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { targetPublicId } = request.params as { targetPublicId: string };
      await labels.unassign(meId, targetPublicId);
      return { success: true };
    },
  });

  fastify.get('/api/web/user/:publicId/labels/users', {
    schema: {
      description: 'Busca jogadores por nome para etiquetar (retorna publicId e nome)',
      tags: ['Etiquetas (Web)'],
      params: ownerParams,
      querystring: searchQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { q } = request.query as { q: string };
      return { success: true, data: await labels.searchUsers(meId, q) };
    },
  });
};