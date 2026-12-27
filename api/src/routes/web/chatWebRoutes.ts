import { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { WebSessionService } from '../../services/WebSessionService.js';
import { CharacterService } from '../../services/CharacterService.js';
import { ChatService, ChatInput, CHAT_REPORT_REASONS } from '../../services/ChatService.js';
import { DomainError } from '../../errors/DomainError.js';

const idString = { type: 'string', minLength: 1, maxLength: 64 } as const;
const tokenString = { type: 'string', minLength: 1, maxLength: 200 } as const;
const sinceString = { type: 'string', format: 'date-time' } as const;

const ownerParams = {
  type: 'object',
  additionalProperties: false,
  required: ['publicId'],
  properties: { publicId: idString },
} as const;

const peerParams = {
  type: 'object',
  additionalProperties: false,
  required: ['publicId', 'peerPublicId'],
  properties: { publicId: idString, peerPublicId: idString },
} as const;

const tokenQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { token: tokenString },
} as const;

const readQuery = {
  type: 'object',
  additionalProperties: false,
  required: ['token'],
  properties: { token: tokenString, since: sinceString, before: sinceString, beforeId: idString },
} as const;

const tokenBody = {
  type: 'object',
  additionalProperties: false,
  properties: { token: tokenString },
} as const;

const messageBody = {
  type: 'object',
  additionalProperties: false,
  properties: {
    token: tokenString,
    text: { type: 'string', maxLength: 600 },
    listingId: idString,
  },
} as const;

const reportBody = {
  type: 'object',
  additionalProperties: false,
  required: ['reason'],
  properties: {
    token: tokenString,
    reason: { type: 'string', enum: [...CHAT_REPORT_REASONS] },
  },
} as const;

const messageParams = {
  type: 'object',
  additionalProperties: false,
  required: ['publicId', 'messageId'],
  properties: { publicId: idString, messageId: idString },
} as const;

