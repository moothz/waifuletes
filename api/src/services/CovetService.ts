import { PrismaClient, CovetStatus } from '@prisma/client';
import { DomainError } from '../errors/DomainError.js';
import { CharacterService } from './CharacterService.js';
import { WishlistService } from './WishlistService.js';
import { NotificationService } from './NotificationService.js';
import { config } from '../config.js';
import { withBusinessSpan, userIdAttr, setAttrs } from '../telemetry.js';

const COVET_IGNORED_RETRY_MS = () => config.COVET_IGNORED_RETRY_DAYS * 24 * 60 * 60 * 1000;

export class CovetService {
  constructor(
    private prisma: PrismaClient,
    private characterService: CharacterService,
    private wishlistService?: WishlistService
  ) {}

  /**
   * Cobiça um personagem já casado de outro jogador
   * Adiciona automaticamente à Wishlist do usuário e sinaliza para notificação no !mu-roll do dono
   */
  async covet(userId: string, characterIdOrSearch: string) {
    return withBusinessSpan(
      'covet covet',
      { 'waifu.user.id': userIdAttr(userId) },
      () => this.covetImpl(userId, characterIdOrSearch)
    );
  }

  private async covetImpl(userId: string, characterIdOrSearch: string) {
    if (!characterIdOrSearch?.trim()) {
      throw new DomainError('INVALID_INPUT', 'Identificador do personagem é obrigatório.');
    }

    const character = await this.characterService.findCharacter(characterIdOrSearch);
    if (!character) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.');
    }

    if (character.isMythic) {
      throw new DomainError('CANNOT_COVET_MYTHIC', 'Personagens Míticos pertencem exclusivamente aos seus criadores e não podem ser cobiçados.');
    }

    // Verifica se o personagem está casado
    const haremEntry = await this.prisma.haremEntry.findFirst({
      where: { characterId: character.id },
      include: {
        user: { select: { id: true, name: true, publicId: true } },
      },
    });

    if (!haremEntry) {
      throw new DomainError(
        'NOT_MARRIED',
        `*${character.name}* está solteira(o)! Você pode desejá-la(o) normalmente na Wishlist via !mu-desejar.`
      );
    }

    if (haremEntry.userId === userId) {
      throw new DomainError('OWN_CHARACTER', 'Você já é casado(a) com este personagem!');
    }

    // Regras de re-cobiça: vista pelo dono atual = bloqueada; ignorada = liberada após a janela
    const existingCovet = await this.prisma.characterCovet.findUnique({
      where: { characterId_userId: { characterId: character.id, userId } },
      select: { ownerId: true, status: true, updatedAt: true },
    });
    if (existingCovet && existingCovet.ownerId === haremEntry.userId) {
      if (existingCovet.status === CovetStatus.SEEN) {
        setAttrs({ 'waifu.covet.rejected': 'already_seen' });
        throw new DomainError(
          'COVET_ALREADY_SEEN',
          `O dono já viu sua cobiçada para *${character.name}*, e ela não pode ser reenviada.`
        );
      }
      if (existingCovet.status === CovetStatus.IGNORED) {
        const retryAt = new Date(existingCovet.updatedAt.getTime() + COVET_IGNORED_RETRY_MS());
        if (retryAt > new Date()) {
          setAttrs({ 'waifu.covet.rejected': 'ignored_cooldown' });
          throw new DomainError(
            'COVET_IGNORED_COOLDOWN',
            `O dono ignorou sua cobiçada para *${character.name}*. Você poderá cobiçá-la(o) novamente em ${retryAt.toLocaleDateString('pt-BR')}.`
          );
        }
      }
    }

    // Adiciona à Wishlist automaticamente (se wishlistService estiver disponível)
    if (this.wishlistService) {
      try {
        await this.wishlistService.addToWishlist(userId, character.id);
      } catch {
        // Se a wishlist falhar (ex: limite), prossegue com o covet mesmo assim
      }
    } else {
      // Fallback direto via prisma
      await this.prisma.wishlistEntry.upsert({
        where: { userId_characterId: { userId, characterId: character.id } },
        create: { userId, characterId: character.id },
        update: {},
      }).catch(() => {});
    }

