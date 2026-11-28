import { Prisma, PrismaClient, ChatMessage, ChatMessageKind } from '@prisma/client';
import type { Redis } from 'ioredis';
import { DomainError } from '../errors/DomainError.js';
import { CharacterService } from './CharacterService.js';
import { NotificationService } from './NotificationService.js';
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
} as const;

type RateLimitKind = keyof typeof RATE_LIMITS;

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

  constructor(
    private prisma: PrismaClient,
    private redis: Redis,
    private characterService: CharacterService
  ) {
    this.notifications = new NotificationService(prisma);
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

  async getConversation(meId: string, peerPublicId: string, since?: string) {
    const peer = await this.findPeer(meId, peerPublicId);
    const [thread, flags] = await Promise.all([
      this.prisma.chatThread.findUnique({ where: { userLowId_userHighId: this.pair(meId, peer.id) } }),
      this.blockFlags(meId, peer.id),
    ]);
    const state = this.stateOf(thread, meId);

    let messages: ChatMessage[] = [];
    if (thread) {
      messages = await this.prisma.chatMessage.findMany({
        where: { threadId: thread.id, ...this.sinceFilter(since) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: CHAT_LIMITS.pageSize,
      });
      messages.reverse();
      if (messages.some((m) => m.authorId === peer.id && !m.readAt)) {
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

  async getPublicRoom(meId: string, since?: string) {
    const blocked = await this.prisma.chatBlock.findMany({ where: { blockerId: meId }, select: { blockedId: true } });
    const blockedIds = blocked.map((b) => b.blockedId);
    const messages = await this.prisma.chatMessage.findMany({
      where: {
        threadId: null,
        ...this.sinceFilter(since),
        ...(blockedIds.length ? { authorId: { notIn: blockedIds } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: CHAT_LIMITS.pageSize,
      include: { author: { select: { publicId: true, name: true } } },
    });
    messages.reverse();

    return {
      messages: messages.map((m) => ({
        ...this.toWire(m, meId),
        author: { publicId: m.author.publicId, name: m.author.name } as PublicPerson,
      })),
      ...(await this.resolveRefs(messages)),
    };
  }

  async sendPublic(meId: string, input: ChatInput) {
    return withBusinessSpan('chat public.send', { 'waifu.user.id': userIdAttr(meId) }, async () => {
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
