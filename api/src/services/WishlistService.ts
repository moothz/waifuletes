import { PrismaClient, ListingStatus } from '@prisma/client';
import { CharacterService } from './CharacterService.js';
import { config } from '../config.js';

export class WishlistService {
  constructor(
    private prisma: PrismaClient,
    private characterService: CharacterService
  ) {}

  async getWishlist(userId: string) {
    const entries = await this.prisma.wishlistEntry.findMany({
      where: { userId },
      include: {
        character: {
          include: {
            _count: { select: { wishlists: true } },
            marketListings: {
              where: { status: ListingStatus.ACTIVE },
              select: { id: true },
              take: 1,
            },
            haremEntries: {
              take: 1,
              include: {
                user: {
                  select: { id: true, name: true, publicId: true },
                },
              },
            },
          },
        },
      },
      orderBy: [{ isStarWish: 'desc' }, { addedAt: 'desc' }],
    });

    return entries.map((entry) => {
      const haremEntry = entry.character.haremEntries?.[0];
      const isMarried = Boolean(haremEntry);
      const marriedTo = haremEntry?.user?.name || null;
      const marriedToPublicId = haremEntry?.user?.publicId || null;
      const isMarriedToSelf = Boolean(haremEntry && haremEntry.user?.id === userId);
      const isForSale = Boolean(entry.character.marketListings && entry.character.marketListings.length > 0);

      const { haremEntries, _count, marketListings, ...charRest } = entry.character;

      return {
        id: entry.id,
        isStarWish: entry.isStarWish,
        addedAt: entry.addedAt,
        isMarried,
        marriedTo,
        marriedToPublicId,
        isMarriedToSelf,
        isForSale,
        character: {
          ...charRest,
          wishlistCount: _count?.wishlists ?? 0,
          imageUrl: this.characterService.getRandomImageUrl(entry.character.id, entry.character.imageUrls),
          imageUrls: entry.character.imageUrls.map((img) => this.characterService.formatImageUrl(entry.character.id, img)),
          isMarried,
          marriedTo,
          marriedToPublicId,
          isMarriedToSelf,
          isForSale,
        },
      };
    });
  }

  async clearMarried(userId: string, onlySelf = false) {
    const marriedEntries = await this.prisma.wishlistEntry.findMany({
      where: {
        userId,
        character: {
          haremEntries: {
            some: onlySelf ? { userId } : {},
          },
        },
      },
      include: {
        character: {
          select: { id: true, name: true },
        },
      },
    });

    if (marriedEntries.length === 0) {
      return {
        success: true,
        data: {
          removedCount: 0,
          removedCharacters: [],
          message: onlySelf
            ? 'Nenhuma personagem casada com você foi encontrada na sua Wishlist.'
            : 'Nenhuma personagem casada foi encontrada na sua Wishlist.',
        },
      };
    }

    const idsToDelete = marriedEntries.map((e) => e.id);
    const removedCharacters = marriedEntries.map((e) => e.character.name);

    await this.prisma.wishlistEntry.deleteMany({
      where: {
        id: { in: idsToDelete },
      },
    });

    return {
      success: true,
      data: {
        removedCount: idsToDelete.length,
        removedCharacters,
        message: `${idsToDelete.length} personagem(ns) casada(s)${onlySelf ? ' com você' : ''} foram removida(s) da sua Wishlist com sucesso!`,
      },
    };
  }

