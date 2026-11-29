import { PrismaClient, NotificationType } from '@prisma/client';
import { DomainError } from '../errors/DomainError.js';
import { withBusinessSpan, userIdAttr, setAttrs } from '../telemetry.js';

export interface CreateNotificationParams {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  metadata?: any;
  /** Ignora o mute do usuário (ex.: aviso de confisco). */
  force?: boolean;
}

/** Todos os tipos que o usuário pode mutar. */
export const MUTABLE_NOTIFICATION_TYPES = Object.values(NotificationType) as NotificationType[];

export class NotificationService {
  constructor(private prisma: PrismaClient) {}

  /** Tipos mutados de cada usuário (ausente = nenhum). */
  async getMutedTypesByUser(userIds: string[]): Promise<Map<string, Set<NotificationType>>> {
    const unique = Array.from(new Set(userIds.filter(Boolean)));
    const map = new Map<string, Set<NotificationType>>();
    if (unique.length === 0) return map;
    const rows = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, mutedNotificationTypes: true },
    });
    for (const row of rows) {
      if (row.mutedNotificationTypes?.length) map.set(row.id, new Set(row.mutedNotificationTypes));
    }
    return map;
  }

  async getMutedTypes(userId: string): Promise<NotificationType[]> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { mutedNotificationTypes: true },
    });
    return row?.mutedNotificationTypes ?? [];
  }

  /**
   * Muta ou desmuta um tipo de notificação. Ao mutar, as não lidas desse tipo viram lidas
   * para o contador e os alertas do dispositivo pararem na hora.
   */
  async setTypeMuted(userId: string, type: NotificationType, muted: boolean): Promise<NotificationType[]> {
    return withBusinessSpan(
      'notification mute.set',
      { 'waifu.user.id': userIdAttr(userId), 'waifu.notification.type': type, 'waifu.notification.muted': muted },
      async () => {
        if (!MUTABLE_NOTIFICATION_TYPES.includes(type)) {
          throw new DomainError('VALIDATION_ERROR', 'Tipo de notificação inválido.', 400);
        }
        const current = await this.getMutedTypes(userId);
        const next = muted
          ? Array.from(new Set([...current, type]))
          : current.filter((t) => t !== type);

        await this.prisma.user.update({
          where: { id: userId },
          data: { mutedNotificationTypes: { set: next } },
        });

        let markedRead = 0;
        if (muted) {
          const res = await this.prisma.userNotification.updateMany({
            where: { userId, type, isRead: false },
            data: { isRead: true },
          });
          markedRead = res.count;
        }
        setAttrs({ 'waifu.notification.muted_count': next.length, 'waifu.notification.marked_read': markedRead });
        return next;
      }
    );
  }

  /**
   * Cria uma notificação individual para um usuário.
   * Tipo mutado: grava como lida (aparece na lista, sem +1 e sem alerta no dispositivo).
   */
  async createNotification(params: CreateNotificationParams) {
    const muted = params.force
      ? false
      : (await this.getMutedTypes(params.userId)).includes(params.type);
    return this.prisma.userNotification.create({
      data: {
        userId: params.userId,
        type: params.type,
        title: params.title,
        message: params.message,
        metadata: params.metadata || null,
        isRead: muted,
      },
    });
  }

  /**
   * Notifica todos os jogadores casados e com o personagem na wishlist
   * sobre alterações aprovadas na waifu (raridade, nome, série, tags, fotos, etc.)
   */
  async notifyCharacterModification(characterId: string, changes: string[]) {
    if (!changes || changes.length === 0) return;

    const character = await this.prisma.character.findUnique({
      where: { id: characterId },
      select: { id: true, name: true },
    });

    if (!character) return;

    // 1. Busca quem é casado com o personagem
    const marriedEntries = await this.prisma.haremEntry.findMany({
      where: { characterId },
      select: { userId: true },
    });
    const marriedUserIds = new Set(marriedEntries.map((m) => m.userId));

    // 2. Busca quem possui o personagem na wishlist
    const wishlistEntries = await this.prisma.wishlistEntry.findMany({
      where: { characterId },
      select: { userId: true },
    });

    const notificationsData: Array<{
      userId: string;
      type: NotificationType;
      title: string;
      message: string;
      metadata: any;
    }> = [];

    const changesText = changes.join(' • ');

    // Notificações para casados
    for (const userId of marriedUserIds) {
      notificationsData.push({
        userId,
        type: 'CHARACTER_UPDATED',
        title: `💍 Sua waifu ${character.name} foi atualizada!`,
        message: `Modificações aprovadas: ${changesText}`,
        metadata: {
          characterId: character.id,
          characterName: character.name,
          context: 'married',
          changes,
        },
      });
    }

    // Notificações para wishlist (evita duplicar se já for casado)
    for (const entry of wishlistEntries) {
      if (!marriedUserIds.has(entry.userId)) {
        notificationsData.push({
          userId: entry.userId,
          type: 'CHARACTER_UPDATED',
          title: `⭐ ${character.name} da sua Wishlist foi atualizada!`,
          message: `Modificações aprovadas: ${changesText}`,
          metadata: {
            characterId: character.id,
            characterName: character.name,
            context: 'wishlist',
            changes,
          },
        });
      }
    }

    if (notificationsData.length > 0) {
      const mutedByUser = await this.getMutedTypesByUser(notificationsData.map((n) => n.userId));
      await this.prisma.userNotification.createMany({
        data: notificationsData.map((n) => ({
          ...n,
          isRead: Boolean(mutedByUser.get(n.userId)?.has(n.type)),
        })),
      });
    }
  }

  /**
   * Notifica o autor de uma sugestão sobre o veredito da moderação
   */
  async notifySuggestionReview(
    userId: string,
    characterName: string,
    status: 'APPROVED' | 'REJECTED',
    typeDesc: string,
    rejectionReason?: string
  ) {
    if (!userId) return;

    const isApproved = status === 'APPROVED';
    const title = isApproved
      ? `✅ Sua sugestão para ${characterName} foi aprovada!`
      : `❌ Sua sugestão para ${characterName} foi recusada`;

    const message = isApproved
      ? `A alteração de ${typeDesc} foi aprovada e já está em vigor no jogo!`
      : `Motivo da recusa: ${rejectionReason || 'Não atendeu aos critérios da moderação.'}`;

    return this.createNotification({
      userId,
      type: isApproved ? 'SUGGESTION_APPROVED' : 'SUGGESTION_REJECTED',
      title,
      message,
      metadata: { characterName, status, typeDesc, rejectionReason },
    });
  }

  /**
   * Notifica eventos de mercado / classificados
   */
  async notifyMarketEvent(
    userId: string,
    type: NotificationType,
    title: string,
    message: string,
    metadata?: any
  ) {
    return this.createNotification({
      userId,
      type,
      title,
      message,
      metadata,
    });
  }

  /**
   * Lista notificações paginadas com contagem de não lidas
   */
  async getUserNotifications(
    userId: string,
    options: { page?: number; limit?: number; unreadOnly?: boolean } = {}
  ) {
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(50, Math.max(1, options.limit || 20));
    const skip = (page - 1) * limit;

    const where: any = { userId };
    if (options.unreadOnly) {
      where.isRead = false;
    }

    const [total, unreadCount, notifications] = await Promise.all([
      this.prisma.userNotification.count({ where }),
      this.prisma.userNotification.count({ where: { userId, isRead: false } }),
      this.prisma.userNotification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    return {
      notifications,
      total,
      unreadCount,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Marca notificações como lidas (específicas ou todas)
   */
  async markAsRead(userId: string, notificationIds?: string[]) {
    if (notificationIds && notificationIds.length > 0) {
      return this.prisma.userNotification.updateMany({
        where: {
          userId,
          id: { in: notificationIds },
        },
        data: { isRead: true },
      });
    }

    return this.prisma.userNotification.updateMany({
      where: {
        userId,
        isRead: false,
      },
      data: { isRead: true },
    });
  }

  async markAllAsRead(userId: string) {
    return this.markAsRead(userId);
  }
}