    // Cria ou atualiza o registro de covet
    const covet = await this.prisma.characterCovet.upsert({
      where: {
        characterId_userId: { characterId: character.id, userId },
      },
      create: {
        characterId: character.id,
        userId,
        ownerId: haremEntry.userId,
        status: CovetStatus.PENDING,
        notifiedOwner: false,
      },
      update: {
        ownerId: haremEntry.userId,
        status: CovetStatus.PENDING,
        notifiedOwner: false,
      },
    });

    const coveter = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, publicId: true } });
    new NotificationService(this.prisma).notifyMarketEvent(
      haremEntry.userId,
      'COVET_RECEIVED',
      `👀 Alguém está cobiçando ${character.name}!`,
      `${coveter?.name || 'Um jogador'} demonstrou interesse em ${character.name} do seu harém!`,
      {
        characterId: character.id,
        characterName: character.name,
        actorPublicId: coveter?.publicId || null,
        actorName: coveter?.name || 'Jogador',
      }
    ).catch(() => {});

    return {
      success: true,
      covet,
      character: {
        id: character.id,
        name: character.name,
        series: character.series,
        baseRarity: character.baseRarity,
      },
      owner: haremEntry.user,
    };
  }

  /**
   * Lista os interessados em um personagem pertencente ao harém do usuário
   */
  async getCharacterCovets(ownerId: string, characterId: string) {
    const haremEntry = await this.prisma.haremEntry.findFirst({
      where: { userId: ownerId, characterId },
    });

    if (!haremEntry) {
      throw new DomainError('NOT_IN_HAREM', 'Este personagem não pertence ao seu harém.');
    }

    const covets = await this.prisma.characterCovet.findMany({
      where: { characterId, ownerId },
      include: {
        user: { select: { id: true, name: true, publicId: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return covets.map((c) => ({
      id: c.id,
      userId: c.userId,
      userName: c.user.name,
      userPublicId: c.user.publicId,
      status: c.status,
      createdAt: c.createdAt,
    }));
  }

  /**
   * Ignora o interesse de um usuário específico e notifica quem cobiçou
   */
  async ignoreCovet(ownerId: string, covetId: string) {
    return withBusinessSpan(
      'covet ignore',
      { 'waifu.user.id': userIdAttr(ownerId) },
      async () => this.ignoreCovetImpl(ownerId, covetId)
    );
  }

  private async ignoreCovetImpl(ownerId: string, covetId: string) {
    const covet = await this.prisma.characterCovet.findFirst({
      where: { id: covetId, ownerId },
      include: {
        user: { select: { id: true, name: true, publicId: true } },
        character: { select: { id: true, name: true } },
        owner: { select: { name: true, publicId: true } },
      },
    });

    if (!covet) {
      throw new DomainError('COVET_NOT_FOUND', 'Interesse não encontrado ou não pertence a você.');
    }

    if (covet.status === CovetStatus.IGNORED) {
      return { success: true };
    }

    await this.prisma.characterCovet.update({
      where: { id: covetId },
      data: { status: CovetStatus.IGNORED },
    });

    // Avisa quem cobiçou; pode re-cobiçar após a janela de COVET_IGNORED_RETRY_DAYS dias
    setAttrs({ 'waifu.covet.ignored': 1 });
    await new NotificationService(this.prisma).createNotification({
      userId: covet.userId,
      type: 'COVET_IGNORED',
      title: '🚫 Cobiçada ignorada',
      message: `A cobiçada para o personagem ${covet.character.name} foi ignorada por ${covet.owner.name}. Você poderá cobiçá-la(o) novamente em ${new Date(Date.now() + COVET_IGNORED_RETRY_MS()).toLocaleDateString('pt-BR')}.`,
      metadata: {
        characterId: covet.character.id,
        characterName: covet.character.name,
        covetId: covet.id,
        actorPublicId: covet.owner.publicId || null,
        actorName: covet.owner.name,
      },
    }).catch(() => {});

    return { success: true };
  }

  /**
   * Marca todos os interessados pendentes de um personagem como visto e notifica cada cobiçador
   */
  async markAllSeen(ownerId: string, characterId: string) {
    return withBusinessSpan(
      'covet seen',
      { 'waifu.user.id': userIdAttr(ownerId) },
      async () => this.markAllSeenImpl(ownerId, characterId)
    );
  }

  private async markAllSeenImpl(ownerId: string, characterId: string) {
    const pending = await this.prisma.characterCovet.findMany({
      where: {
        ownerId,
        characterId,
        status: CovetStatus.PENDING,
      },
      include: {
        user: { select: { id: true, name: true, publicId: true } },
        character: { select: { id: true, name: true } },
        owner: { select: { name: true, publicId: true } },
      },
    });

    if (pending.length === 0) {
      return { success: true, notified: 0 };
    }

    const pendingIds = pending.map((c) => c.id);
    const updated = await this.prisma.characterCovet.updateMany({
      where: {
        id: { in: pendingIds },
        ownerId,
        characterId,
        status: CovetStatus.PENDING,
      },
      data: { status: CovetStatus.SEEN },
    });

    if (updated.count === 0) {
      return { success: true, notified: 0 };
    }

    // Avisa cada cobiçador que o dono viu a cobiçada (seguidamente bloqueada)
    setAttrs({ 'waifu.covet.seen_notified': pending.length });
    const notificationService = new NotificationService(this.prisma);
    await Promise.all(
      pending.map((covet) =>
        notificationService.createNotification({
          userId: covet.userId,
          type: 'COVET_SEEN',
          title: '👀 Cobiçada vista',
          message: `A cobiçada para o personagem ${covet.character.name} foi vista por ${covet.owner.name}.`,
          metadata: {
            characterId: covet.character.id,
            characterName: covet.character.name,
            covetId: covet.id,
            actorPublicId: covet.owner.publicId || null,
            actorName: covet.owner.name,
          },
        }).catch(() => {})
      )
    );

    return { success: true, notified: pending.length };
  }

  /**
   * Retorna um mapa com contagem de interessados (não vistos e totais) por personagem do harém do dono
   */
  async getHaremCovetCounts(
    ownerId: string
  ): Promise<Record<string, { unseen: number; seen: number; active: number; total: number }>> {
    const covets = await this.prisma.characterCovet.findMany({
      where: { ownerId },
      select: { characterId: true, status: true },
    });

    // unseen = PENDING; seen = SEEN; active = tudo que não foi ignorado (PENDING + SEEN); total inclui IGNORED
    const map: Record<string, { unseen: number; seen: number; active: number; total: number }> = {};
    for (const c of covets) {
      if (!map[c.characterId]) {
        map[c.characterId] = { unseen: 0, seen: 0, active: 0, total: 0 };
      }
      map[c.characterId].total++;
      if (c.status === CovetStatus.PENDING) {
        map[c.characterId].unseen++;
      }
      if (c.status === CovetStatus.SEEN) {
        map[c.characterId].seen++;
      }
      if (c.status !== CovetStatus.IGNORED) {
        map[c.characterId].active++;
      }
    }

    return map;
  }

  /**
   * Retorna a lista de IDs de personagens que o usuário já cobiçou e não pode cobiçar de novo:
   * PENDING/SEEN bloqueiam sempre; IGNORED só bloqueia dentro da janela de re-cobiça.
   */
  async getUserCovetedCharacterIds(userId: string): Promise<string[]> {
    const covets = await this.prisma.characterCovet.findMany({
      where: { userId },
      select: { characterId: true, status: true, updatedAt: true },
    });
    const now = Date.now();
    const retryMs = COVET_IGNORED_RETRY_MS();
    return covets
      .filter((c) => c.status !== CovetStatus.IGNORED || now - c.updatedAt.getTime() < retryMs)
      .map((c) => c.characterId);
  }
}
