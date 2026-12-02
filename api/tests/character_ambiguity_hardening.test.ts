import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HaremService } from '../src/services/HaremService.js';
import { CollectionService } from '../src/services/CollectionService.js';
import { WishlistService } from '../src/services/WishlistService.js';
import { SuggestionService } from '../src/services/SuggestionService.js';
import { DomainError } from '../src/errors/DomainError.js';

const USER_ID = '555195459348';

const CHAR_HELK = {
  id: 'asta',
  name: 'Asta',
  series: 'Helck',
  baseRarity: 'RARE',
  isMythic: false,
  imageUrls: ['img1.jpg'],
};

const CHAR_BC = {
  id: 'asta-black-clover',
  name: 'Asta',
  series: 'Black Clover',
  baseRarity: 'LEGENDARY',
  isMythic: false,
  imageUrls: ['img2.jpg'],
};

describe('Endurecimento contra ambiguidade de nome e colisão ID vs nome', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('HaremService.findOwnedEntry (via setPinnedPhoto)', () => {
    it('rejeita nome ambíguo quando o usuário possui dois personagens homônimos', async () => {
      const prisma: any = {
        haremEntry: {
          findUnique: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([
            { id: 'h1', userId: USER_ID, characterId: CHAR_HELK.id, character: CHAR_HELK },
            { id: 'h2', userId: USER_ID, characterId: CHAR_BC.id, character: CHAR_BC },
          ]),
          update: vi.fn(),
        },
      };
      const charService: any = {
        formatImageUrl: (_id: string, img: string) => img,
      };
      const service = new HaremService(prisma, charService);

      await expect(service.setPinnedPhoto(USER_ID, 'Asta (ambíguo)', null)).rejects.toMatchObject({
        code: 'AMBIGUOUS_CHARACTER_NAME',
        statusCode: 409,
      });
      expect(prisma.haremEntry.update).not.toHaveBeenCalled();
    });
  });

  describe('CollectionService', () => {
    it('rejeita nome ambíguo em addCharacterToCollection quando há 2 homônimos no harém', async () => {
      const prisma: any = {
        userCollection: {
          findFirst: vi.fn().mockResolvedValue({ id: 'col_1', userId: USER_ID, name: 'Favoritos' }),
        },
        haremEntry: {
          findUnique: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([
            { id: 'h1', userId: USER_ID, characterId: CHAR_HELK.id, character: CHAR_HELK },
            { id: 'h2', userId: USER_ID, characterId: CHAR_BC.id, character: CHAR_BC },
          ]),
          update: vi.fn(),
        },
      };
      const service = new CollectionService(prisma);

      await expect(service.addCharacterToCollection(USER_ID, 'col_1', 'Asta X')).rejects.toMatchObject({
        code: 'AMBIGUOUS_CHARACTER_NAME',
        statusCode: 409,
      });
      expect(prisma.haremEntry.update).not.toHaveBeenCalled();
    });

    it('rejeita nome ambíguo em removeCharacterFromCollection quando há 2 homônimos no harém', async () => {
      const prisma: any = {
        haremEntry: {
          findUnique: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([
            { id: 'h1', userId: USER_ID, characterId: CHAR_HELK.id, collectionId: 'col_1', character: CHAR_HELK },
            { id: 'h2', userId: USER_ID, characterId: CHAR_BC.id, collectionId: 'col_1', character: CHAR_BC },
          ]),
          update: vi.fn(),
        },
      };
      const service = new CollectionService(prisma);

      await expect(service.removeCharacterFromCollection(USER_ID, 'Asta X')).rejects.toMatchObject({
        code: 'AMBIGUOUS_CHARACTER_NAME',
        statusCode: 409,
      });
      expect(prisma.haremEntry.update).not.toHaveBeenCalled();
    });

    it('prioriza busca por ID exato da coleção antes de fallback por nome', async () => {
      const findFirst = vi.fn().mockResolvedValueOnce({ id: 'col_id', userId: USER_ID, name: 'Coleção A', isLocked: false });
      const update = vi.fn().mockResolvedValue({ id: 'col_id', name: 'Coleção A', isLocked: true });
      const prisma: any = {
        userCollection: { findFirst, update },
      };
      const service = new CollectionService(prisma);

      const res = await service.setCollectionLock(USER_ID, 'col_id', true);
      expect(res.success).toBe(true);
      expect(findFirst).toHaveBeenCalledTimes(1);
      expect(findFirst).toHaveBeenCalledWith({ where: { userId: USER_ID, id: 'col_id' } });
    });
  });

  describe('WishlistService.removeFromWishlist', () => {
    it('remove pelo nome o único item correspondente na wishlist mesmo se findCharacter retornar outro homônimo', async () => {
      const prisma: any = {
        wishlistEntry: {
          findFirst: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([
            { id: 'w1', userId: USER_ID, characterId: CHAR_BC.id, character: CHAR_BC },
          ]),
          delete: vi.fn().mockResolvedValue({ id: 'w1' }),
        },
      };
      const charService: any = {
        findCharacter: vi.fn().mockResolvedValue(CHAR_HELK),
        updateCharacterScore: vi.fn().mockResolvedValue(undefined),
      };
      const service = new WishlistService(prisma, charService);

      const res = await service.removeFromWishlist(USER_ID, 'Asta');
      expect(res.success).toBe(true);
      expect(prisma.wishlistEntry.delete).toHaveBeenCalledWith({ where: { id: 'w1' } });
      expect(charService.updateCharacterScore).toHaveBeenCalledWith(CHAR_BC.id);
      expect(charService.findCharacter).not.toHaveBeenCalled();
    });

    it('rejeita remoção por nome quando usuário possui 2 homônimos na wishlist', async () => {
      const prisma: any = {
        wishlistEntry: {
          findFirst: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([
            { id: 'w1', userId: USER_ID, characterId: CHAR_HELK.id, character: CHAR_HELK },
            { id: 'w2', userId: USER_ID, characterId: CHAR_BC.id, character: CHAR_BC },
          ]),
          delete: vi.fn(),
        },
      };
      const charService: any = {
        findCharacter: vi.fn(),
        updateCharacterScore: vi.fn().mockResolvedValue(undefined),
      };
      const service = new WishlistService(prisma, charService);

      const res = await service.removeFromWishlist(USER_ID, 'Asta');
      expect(res.success).toBe(false);
      expect((res as any).error?.code).toBe('AMBIGUOUS_CHARACTER_NAME');
      expect(prisma.wishlistEntry.delete).not.toHaveBeenCalled();
    });

    it('prioriza ID exato na wishlist sem disparar fallback por nome', async () => {
      const prisma: any = {
        wishlistEntry: {
          findFirst: vi.fn().mockResolvedValueOnce({ id: 'w_helk', userId: USER_ID, characterId: CHAR_HELK.id }),
          findMany: vi.fn(),
          delete: vi.fn().mockResolvedValue({ id: 'w_helk' }),
        },
      };
      const charService: any = {
        findCharacter: vi.fn(),
        updateCharacterScore: vi.fn().mockResolvedValue(undefined),
      };
      const service = new WishlistService(prisma, charService);

      const res = await service.removeFromWishlist(USER_ID, 'asta');
      expect(res.success).toBe(true);
      expect(prisma.wishlistEntry.delete).toHaveBeenCalledWith({ where: { id: 'w_helk' } });
      expect(prisma.wishlistEntry.findMany).not.toHaveBeenCalled();
    });
  });

  describe('SuggestionService.deactivateCharacter', () => {
    it('rejeita nome ambíguo ao desativar personagem por nome', async () => {
      const prisma: any = {
        character: {
          findUnique: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([CHAR_HELK, CHAR_BC]),
          update: vi.fn(),
        },
      };
      const service = new SuggestionService(prisma, {} as any, {} as any, {} as any);

      await expect(service.deactivateCharacter('Nome Ambíguo')).rejects.toThrow(DomainError);
      await expect(service.deactivateCharacter('Nome Ambíguo')).rejects.toMatchObject({
        code: 'AMBIGUOUS_CHARACTER_NAME',
        statusCode: 409,
      });
      expect(prisma.character.update).not.toHaveBeenCalled();
    });
  });
});
