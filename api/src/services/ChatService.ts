import { Prisma, PrismaClient, ChatMessage, ChatMessageKind, ChatReportReason, ChatReportStatus } from '@prisma/client';
import type { Redis } from 'ioredis';
import { DomainError } from '../errors/DomainError.js';
import { CharacterService } from './CharacterService.js';
import { NotificationService } from './NotificationService.js';
import { TelegramNotificationService } from './TelegramNotificationService.js';
import {
  BLOCK_SECONDS,
  BLOCK_DURATIONS,
  type SuggestionBlockDuration,
} from './SuggestionService.js';
import { withBusinessSpan, withSpan, userIdAttr, setAttrs } from '../telemetry.js';

export const CHAT_LIMITS = {
  maxLength: 500,
  maxMentions: 5,
  pageSize: 50,
  overlapMs: 5000,
  listSize: 100,
  mentionResults: 5,
} as const;

const RATE_LIMITS = {
  dm: { limit: 30, windowSec: 60 },
  request: { limit: 10, windowSec: 3600 },
  public: { limit: 6, windowSec: 30 },
  report: { limit: 10, windowSec: 3600 },
} as const;

type RateLimitKind = keyof typeof RATE_LIMITS;

/** Motivos curtos que o jogador escolhe ao denunciar. O texto livre nao entra aqui. */
export const CHAT_REPORT_REASONS = [
  'SPAM',
  'HARASSMENT',
  'SCAM',
  'INAPPROPRIATE',
  'OTHER',
] as const satisfies readonly ChatReportReason[];

export const REPORT_REASON_LABELS: Record<ChatReportReason, string> = {
  SPAM: 'Spam',
  HARASSMENT: 'Assedio',
  SCAM: 'Golpe',
  INAPPROPRIATE: 'Conteudo inadequado',
  OTHER: 'Outro',
};

const REPORT_ACTION_STATUS = {
  delete: 'DELETED',
  block: 'BLOCKED',
  dismiss: 'DISMISSED',
} as const satisfies Record<string, ChatReportStatus>;

/** Tempos de bloqueio do chat: os mesmos do bloqueio por sugestao (BLOCK_SECONDS). */
export const CHAT_BLOCK_DURATIONS = BLOCK_DURATIONS;
export type ChatBlockDuration = SuggestionBlockDuration;

export interface ChatBlockInfo {
  userId: string;
  duration: ChatBlockDuration;
  blockedAt: string;
  expiresAt: string | null;
  reason: string;
  moderatedBy: string;
}

export const MENTION_TOKEN = /\[\[c:(\d{1,9})\]\]/g;

export type ChatState = 'none' | 'pending_out' | 'pending_in' | 'active';

export interface ChatInput {
  text?: string;
  listingId?: string;
}

type PreparedMessage = { kind: ChatMessageKind; body: string; listingId?: string };

type PublicPerson = { publicId: string; name: string };

export function normalizeBody(raw: string | undefined): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function countMentions(body: string): number {
  return (body.match(MENTION_TOKEN) || []).length;
}

export class ChatService {
  private notifications: NotificationService;
  private telegramService: TelegramNotificationService;

  constructor(
    private prisma: PrismaClient,
    private redis: Redis,
    private characterService: CharacterService
  ) {
    this.notifications = new NotificationService(prisma);
    this.telegramService = new TelegramNotificationService(redis);
  }

  private pair(a: string, b: string) {
    return a < b ? { userLowId: a, userHighId: b } : { userLowId: b, userHighId: a };
  }

  private stateOf(thread: { status: string; requesterId: string } | null, meId: string): ChatState {
    if (!thread) return 'none';
    if (thread.status === 'ACTIVE') return 'active';
    return thread.requesterId === meId ? 'pending_out' : 'pending_in';
  }

  private async findPeer(meId: string, peerPublicId: string) {
    const peer = await this.prisma.user.findUnique({
      where: { publicId: peerPublicId },
      select: { id: true, publicId: true, name: true },
    });
    if (!peer) throw new DomainError('USER_NOT_FOUND', 'Jogador não encontrado.', 404);
    if (peer.id === meId) throw new DomainError('CHAT_SELF', 'Você não pode conversar consigo mesmo.', 400);
    return peer;
  }