  async addToWishlist(userId: string, characterId: string, isStarWish = false) {
    // 1. Verificar se o personagem existe (busca flexível)
    const character = await this.characterService.findCharacter(characterId);

    if (!character) {
      return {
        success: false,
        error: { code: 'CHARACTER_NOT_FOUND', message: 'Personagem não encontrado.' },
      };
    }

    if (character.isMythic) {
      return {
        success: false,
        error: {
          code: 'CANNOT_WISHLIST_MYTHIC',
          message: 'Personagens Míticos pertencem exclusivamente aos seus criadores e não podem ser adicionados à Wishlist.',
        },
      };
    }

    // 2. Verificar limite máximo da wishlist
    const currentCount = await this.prisma.wishlistEntry.count({
      where: { userId },
    });

    if (currentCount >= config.WISHLIST_MAX_ITEMS) {
      return {
        success: false,
        error: {
          code: 'WISHLIST_LIMIT_REACHED',
          message: `Você atingiu o limite de ${config.WISHLIST_MAX_ITEMS} desejos na sua wishlist. Remova algum para adicionar novos.`,
        },
      };
    }

    // 3. Upsert
    const entry = await this.prisma.wishlistEntry.upsert({
      where: {
        userId_characterId: {
          userId,
          characterId: character.id,
        },
      },
      create: {
        userId,
        characterId: character.id,
        isStarWish,
      },
      update: {
        isStarWish,
      },
      include: {
        character: {
          include: {
            _count: { select: { wishlists: true } },
            marketListings: {
              where: { status: ListingStatus.ACTIVE },
              select: { id: true },
              take: 1,
            },
            haremEntries: {
              take: 1,
              include: {
                user: {
                  select: { id: true, name: true, publicId: true },
                },
              },
            },
          },
        },
      },
    });

    this.characterService.updateCharacterScore(character.id).catch(() => {});

    const haremEntry = entry.character.haremEntries?.[0];
    const isMarried = Boolean(haremEntry);
    const marriedTo = haremEntry?.user?.name || null;
    const marriedToPublicId = haremEntry?.user?.publicId || null;
    const isForSale = Boolean(entry.character.marketListings && entry.character.marketListings.length > 0);
    const { haremEntries, _count, marketListings, ...charRest } = entry.character;

    return {
      success: true,
      data: {
        message: `${character.name} foi adicionada(o) à sua Wishlist! ${isStarWish ? '⭐ (Starwish)' : '💖'}`,
        entry: {
          id: entry.id,
          isStarWish: entry.isStarWish,
          addedAt: entry.addedAt,
          isMarried,
          marriedTo,
          marriedToPublicId,
          isForSale,
          character: {
            ...charRest,
            wishlistCount: _count?.wishlists ?? 0,
            imageUrl: this.characterService.getRandomImageUrl(entry.character.id, entry.character.imageUrls),
            imageUrls: entry.character.imageUrls.map((img) => this.characterService.formatImageUrl(entry.character.id, img)),
            isMarried,
            marriedTo,
            marriedToPublicId,
            isForSale,
          },
        },
      },
    };
  }

  async removeFromWishlist(userId: string, characterId: string) {
    const trimmed = String(characterId || '').trim();
    const lower = trimmed.toLowerCase();

    // 1. Prioriza busca por ID exato na wishlist do próprio usuário
    let existing = await this.prisma.wishlistEntry.findFirst({
      where: { userId, characterId: trimmed },
    });

    if (!existing && lower !== trimmed) {
      existing = await this.prisma.wishlistEntry.findFirst({
        where: { userId, characterId: lower },
      });
    }

    // 2. Fallback por nome exato dentro da própria wishlist do usuário (rejeita ambiguidade)
    if (!existing && trimmed) {
      const matches = await this.prisma.wishlistEntry.findMany({
        where: {
          userId,
          character: {
            name: { equals: trimmed, mode: 'insensitive' },
          },
        },
        include: { character: true },
        take: 5,
      });

      if (matches.length > 1) {
        const candidates = matches
          .map((m) => `${m.character.name} (${m.character.series}) [${m.characterId}]`)
          .join(', ');
        return {
          success: false,
          error: {
            code: 'AMBIGUOUS_CHARACTER_NAME',
            message: `Você possui mais de um personagem chamado "${trimmed}" na sua wishlist. Informe o ID exato: ${candidates}.`,
          },
        };
      }

      existing = matches[0] ?? null;
    }

    // 3. Fallback final via findCharacter (suporta numericId ou slug normalizado)
    if (!existing && trimmed) {
      const character = await this.characterService.findCharacter(trimmed);
      if (character) {
        existing = await this.prisma.wishlistEntry.findFirst({
          where: { userId, characterId: character.id },
        });
      }
    }

    if (!existing) {
      return {
        success: false,
        error: {
          code: 'ENTRY_NOT_FOUND',
          message: 'Este personagem não está na sua wishlist.',
        },
      };
    }

    await this.prisma.wishlistEntry.delete({
      where: { id: existing.id },
    });

    if (existing.characterId) {
      this.characterService.updateCharacterScore(existing.characterId).catch(() => {});
    }

    return {
      success: true,
      data: {
        message: 'Personagem removido da wishlist com sucesso.',
      },
    };
  }
}