export const chatWebRoutes: FastifyPluginAsync = async (fastify) => {
  const sessions = new WebSessionService(fastify.redis, fastify.prisma);
  const chatService = new ChatService(fastify.prisma, fastify.redis, new CharacterService(fastify.prisma, fastify.redis));

  async function sessionUserId(request: FastifyRequest): Promise<string> {
    const { publicId } = request.params as { publicId: string };
    const token = (request.body as { token?: string } | undefined)?.token ?? (request.query as { token?: string })?.token;
    const session = await sessions.validateUserSession(publicId, token);
    if (!session.valid || !session.userId) {
      throw new DomainError('UNAUTHORIZED', 'Sessão web expirada ou inválida.', 401);
    }
    return session.userId;
  }

  fastify.get('/api/web/user/:publicId/chats', {
    schema: {
      description: 'Lista as conversas privadas do jogador logado, com não lidas, solicitações e bloqueados',
      tags: ['Chat (Web)'],
      params: ownerParams,
      querystring: { ...readQuery, properties: { token: tokenString } },
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      return { success: true, data: await chatService.listThreads(meId) };
    },
  });

  fastify.get('/api/web/user/:publicId/chats/with/:peerPublicId', {
    schema: {
      description: 'Estado e mensagens da conversa com outro jogador (marca as recebidas como lidas)',
      tags: ['Chat (Web)'],
      params: peerParams,
      querystring: readQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { peerPublicId } = request.params as { peerPublicId: string };
      const { since, before, beforeId } = request.query as { since?: string; before?: string; beforeId?: string };
      return { success: true, data: await chatService.getConversation(meId, peerPublicId, since, before, beforeId) };
    },
  });

  fastify.post('/api/web/user/:publicId/chats/with/:peerPublicId/messages', {
    schema: {
      description: 'Envia mensagem privada; sem conversa aberta, a primeira mensagem vira solicitação',
      tags: ['Chat (Web)'],
      params: peerParams,
      querystring: tokenQuery,
      body: messageBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { peerPublicId } = request.params as { peerPublicId: string };
      const { text, listingId } = request.body as ChatInput;
      return { success: true, data: await chatService.sendPrivate(meId, peerPublicId, { text, listingId }) };
    },
  });

  fastify.post('/api/web/user/:publicId/chats/with/:peerPublicId/accept', {
    schema: {
      description: 'Aceita a solicitação de mensagem recebida do jogador',
      tags: ['Chat (Web)'],
      params: peerParams,
      querystring: tokenQuery,
      body: tokenBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { peerPublicId } = request.params as { peerPublicId: string };
      return { success: true, data: await chatService.accept(meId, peerPublicId) };
    },
  });

  fastify.delete('/api/web/user/:publicId/chats/with/:peerPublicId', {
    schema: {
      description: 'Cancela a conversa (ou recusa/retira a solicitação); voltar a conversar exige nova solicitação',
      tags: ['Chat (Web)'],
      params: peerParams,
      querystring: tokenQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { peerPublicId } = request.params as { peerPublicId: string };
      return { success: true, data: await chatService.close(meId, peerPublicId) };
    },
  });

  fastify.post('/api/web/user/:publicId/chats/with/:peerPublicId/block', {
    schema: {
      description: 'Bloqueia o jogador: encerra a conversa e impede mensagens nos dois sentidos',
      tags: ['Chat (Web)'],
      params: peerParams,
      querystring: tokenQuery,
      body: tokenBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { peerPublicId } = request.params as { peerPublicId: string };
      return { success: true, data: await chatService.block(meId, peerPublicId) };
    },
  });

  fastify.delete('/api/web/user/:publicId/chats/with/:peerPublicId/block', {
    schema: {
      description: 'Desbloqueia o jogador',
      tags: ['Chat (Web)'],
      params: peerParams,
      querystring: tokenQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { peerPublicId } = request.params as { peerPublicId: string };
      return { success: true, data: await chatService.unblock(meId, peerPublicId) };
    },
  });

  fastify.get('/api/web/user/:publicId/chats/public', {
    schema: {
      description: 'Mensagens recentes da sala pública (só para jogadores logados)',
      tags: ['Chat (Web)'],
      params: ownerParams,
      querystring: readQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { since, before, beforeId } = request.query as { since?: string; before?: string; beforeId?: string };
      return { success: true, data: await chatService.getPublicRoom(meId, since, before, beforeId) };
    },
  });

  fastify.post('/api/web/user/:publicId/chats/public/messages', {
    schema: {
      description: 'Envia mensagem na sala pública',
      tags: ['Chat (Web)'],
      params: ownerParams,
      querystring: tokenQuery,
      body: messageBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { text, listingId } = request.body as ChatInput;
      return { success: true, data: await chatService.sendPublic(meId, { text, listingId }) };
    },
  });

  fastify.delete('/api/web/user/:publicId/chats/public/messages/:messageId', {
    schema: {
      description: 'Apaga uma mensagem própria da sala pública',
      tags: ['Chat (Web)'],
      params: {
        type: 'object',
        additionalProperties: false,
        required: ['publicId', 'messageId'],
        properties: { publicId: idString, messageId: idString },
      },
      querystring: tokenQuery,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { messageId } = request.params as { messageId: string };
      return { success: true, data: await chatService.deletePublic(meId, messageId) };
    },
  });

  fastify.post('/api/web/user/:publicId/chats/messages/:messageId/report', {
    schema: {
      description: 'Denuncia uma mensagem (privada ou da sala pública) para a moderação',
      tags: ['Chat (Web)'],
      params: messageParams,
      body: reportBody,
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { messageId } = request.params as { messageId: string };
      const { reason } = request.body as { reason: string };
      return { success: true, data: await chatService.reportMessage(meId, messageId, reason) };
    },
  });

  fastify.get('/api/web/user/:publicId/chats/mentions', {
    schema: {
      description: 'Sugestões para @personagem: seu harém, depois o do outro jogador, depois o catálogo (máx. 5)',
      tags: ['Chat (Web)'],
      params: ownerParams,
      querystring: {
        type: 'object',
        additionalProperties: false,
        required: ['token', 'q'],
        properties: { token: tokenString, q: { type: 'string', maxLength: 40 }, peer: idString },
      },
    },
    handler: async (request) => {
      const meId = await sessionUserId(request);
      const { q, peer } = request.query as { q: string; peer?: string };
      return { success: true, data: await chatService.searchMentions(meId, q, peer) };
    },
  });
};