  private async blockFlags(meId: string, peerId: string) {
    const rows = await this.prisma.chatBlock.findMany({
      where: {
        OR: [
          { blockerId: meId, blockedId: peerId },
          { blockerId: peerId, blockedId: meId },
        ],
      },
      select: { blockerId: true },
    });
    return {
      blockedByMe: rows.some((r) => r.blockerId === meId),
      blockedMe: rows.some((r) => r.blockerId === peerId),
    };
  }

  /**
   * Bloqueio aplicado pela moderacao. Mesmo mecanismo e mesmos tempos do bloqueio por
   * sugestao (`SuggestionService.blockUserFromSuggestions`): chave no Redis por id interno
   * e por publicId, com TTL nos temporarios e sem TTL no `forever`.
   */
  private async adminBlockInfo(userKey: string): Promise<ChatBlockInfo | null> {
    const raw = await this.redis.get(`chat:block:${userKey}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as ChatBlockInfo;
    } catch {
      return null;
    }
  }

  private async assertNotModerationBlocked(userId: string) {
    const info = await this.adminBlockInfo(userId);
    if (!info) return;
    const when = info.expiresAt
      ? ` ate ${new Date(info.expiresAt).toLocaleString('pt-BR')}`
      : ' permanentemente';
    throw new DomainError('CHAT_MODERATION_BLOCKED', `Voce esta bloqueado do chat${when}.`, 403);
  }

  private async rateLimit(kind: RateLimitKind, userId: string) {
    const { limit, windowSec } = RATE_LIMITS[kind];
    const key = `chat:rl:${kind}:${userId}`;
    const results = await this.redis.multi().incr(key).expire(key, windowSec, 'NX').exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    if (count > limit) {
      throw new DomainError('CHAT_RATE_LIMITED', 'Muitas mensagens em pouco tempo. Espere um pouco e tente de novo.', 429);
    }
  }

  private async prepareMessage(authorId: string, input: ChatInput): Promise<PreparedMessage> {
    const body = normalizeBody(input.text);
    const mentions = countMentions(body);
    if (mentions > CHAT_LIMITS.maxMentions) {
      throw new DomainError('CHAT_TOO_MANY_MENTIONS', `Marque no máximo ${CHAT_LIMITS.maxMentions} personagens por mensagem.`);
    }
    if (body.replace(MENTION_TOKEN, '@').length > CHAT_LIMITS.maxLength) {
      throw new DomainError('CHAT_MESSAGE_TOO_LONG', `A mensagem pode ter no máximo ${CHAT_LIMITS.maxLength} caracteres.`);
    }
    setAttrs({ 'waifu.chat.mentions': mentions });

    if (input.listingId) {
      const listing = await this.prisma.marketListing.findUnique({
        where: { id: input.listingId },
        select: { userId: true, status: true },
      });
      if (!listing || listing.userId !== authorId || listing.status !== 'ACTIVE') {
        throw new DomainError('CHAT_LISTING_INVALID', 'Só dá para enviar um classificado ativo seu.');
      }
      return { kind: 'LISTING', body, listingId: input.listingId };
    }

    if (!body) throw new DomainError('CHAT_EMPTY_MESSAGE', 'Escreva uma mensagem.');
    return { kind: 'TEXT', body };
  }

  private async resolveRefs(messages: Array<Pick<ChatMessage, 'body' | 'listingId'>>) {
    const numericIds = new Set<number>();
    const listingIds = new Set<string>();
    for (const m of messages) {
      for (const match of m.body.matchAll(MENTION_TOKEN)) numericIds.add(Number(match[1]));
      if (m.listingId) listingIds.add(m.listingId);
    }

    const [characters, listings] = await Promise.all([
      numericIds.size
        ? this.prisma.character.findMany({
            where: { numericId: { in: [...numericIds] } },
            select: {
              id: true,
              numericId: true,
              name: true,
              haremEntries: { take: 1, select: { user: { select: { publicId: true } } } },
            },
          })
        : [],
      listingIds.size
        ? this.prisma.marketListing.findMany({
            where: { id: { in: [...listingIds] } },
            select: {
              id: true,
              status: true,
              interest: true,
              user: { select: { publicId: true } },
              character: { select: { id: true, name: true, series: true, baseRarity: true, imageUrls: true } },
            },
          })
        : [],
    ]);

    return {
      characters: Object.fromEntries(
        characters.map((c) => [
          c.numericId,
          { id: c.id, name: c.name, ownerPublicId: c.haremEntries[0]?.user.publicId ?? null },
        ])
      ),
      listings: Object.fromEntries(
        listings.map((l) => [
          l.id,
          {
            id: l.id,
            status: l.status,
            interest: l.interest,
            sellerPublicId: l.user.publicId,
            character: {
              id: l.character.id,
              name: l.character.name,
              series: l.character.series,
              baseRarity: l.character.baseRarity,
              imageUrl: this.characterService.formatImageUrl(l.character.id, l.character.imageUrls[0]),
            },
          },
        ])
      ),
    };
  }

  private toWire(m: ChatMessage, meId: string) {
    return {
      id: m.id,
      mine: m.authorId === meId,
      kind: m.kind,
      body: m.body,
      listingId: m.listingId,
      createdAt: m.createdAt,
    };
  }

  private sinceFilter(since?: string) {
    if (!since) return {};
    const t = new Date(since).getTime();
    if (!Number.isFinite(t)) return {};
    return { createdAt: { gte: new Date(t - CHAT_LIMITS.overlapMs) } };
  }

  /** Filtro de paginacao para tras: mensagens estritamente anteriores ao cursor (createdAt, id). */
  private beforeFilter(before?: string, beforeId?: string) {
    if (!before) return {};
    const t = new Date(before).getTime();
    if (!Number.isFinite(t)) return {};
    const at = new Date(t);
    return {
      OR: [{ createdAt: { lt: at } }, ...(beforeId ? [{ createdAt: at, id: { lt: beforeId } }] : [])],
    };
  }

  /** Lote vindo em ordem desc: corta o sentinela de hasMore e devolve ascendente com o cursor do mais antigo. */
  private olderPage<T extends { id: string; createdAt: Date }>(rows: T[]) {
    const hasMore = rows.length > CHAT_LIMITS.pageSize;
    const page = hasMore ? rows.slice(0, CHAT_LIMITS.pageSize) : rows;
    page.reverse();
    const oldest = page.length ? { createdAt: page[0].createdAt.toISOString(), id: page[0].id } : null;
    return { messages: page, hasMore, oldest };
  }

  async listThreads(meId: string) {
    const threads = await this.prisma.chatThread.findMany({
      where: { OR: [{ userLowId: meId }, { userHighId: meId }] },
      orderBy: { lastMessageAt: 'desc' },
      take: CHAT_LIMITS.listSize,
      select: {
        id: true,
        status: true,
        requesterId: true,
        lastMessageAt: true,
        userLow: { select: { id: true, publicId: true, name: true } },
        userHigh: { select: { id: true, publicId: true, name: true } },
      },
    });

    const [unreadRows, blocks] = await Promise.all([
      threads.length
        ? this.prisma.chatMessage.groupBy({
            by: ['threadId'],
            where: { threadId: { in: threads.map((t) => t.id) }, authorId: { not: meId }, readAt: null },
            _count: { _all: true },
          })
        : [],
      this.prisma.chatBlock.findMany({
        where: { blockerId: meId },
        orderBy: { createdAt: 'desc' },
        select: { blocked: { select: { publicId: true, name: true } } },
      }),
    ]);
    const unreadByThread = new Map(unreadRows.map((r) => [r.threadId, r._count._all]));

    const items = threads.map((t) => {
      const peer = t.userLow.id === meId ? t.userHigh : t.userLow;
      return {
        peer: { publicId: peer.publicId, name: peer.name } as PublicPerson,
        state: this.stateOf(t, meId),
        lastMessageAt: t.lastMessageAt,
        unread: unreadByThread.get(t.id) ?? 0,
      };
    });

    return {
      threads: items,
      blocked: blocks.map((b) => ({ publicId: b.blocked.publicId, name: b.blocked.name }) as PublicPerson),
      unreadTotal: items.reduce((acc, t) => acc + t.unread, 0),
      requests: items.filter((t) => t.state === 'pending_in').length,
    };
  }

  async getConversation(meId: string, peerPublicId: string, since?: string, before?: string, beforeId?: string) {
    const peer = await this.findPeer(meId, peerPublicId);
    const [thread, flags] = await Promise.all([
      this.prisma.chatThread.findUnique({ where: { userLowId_userHighId: this.pair(meId, peer.id) } }),
      this.blockFlags(meId, peer.id),
    ]);
    const state = this.stateOf(thread, meId);

    let messages: ChatMessage[] = [];
    let hasMore = false;
    let oldest: { createdAt: string; id: string } | null = null;
    if (thread) {
      const older = before
        ? await this.prisma.chatMessage.findMany({
            where: { threadId: thread.id, ...this.beforeFilter(before, beforeId) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: CHAT_LIMITS.pageSize + 1,
          })
        : await this.prisma.chatMessage.findMany({
            where: { threadId: thread.id, ...this.sinceFilter(since) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: CHAT_LIMITS.pageSize + 1,
          });
      const page = this.olderPage(older);
      messages = page.messages;
      hasMore = page.hasMore;
      oldest = page.oldest;
      if (!before && messages.some((m) => m.authorId === peer.id && !m.readAt)) {
        await this.prisma.chatMessage.updateMany({
          where: { threadId: thread.id, authorId: peer.id, readAt: null },
          data: { readAt: new Date() },
        });
      }
    }

    return {
      peer: { publicId: peer.publicId, name: peer.name } as PublicPerson,
      state,
      blockedByMe: flags.blockedByMe,
      canSend: !flags.blockedByMe && !flags.blockedMe && (state === 'none' || state === 'active'),
      messages: messages.map((m) => this.toWire(m, meId)),
      hasMore,
      oldest,
      ...(await this.resolveRefs(messages)),
    };
  }

  async sendPrivate(meId: string, peerPublicId: string, input: ChatInput) {
    return withBusinessSpan('chat message.send', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      const peer = await this.findPeer(meId, peerPublicId);
      const flags = await this.blockFlags(meId, peer.id);
      if (flags.blockedByMe) {
        throw new DomainError('CHAT_BLOCKED', 'Você bloqueou este jogador. Desbloqueie para conversar.', 403);
      }
      if (flags.blockedMe) {
        throw new DomainError('CHAT_BLOCKED', 'Não é possível enviar mensagens para este jogador.', 403);
      }
      await this.assertNotModerationBlocked(meId);

      const message = await this.prepareMessage(meId, input);
      const pair = this.pair(meId, peer.id);
      const thread = await this.prisma.chatThread.findUnique({ where: { userLowId_userHighId: pair } });
      const state = this.stateOf(thread, meId);
      setAttrs({ 'waifu.chat.kind': message.kind.toLowerCase(), 'waifu.chat.state': state });

      if (state === 'pending_out') {
        throw new DomainError('CHAT_REQUEST_PENDING', 'Aguarde o jogador aceitar sua solicitação.', 409);
      }
      if (state === 'pending_in') {
        throw new DomainError('CHAT_ACCEPT_FIRST', 'Aceite a solicitação antes de responder.', 409);
      }

      await this.rateLimit('dm', meId);

      if (thread) {
        const [created] = await this.prisma.$transaction([
          this.prisma.chatMessage.create({ data: { threadId: thread.id, authorId: meId, ...message } }),
          this.prisma.chatThread.update({ where: { id: thread.id }, data: { lastMessageAt: new Date() } }),
        ]);
        return { messageId: created.id, state: 'active' as ChatState };
      }

      await this.rateLimit('request', meId);
      const me = await this.prisma.user.findUniqueOrThrow({ where: { id: meId }, select: { publicId: true, name: true } });
      let createdId: string;
      try {
        const created = await this.prisma.chatThread.create({
          data: { ...pair, requesterId: meId, messages: { create: { authorId: meId, ...message } } },
          select: { messages: { select: { id: true } } },
        });
        createdId = created.messages[0].id;
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new DomainError('CHAT_REQUEST_PENDING', 'Já existe uma solicitação entre vocês. Atualize a conversa.', 409);
        }
        throw err;
      }

      await this.notifications.createNotification({
        userId: peer.id,
        type: 'CHAT_REQUEST',
        title: '💬 Nova solicitação de mensagem',
        message: `${me.name} quer conversar com você. Abra a aba Chats para aceitar ou recusar.`,
        metadata: { actorPublicId: me.publicId, actorName: me.name },
      });
      setAttrs({ 'waifu.chat.request_created': true });
      return { messageId: createdId, state: 'pending_out' as ChatState };
    });
  }

  async accept(meId: string, peerPublicId: string) {
    return withBusinessSpan('chat request.accept', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      const peer = await this.findPeer(meId, peerPublicId);
      const thread = await this.prisma.chatThread.findUnique({
        where: { userLowId_userHighId: this.pair(meId, peer.id) },
      });
      if (this.stateOf(thread, meId) !== 'pending_in') {
        throw new DomainError('CHAT_NOT_PENDING', 'Não há solicitação pendente deste jogador.', 409);
      }
      await this.prisma.chatThread.updateMany({
        where: { id: thread!.id, status: 'PENDING' },
        data: { status: 'ACTIVE' },
      });
      return { state: 'active' as ChatState };
    });
  }

  async close(meId: string, peerPublicId: string) {
    return withBusinessSpan('chat thread.close', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      const peer = await this.findPeer(meId, peerPublicId);
      const { count } = await this.prisma.chatThread.deleteMany({ where: this.pair(meId, peer.id) });
      setAttrs({ 'waifu.chat.closed': count > 0 });
      return { state: 'none' as ChatState };
    });
  }

  async block(meId: string, peerPublicId: string) {
    return withBusinessSpan('chat block.set', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      const peer = await this.findPeer(meId, peerPublicId);
      await this.prisma.$transaction([
        this.prisma.chatBlock.upsert({
          where: { blockerId_blockedId: { blockerId: meId, blockedId: peer.id } },
          create: { blockerId: meId, blockedId: peer.id },
          update: {},
        }),
        this.prisma.chatThread.deleteMany({ where: this.pair(meId, peer.id) }),
      ]);
      return { blockedByMe: true };
    });
  }

  async unblock(meId: string, peerPublicId: string) {
    return withBusinessSpan('chat block.remove', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      const peer = await this.findPeer(meId, peerPublicId);
      await this.prisma.chatBlock.deleteMany({ where: { blockerId: meId, blockedId: peer.id } });
      return { blockedByMe: false };
    });
  }

  async getPublicRoom(meId: string, since?: string, before?: string, beforeId?: string) {
    const blocked = await this.prisma.chatBlock.findMany({ where: { blockerId: meId }, select: { blockedId: true } });
    const blockedIds = blocked.map((b) => b.blockedId);
    const rows = await this.prisma.chatMessage.findMany({
      where: {
        threadId: null,
        ...(before ? this.beforeFilter(before, beforeId) : this.sinceFilter(since)),
        ...(blockedIds.length ? { authorId: { notIn: blockedIds } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: CHAT_LIMITS.pageSize + 1,
      include: { author: { select: { publicId: true, name: true } } },
    });
    const page = this.olderPage(rows);
    const messages = page.messages;

    return {
      messages: messages.map((m) => ({
        ...this.toWire(m, meId),
        author: { publicId: m.author.publicId, name: m.author.name } as PublicPerson,
      })),
      hasMore: page.hasMore,
      oldest: page.oldest,
      ...(await this.resolveRefs(messages)),
    };
  }

  async sendPublic(meId: string, input: ChatInput) {
    return withBusinessSpan('chat public.send', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      await this.assertNotModerationBlocked(meId);
      const message = await this.prepareMessage(meId, input);
      setAttrs({ 'waifu.chat.kind': message.kind.toLowerCase() });
      await this.rateLimit('public', meId);
      const created = await this.prisma.chatMessage.create({ data: { threadId: null, authorId: meId, ...message } });
      return { messageId: created.id };
    });
  }

  async deletePublic(meId: string, messageId: string) {
    return withBusinessSpan('chat public.delete', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      const { count } = await this.prisma.chatMessage.deleteMany({
        where: { id: messageId, threadId: null, authorId: meId },
      });
      if (count === 0) {
        throw new DomainError('CHAT_MESSAGE_NOT_FOUND', 'Mensagem não encontrada ou não é sua.', 404);
      }
      return { deleted: true };
    });
  }

  /** Moderação: o admin apaga qualquer mensagem da sala pública. */
  async deletePublicAsAdmin(messageId: string) {
    return withBusinessSpan('chat public.admin_delete', {}, async () => {
      const { count } = await this.prisma.chatMessage.deleteMany({
        where: { id: messageId, threadId: null },
      });
      if (count === 0) {
        throw new DomainError('CHAT_MESSAGE_NOT_FOUND', 'Mensagem não encontrada na sala pública.', 404);
      }
      return { deleted: true };
    });
  }

  /** Bloqueia um jogador de enviar mensagem no chat (privado ou sala pública). */
  async blockFromChat(
    userIdOrPublicId: string,
    duration: ChatBlockDuration,
    moderatedBy: string,
    reason = 'Denúncia de mensagem'
  ) {
    return withBusinessSpan('chat moderation.block', { 'waifu.user.id': userIdAttr(userIdOrPublicId) }, async () => {
      const user = await this.prisma.user.findFirst({
        where: { OR: [{ id: userIdOrPublicId }, { publicId: userIdOrPublicId }] },
        select: { id: true, publicId: true },
      });
      if (!user) {
        throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
      }

      const seconds = BLOCK_SECONDS[duration];
      if (seconds === undefined) {
        throw new DomainError(
          'INVALID_DURATION',
          `Duração de bloqueio inválida. Use: ${CHAT_BLOCK_DURATIONS.join(', ')}.`,
          400
        );
      }

      const now = new Date();
      const expiresAt = seconds > 0 ? new Date(now.getTime() + seconds * 1000).toISOString() : null;
      const payload = JSON.stringify({
        userId: user.id,
        duration,
        blockedAt: now.toISOString(),
        expiresAt,
        reason,
        moderatedBy,
      } satisfies ChatBlockInfo);

      for (const key of [`chat:block:${user.id}`, `chat:block:${user.publicId}`]) {
        if (seconds > 0) await this.redis.set(key, payload, 'EX', seconds);
        else await this.redis.set(key, payload);
      }

      setAttrs({ 'waifu.chat.block_duration': duration });
      return { blocked: true, publicId: user.publicId, duration, expiresAt };
    });
  }

  async unblockFromChat(userIdOrPublicId: string) {
    return withBusinessSpan('chat moderation.unblock', { 'waifu.user.id': userIdAttr(userIdOrPublicId) }, async () => {
      const user = await this.prisma.user.findFirst({
        where: { OR: [{ id: userIdOrPublicId }, { publicId: userIdOrPublicId }] },
        select: { id: true, publicId: true },
      });
      if (!user) {
        throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
      }
      const removed = await this.redis.del(`chat:block:${user.id}`, `chat:block:${user.publicId}`);
      setAttrs({ 'waifu.chat.block_removed': removed });
      return { blocked: false };
    });
  }

  /** O jogador denuncia uma mensagem. Denunciar de novo a mesma mensagem não duplica. */
  async reportMessage(meId: string, messageId: string, reason: string) {
    return withBusinessSpan('chat report.create', { 'waifu.user.id': userIdAttr(meId) }, async () => {
      const chosen: ChatReportReason | null = (CHAT_REPORT_REASONS as readonly string[]).includes(reason)
        ? (reason as ChatReportReason)
        : null;
      if (!chosen) {
        throw new DomainError('CHAT_REPORT_REASON', `Motivo inválido. Use: ${CHAT_REPORT_REASONS.join(', ')}.`, 400);
      }

      const message = await this.prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: { id: true, authorId: true, body: true, kind: true, createdAt: true, threadId: true },
      });
      if (!message) {
        throw new DomainError('CHAT_MESSAGE_NOT_FOUND', 'Mensagem não encontrada.', 404);
      }
      if (message.authorId === meId) {
        throw new DomainError('CHAT_REPORT_SELF', 'Você não pode denunciar a própria mensagem.', 400);
      }

      await this.rateLimit('report', meId);

      const existing = await this.prisma.chatReport.findUnique({
        where: { originalMessageId_reporterId: { originalMessageId: messageId, reporterId: meId } },
        select: { id: true },
      });
      const report = existing
        ? await this.prisma.chatReport.update({ where: { id: existing.id }, data: { reason: chosen } })
        : await this.prisma.chatReport.create({
            data: {
              messageId,
              originalMessageId: messageId,
              reporterId: meId,
              authorId: message.authorId,
              messageBody: message.body,
              messageKind: message.kind,
              messageSentAt: message.createdAt,
              inPublicRoom: message.threadId === null,
              reason: chosen,
            },
          });

      const openCount = await this.prisma.chatReport.count({
        where: { originalMessageId: messageId, status: 'OPEN' },
      });
      setAttrs({
        'waifu.chat.report_reason': chosen.toLowerCase(),
        'waifu.chat.report_open': openCount,
        'waifu.chat.report_duplicated': existing ? 1 : 0,
      });

      if (!existing) {
        await this.notifyReportInTelegram(report.id);
      }
      return { reportId: report.id, duplicated: Boolean(existing) };
    });
  }

  /** Fila de denúncias abertas, agrupada por mensagem, para o /admin. */
  async listReports(limit = 60) {
    const rows = await this.prisma.chatReport.findMany({
      where: { status: 'OPEN' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      include: {
        author: { select: { publicId: true, name: true } },
        reporter: { select: { publicId: true, name: true } },
      },
    });

    type Group = {
      messageId: string;
      body: string;
      kind: ChatMessageKind;
      sentAt: string;
      inPublicRoom: boolean;
      messageGone: boolean;
      author: { publicId: string; name: string };
      reportIds: string[];
      reasons: ChatReportReason[];
      reporters: string[];
      reportCount: number;
      firstReportAt: string;
      lastReportAt: string;
    };

    const groups = new Map<string, Group>();
    for (const row of rows) {
      const group = groups.get(row.originalMessageId) ?? {
        messageId: row.originalMessageId,
        body: row.messageBody,
        kind: row.messageKind,
        sentAt: row.messageSentAt.toISOString(),
        inPublicRoom: row.inPublicRoom,
        messageGone: row.messageId === null,
        author: { publicId: row.author.publicId, name: row.author.name },
        reportIds: [],
        reasons: [],
        reporters: [],
        reportCount: 0,
        firstReportAt: row.createdAt.toISOString(),
        lastReportAt: row.createdAt.toISOString(),
      };
      group.reportIds.push(row.id);
      if (!group.reasons.includes(row.reason)) group.reasons.push(row.reason);
      if (group.reporters.length < 5) group.reporters.push(row.reporter.name);
      group.reportCount += 1;
      if (row.createdAt.toISOString() < group.firstReportAt) group.firstReportAt = row.createdAt.toISOString();
      groups.set(row.originalMessageId, group);
    }

    const reports: Array<Group & { blocked: boolean; blockedUntil: string | null }> = [];
    for (const group of groups.values()) {
      const block = await this.adminBlockInfo(group.author.publicId);
      reports.push({
        ...group,
        blocked: Boolean(block),
        blockedUntil: block ? (block.expiresAt ?? 'forever') : null,
      });
    }

    return {
      reports,
      durations: CHAT_BLOCK_DURATIONS,
      reasons: CHAT_REPORT_REASONS.map((reason) => ({ value: reason, label: REPORT_REASON_LABELS[reason] })),
    };
  }

  /** Decide uma denúncia: apaga a mensagem, bloqueia o autor ou descarta a denúncia. */
  async resolveReport(
    reportId: string,
    action: keyof typeof REPORT_ACTION_STATUS,
    moderatedBy: string,
    duration: ChatBlockDuration = '24h'
  ) {
    return withBusinessSpan('chat report.resolve', {}, async () => {
      const report = await this.prisma.chatReport.findUnique({
        where: { id: reportId },
        select: { messageId: true, originalMessageId: true, authorId: true },
      });
      if (!report) {
        throw new DomainError('CHAT_REPORT_NOT_FOUND', 'Denúncia não encontrada.', 404);
      }
      setAttrs({ 'waifu.chat.report_action': action, 'waifu.chat.report_message_gone': report.messageId === null });

      const closeOpenReports = () =>
        this.prisma.chatReport.updateMany({
          where: { originalMessageId: report.originalMessageId, status: 'OPEN' },
          data: { status: REPORT_ACTION_STATUS[action], resolvedBy: moderatedBy, resolvedAt: new Date() },
        });

      if (action === 'delete') {
        const [, closed] = await this.prisma.$transaction([
          this.prisma.chatMessage.deleteMany({ where: { id: report.originalMessageId } }),
          closeOpenReports(),
        ]);
        return { resolved: 'deleted' as const, closedReports: closed.count };
      }

      let blockResult: { expiresAt: string | null } | null = null;
      if (action === 'block') {
        blockResult = await this.blockFromChat(report.authorId, duration, moderatedBy);
      }

      const { count } = await closeOpenReports();
      return { resolved: action, closedReports: count, blockedUntil: blockResult?.expiresAt ?? null };
    });
  }

  private async notifyReportInTelegram(reportId: string) {
    const report = await this.prisma.chatReport.findUnique({
      where: { id: reportId },
      include: {
        author: { select: { publicId: true, name: true } },
        reporter: { select: { publicId: true, name: true } },
      },
    });
    if (!report) return;
    const openCount = await this.prisma.chatReport.count({
      where: { originalMessageId: report.originalMessageId, status: 'OPEN' },
    });
    try {
      await this.telegramService.notifyChatReport({
        reportId: report.id,
        messageId: report.originalMessageId,
        body: report.messageBody,
        kind: report.messageKind,
        reasonLabel: REPORT_REASON_LABELS[report.reason],
        authorName: report.author.name,
        authorPublicId: report.author.publicId,
        reporterName: report.reporter.name,
        openCount,
        durations: CHAT_BLOCK_DURATIONS,
      });
    } catch (err) {
      // O Telegram fora do ar não pode impedir a denúncia de entrar na fila do /admin.
      console.warn('[ChatService] falha ao notificar denúncia no Telegram:', (err as Error).message);
    }
  }

  async searchMentions(meId: string, query: string, peerPublicId?: string) {
    const term = query.trim();
    if (term.length < 2) return [];

    const results: Array<{
      numericId: number;
      id: string;
      name: string;
      series: string;
      imageUrl: string;
      ownerPublicId: string | null;
    }> = [];
    const seen = new Set<string>();
    const push = (
      c: { id: string; numericId: number; name: string; series: string; imageUrls: string[] },
      ownerPublicId: string | null
    ) => {
      if (results.length >= CHAT_LIMITS.mentionResults || seen.has(c.id)) return;
      seen.add(c.id);
      results.push({
        numericId: c.numericId,
        id: c.id,
        name: c.name,
        series: c.series,
        imageUrl: this.characterService.formatImageUrl(c.id, c.imageUrls[0]),
        ownerPublicId,
      });
    };

    const nameFilter = { name: { contains: term, mode: 'insensitive' as const } };
    const charSelect = { id: true, numericId: true, name: true, series: true, imageUrls: true };
    const take = CHAT_LIMITS.mentionResults;

    const [me, mine] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: meId }, select: { publicId: true } }),
      this.prisma.haremEntry.findMany({
        where: { userId: meId, character: nameFilter },
        orderBy: { keys: 'desc' },
        take,
        select: { character: { select: charSelect } },
      }),
    ]);
    mine.forEach((e) => push(e.character, me.publicId));

    if (peerPublicId && results.length < take) {
      const peer = await this.prisma.user.findUnique({
        where: { publicId: peerPublicId },
        select: { id: true, publicId: true, haremPrivate: true },
      });
      if (peer && peer.id !== meId && !peer.haremPrivate) {
        const entries = await this.prisma.haremEntry.findMany({
          where: {
            userId: peer.id,
            character: nameFilter,
            OR: [{ collectionId: null }, { collection: { isPrivate: false } }],
          },
          orderBy: { keys: 'desc' },
          take,
          select: { character: { select: charSelect } },
        });
        entries.forEach((e) => push(e.character, peer.publicId));
      }
    }

    if (results.length < take && term.length >= 3) {
      const others = await withSpan('chat mentions.catalog', {}, () =>
        this.prisma.character.findMany({
          where: { ...nameFilter, isActive: true },
          orderBy: { claimCount: 'desc' },
          take: take * 2,
          select: { ...charSelect, haremEntries: { take: 1, select: { user: { select: { publicId: true } } } } },
        })
      );
      others.forEach((c) => push(c, c.haremEntries[0]?.user.publicId ?? null));
    }

    return results;
  }
}
