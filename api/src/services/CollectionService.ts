import { PrismaClient } from '@prisma/client';
import { CharacterService } from './CharacterService.js';
import { DomainError } from '../errors/DomainError.js';
import { config } from '../config.js';
import { withBusinessSpan, userIdAttr, setAttrs } from '../telemetry.js';

export interface CollectionCharacterFilters {
  /** Busca textual parcial (case-insensitive) no nome ou na série do personagem */
  q?: string;
  /** Filtra por raridade base: COMMON, UNCOMMON, RARE, EPIC, LEGENDARY */
  rarity?: string;
  /** Filtra por gênero: FEMALE, MALE, OTHER */
  gender?: string;
  /** Filtra por favoritados (⭐) */
  favorite?: boolean;
}

interface NormalizedCollectionCharacterFilters {
  q?: string;
  rarity?: string;
  gender?: string;
  favorite?: boolean;
}

const VALID_COLLECTION_RARITIES = new Set(['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']);
const VALID_COLLECTION_GENDERS = new Set(['FEMALE', 'MALE', 'OTHER']);

export const MAX_COLLECTION_SERIES_KEYWORDS = 20;
export const MAX_COLLECTION_SERIES_KEYWORD_LENGTH = 50;

/**
 * Normaliza um texto de série para comparação permissiva:
 * minúsculas, sem acentos e sem pontuação (só letras/números separados por espaço).
 */
export function normalizeSeriesText(value: string | null | undefined): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Comparação permissiva entre uma série e uma palavra-chave de regra:
 * - substring compacta (sem espaços): "dragonball" casa com "Dragon Ball Z";
 * - todas as palavras da palavra-chave presentes na série, em qualquer ordem:
 *   "ball dragon" casa com "Dragon Ball Z".
 * A comparação ignora acentos e pontuação.
 */
export function seriesMatchesKeyword(series: string | null | undefined, keyword: string): boolean {
  const normKeyword = normalizeSeriesText(keyword);
  const normSeries = normalizeSeriesText(series);
  if (!normKeyword || !normSeries) return false;

  const keywordCompact = normKeyword.replace(/ /g, '');
  const seriesCompact = normSeries.replace(/ /g, '');
  if (keywordCompact && seriesCompact.includes(keywordCompact)) return true;

  const keywordTokens = normKeyword.split(' ');
  const seriesTokens = new Set(normSeries.split(' '));
  return keywordTokens.every((token) => seriesTokens.has(token));
}

export class CollectionService {
  constructor(
    private prisma: PrismaClient,
    private characterService: CharacterService
  ) {}

  /**
   * Resolve a URL de exibição do card respeitando pinnedPhoto (foto fixa ou aleatória)
   */
  private resolveCardImageUrl(characterId: string, imageUrls: string[], pinnedPhoto?: string | null): string {
    if (pinnedPhoto === 'marriage') {
      return `${config.PUBLIC_BASE_URL.replace(/\/+$/, '')}/api/web/marriage-photo/${encodeURIComponent(characterId)}`;
    }
    if (pinnedPhoto && imageUrls.includes(pinnedPhoto)) {
      return this.characterService.formatImageUrl(characterId, pinnedPhoto);
    }
    return this.characterService.getRandomImageUrl(characterId, imageUrls);
  }

  /**
   * Normaliza e valida os filtros de personagens. Retorna null quando nenhum filtro foi informado.
   */
  private normalizeCollectionCharacterFilters(
    filters?: CollectionCharacterFilters
  ): NormalizedCollectionCharacterFilters | null {
    if (!filters) return null;

    const q = (filters.q || '').trim();

    let rarity: string | undefined;
    if (filters.rarity && filters.rarity.trim()) {
      rarity = filters.rarity.trim().toUpperCase();
      if (!VALID_COLLECTION_RARITIES.has(rarity)) {
        throw new DomainError(
          'INVALID_CHARACTER_FILTER',
          `Raridade inválida para filtro. Valores aceitos: ${[...VALID_COLLECTION_RARITIES].join(', ')}.`,
          400
        );
      }
    }

    let gender: string | undefined;
    if (filters.gender && filters.gender.trim()) {
      gender = filters.gender.trim().toUpperCase();
      if (!VALID_COLLECTION_GENDERS.has(gender)) {
        throw new DomainError(
          'INVALID_CHARACTER_FILTER',
          `Gênero inválido para filtro. Valores aceitos: ${[...VALID_COLLECTION_GENDERS].join(', ')}.`,
          400
        );
      }
    }

    const favorite = typeof filters.favorite === 'boolean' ? filters.favorite : undefined;

    if (!q && !rarity && !gender && favorite === undefined) return null;
    return { q: q || undefined, rarity, gender, favorite };
  }

  /**
   * Aplica os filtros de personagem (nome/série, raridade, gênero, favorito) sobre um personagem
   */
  private matchesCollectionCharacterFilters(
    char: {
      name: string;
      series: string;
      otherSeries?: string[];
      baseRarity: string;
      gender: string;
      isFavorite: boolean;
    },
    filters: NormalizedCollectionCharacterFilters
  ): boolean {
    if (filters.q) {
      const q = filters.q.toLowerCase();
      const inName = (char.name || '').toLowerCase().includes(q);
      const inSeries = (char.series || '').toLowerCase().includes(q);
      const inOtherSeries =
        Array.isArray(char.otherSeries) &&
        char.otherSeries.some((s) => (s || '').toLowerCase().includes(q));
      if (!inName && !inSeries && !inOtherSeries) return false;
    }
    if (filters.rarity && char.baseRarity !== filters.rarity) return false;
    if (filters.gender && char.gender !== filters.gender) return false;
    if (filters.favorite !== undefined && char.isFavorite !== filters.favorite) return false;
    return true;
  }

  /**
   * Lista todas as coleções do usuário com contagem e detalhes de personagens.
   * Quando `filters` é informado, `characters` retorna apenas os que casam com o filtro
   * (busca por nome/série, raridade, gênero e favoritos); `characterCount` permanece o total da pasta.
   */
  async listUserCollections(userId: string, onlyPublic = false, filters?: CollectionCharacterFilters) {
    return withBusinessSpan('collection list', { 'waifu.user.id': userIdAttr(userId) }, async (span) => {
      const activeFilters = this.normalizeCollectionCharacterFilters(filters);
      if (activeFilters) {
        setAttrs({ 'waifu.collection.filtered': true }, span);
      }

      const where: any = { userId };
      if (onlyPublic) {
        where.isPrivate = false;
      }

      const collections = await this.prisma.userCollection.findMany({
        where,
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        include: {
          equippedBackground: {
            select: { id: true, name: true, config: true },
          },
          haremEntries: {
            include: {
              character: true,
            },
            orderBy: [
              { isFavorite: 'desc' },
              { keys: 'desc' },
              { character: { baseRarity: 'desc' } },
              { character: { name: 'asc' } },
            ],
          },
        },
      });

      return collections.map((col) => {
        // Destaques primeiro (dentro do destaque, ordem manual); depois os demais,
        // também pela ordem manual. Sem posição manual (0) mantém a ordem do banco.
        const sortedEntries = [...col.haremEntries].sort((a, b) => {
          if (a.isHighlighted !== b.isHighlighted) return a.isHighlighted ? -1 : 1;
          const oa = a.collectionOrder > 0 ? a.collectionOrder : Number.POSITIVE_INFINITY;
          const ob = b.collectionOrder > 0 ? b.collectionOrder : Number.POSITIVE_INFINITY;
          return oa - ob;
        });
        const matchingEntries = activeFilters
          ? sortedEntries.filter((e) =>
              this.matchesCollectionCharacterFilters(
                {
                  name: e.character.name,
                  series: e.character.series,
                  otherSeries: e.character.otherSeries,
                  baseRarity: e.character.baseRarity,
                  gender: e.character.gender,
                  isFavorite: e.isFavorite,
                },
                activeFilters
              )
            )
          : sortedEntries;

        const characters = matchingEntries.map((e) => ({
          id: e.character.id,
          name: e.character.name,
          series: e.character.series,
          baseRarity: e.character.baseRarity,
          gender: e.character.gender,
          keys: e.keys,
          isFavorite: e.isFavorite,
          isHighlighted: e.isHighlighted,
          collectionOrder: e.collectionOrder,
          isLocked: e.isLocked,
          pinnedPhoto: e.pinnedPhoto || null,
          imageUrl: this.resolveCardImageUrl(e.character.id, e.character.imageUrls, e.pinnedPhoto),
          imageUrls: e.character.imageUrls.map((img) => this.characterService.formatImageUrl(e.character.id, img)),
        }));

        return {
          id: col.id,
          name: col.name,
          description: col.description,
          isPrivate: col.isPrivate,
          isLocked: col.isLocked,
          position: col.position,
          seriesKeywords: col.seriesKeywords,
          equippedBackgroundId: col.equippedBackgroundId || null,
          equippedBackground: col.equippedBackground || null,
          createdAt: col.createdAt,
          updatedAt: col.updatedAt,
          characterCount: col.haremEntries.length,
          matchedCount: characters.length,
          filtered: Boolean(activeFilters),
          characters,
        };
      });
    });
  }

  /**
   * Lista as coleções do usuário sem os personagens (resumo leve para o painel web)
   */
  async listUserCollectionSummaries(userId: string, onlyPublic = false) {
    return withBusinessSpan('collection summaries', { 'waifu.user.id': userIdAttr(userId) }, async (span) => {
      const where: any = { userId };
      if (onlyPublic) {
        where.isPrivate = false;
      }

      const collections = await this.prisma.userCollection.findMany({
        where,
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        include: {
          equippedBackground: {
            select: { id: true, name: true, config: true },
          },
          _count: { select: { haremEntries: true } },
        },
      });

      setAttrs({ 'waifu.collection.count': collections.length }, span);

      return collections.map((col) => ({
        id: col.id,
        name: col.name,
        description: col.description,
        isPrivate: col.isPrivate,
        isLocked: col.isLocked,
        position: col.position,
        equippedBackgroundId: col.equippedBackgroundId || null,
        equippedBackground: col.equippedBackground || null,
        createdAt: col.createdAt,
        updatedAt: col.updatedAt,
        characterCount: col._count.haremEntries,
      }));
    });
  }

  /**
   * Cria uma nova coleção para o usuário (limite máximo de 100).
   * Opcionalmente já nasce com palavras-chave de série (regra de preenchimento automático).
   */
  async createCollection(userId: string, name: string, description?: string, seriesKeywords?: string[], options?: { isPrivate?: boolean; isLocked?: boolean }) {
    const trimmedName = (name || '').trim();
    if (!trimmedName || trimmedName.length > 50) {
      throw new DomainError('INVALID_COLLECTION_NAME', 'O nome da coleção deve ter entre 1 e 50 caracteres.', 400);
    }

    const currentCount = await this.prisma.userCollection.count({
      where: { userId },
    });

    if (currentCount >= 100) {
      throw new DomainError('COLLECTION_LIMIT_REACHED', 'Você atingiu o limite máximo de 100 coleções.', 400);
    }

    const existing = await this.prisma.userCollection.findUnique({
      where: {
        userId_name: {
          userId,
          name: trimmedName,
        },
      },
    });

    if (existing) {
      throw new DomainError('COLLECTION_NAME_EXISTS', 'Já existe uma coleção com este nome no seu harém.', 409);
    }

    const maxPos = await this.prisma.userCollection.aggregate({
      where: { userId },
      _max: { position: true },
    });
    const nextPosition = (maxPos._max.position ?? 0) + 1;

    const collection = await this.prisma.userCollection.create({
      data: {
        userId,
        name: trimmedName,
        description: description ? description.trim() : null,
        position: nextPosition,
        isPrivate: options?.isPrivate === true,
        isLocked: options?.isLocked === true,
        seriesKeywords: seriesKeywords && seriesKeywords.length ? this.cleanSeriesKeywords(seriesKeywords) : [],
      },
    });

    // Se a coleção já nasceu com regra de série, aplica retroativamente ao harém
    const retroactiveAdded = await this.applySeriesRulesRetroactively(
      userId,
      collection.id,
      collection.seriesKeywords
    );

    return {
      id: collection.id,
      name: collection.name,
      description: collection.description,
      isPrivate: collection.isPrivate,
      isLocked: collection.isLocked,
      position: collection.position,
      seriesKeywords: collection.seriesKeywords,
      retroactiveAdded,
      createdAt: collection.createdAt,
      totalCollections: currentCount + 1,
      message: `Coleção "${collection.name}" criada com sucesso! (${currentCount + 1}/100)`,
    };
  }

  private async resolveUserCollection<T extends { _count?: { select: { haremEntries: boolean } } }>(
    userId: string,
    identifier: string,
    include?: T,
  ) {
    let collection = await this.prisma.userCollection.findFirst({
      where: { userId, id: identifier },
      ...(include ? { include } : {}),
    });

    if (!collection) {
      collection = await this.prisma.userCollection.findFirst({
        where: {
          userId,
          name: { equals: identifier, mode: 'insensitive' },
        },
        ...(include ? { include } : {}),
      });
    }

    return collection;
  }

  /**
   * Atualiza o nome ou descrição de uma coleção
   */
  async updateCollection(userId: string, collectionIdOrName: string, data: { name?: string; description?: string }) {
    const identifier = (collectionIdOrName || '').trim();
    if (!identifier) {
      throw new DomainError('INVALID_IDENTIFIER', 'Informe o ID ou nome da coleção.', 400);
    }

    const collection = await this.resolveUserCollection(userId, identifier);

    if (!collection) {
      throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
    }

    const updateData: { name?: string; description?: string | null } = {};

    if (data.name !== undefined) {
      const trimmedName = data.name.trim();
      if (!trimmedName || trimmedName.length > 50) {
        throw new DomainError('INVALID_COLLECTION_NAME', 'O nome da coleção deve ter entre 1 e 50 caracteres.', 400);
      }

      if (trimmedName.toLowerCase() !== collection.name.toLowerCase()) {
        const existing = await this.prisma.userCollection.findUnique({
          where: {
            userId_name: {
              userId,
              name: trimmedName,
            },
          },
        });
        if (existing && existing.id !== collection.id) {
          throw new DomainError('COLLECTION_NAME_EXISTS', 'Já existe uma coleção com este nome no seu harém.', 409);
        }
      }
      updateData.name = trimmedName;
    }

    if (data.description !== undefined) {
      updateData.description = (data.description || '').trim() || null;
    }

    const updated = await this.prisma.userCollection.update({
      where: { id: collection.id },
      data: updateData,
    });

    return {
      success: true,
      id: updated.id,
      name: updated.name,
      description: updated.description,
      isPrivate: updated.isPrivate,
      position: updated.position,
      message: `Coleção renomeada para "${updated.name}" com sucesso!`,
    };
  }

  /**
   * Apaga uma coleção (os personagens permanecem no harém geral)
   */
  async deleteCollection(userId: string, collectionIdOrName: string) {
    const identifier = (collectionIdOrName || '').trim();
    if (!identifier) {
      throw new DomainError('INVALID_IDENTIFIER', 'Informe o ID ou nome da coleção.', 400);
    }

    // Procura por ID exato primeiro, depois por nome
    const collection = (await this.resolveUserCollection(userId, identifier, {
      _count: { select: { haremEntries: true } },
    })) as (Awaited<ReturnType<typeof this.prisma.userCollection.findFirst>> & {
      _count: { haremEntries: number };
    }) | null;

    if (!collection) {
      throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
    }

    await this.prisma.$transaction([
      this.prisma.haremEntry.updateMany({
        where: { userId, collectionId: collection.id },
        data: { collectionId: null, isHighlighted: false, collectionOrder: 0 },
      }),
      this.prisma.userCollection.delete({
        where: { id: collection.id },
      }),
    ]);

    return {
      success: true,
      id: collection.id,
      name: collection.name,
      unlinkedCount: collection._count.haremEntries,
      message: `Coleção "${collection.name}" apagada com sucesso! Os personagens retornaram ao harém geral.`,
    };
  }

  /**
   * Adiciona um personagem à coleção (se estiver em outra, move automaticamente)
   */
  async addCharacterToCollection(userId: string, collectionIdOrName: string, characterId: string) {
    const colIdentifier = (collectionIdOrName || '').trim();
    const charId = (characterId || '').trim();

    if (!colIdentifier || !charId) {
      throw new DomainError('INVALID_PARAMS', 'Informe a coleção e o ID do personagem.', 400);
    }

    const collection = await this.resolveUserCollection(userId, colIdentifier);

    if (!collection) {
      throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
    }

    // Busca o personagem no harém do usuário (suporta busca por id ou nome parcial se necessário)
    let haremEntry = await this.prisma.haremEntry.findUnique({
      where: {
        userId_characterId: {
          userId,
          characterId: charId,
        },
      },
      include: { character: true },
    });

    if (!haremEntry && charId.toLowerCase() !== charId) {
      haremEntry = await this.prisma.haremEntry.findUnique({
        where: {
          userId_characterId: {
            userId,
            characterId: charId.toLowerCase(),
          },
        },
        include: { character: true },
      });
    }

    if (!haremEntry) {
      // Fallback buscando pelo nome exato do personagem no harém (rejeita ambiguidade)
      const matches = await this.prisma.haremEntry.findMany({
        where: {
          userId,
          character: {
            name: { equals: charId, mode: 'insensitive' },
          },
        },
        include: { character: true },
        take: 5,
      });
      if (matches.length > 1) {
        const candidates = matches
          .map((m) => `${m.character.name} (${m.character.series}) [${m.characterId}]`)
          .join(', ');
        throw new DomainError(
          'AMBIGUOUS_CHARACTER_NAME',
          `Você possui mais de um personagem chamado "${charId}". Informe o ID exato: ${candidates}.`,
          409,
        );
      }
      haremEntry = matches[0] ?? null;
    }

    if (!haremEntry) {
      throw new DomainError('NOT_IN_HAREM', 'Você não é casado com este personagem ou ele não está no seu harém.', 400);
    }

    if (haremEntry.character.isMythic) {
      throw new DomainError('MYTHIC_CANNOT_BE_IN_COLLECTION', 'Personagens míticos não podem ser colocados em coleções/pastas.', 400);
    }

    if (haremEntry.collectionId === collection.id) {
      throw new DomainError(
        'ALREADY_IN_COLLECTION',
        `${haremEntry.character.name} já está nesta coleção ("${collection.name}").`,
        409,
      );
    }

    await this.prisma.haremEntry.update({
      where: { id: haremEntry.id },
      data: { collectionId: collection.id, isHighlighted: false, collectionOrder: 0 },
    });

    return {
      success: true,
      collection: { id: collection.id, name: collection.name },
      character: { id: haremEntry.character.id, name: haremEntry.character.name },
      message: `${haremEntry.character.name} foi adicionada à coleção "${collection.name}"!`,
    };
  }

  /**
   * Remove um personagem de sua coleção atual (volta para o harém geral)
   */
  async removeCharacterFromCollection(userId: string, characterId: string) {
    const charId = (characterId || '').trim();
    if (!charId) {
      throw new DomainError('INVALID_PARAMS', 'Informe o ID do personagem.', 400);
    }

    let haremEntry = await this.prisma.haremEntry.findUnique({
      where: {
        userId_characterId: {
          userId,
          characterId: charId,
        },
      },
      include: { character: true, collection: true },
    });

    if (!haremEntry && charId.toLowerCase() !== charId) {
      haremEntry = await this.prisma.haremEntry.findUnique({
        where: {
          userId_characterId: {
            userId,
            characterId: charId.toLowerCase(),
          },
        },
        include: { character: true, collection: true },
      });
    }

    if (!haremEntry) {
      const matches = await this.prisma.haremEntry.findMany({
        where: {
          userId,
          character: {
            name: { equals: charId, mode: 'insensitive' },
          },
        },
        include: { character: true, collection: true },
        take: 5,
      });
      if (matches.length > 1) {
        const candidates = matches
          .map((m) => `${m.character.name} (${m.character.series}) [${m.characterId}]`)
          .join(', ');
        throw new DomainError(
          'AMBIGUOUS_CHARACTER_NAME',
          `Você possui mais de um personagem chamado "${charId}". Informe o ID exato: ${candidates}.`,
          409,
        );
      }
      haremEntry = matches[0] ?? null;
    }

    if (!haremEntry) {
      throw new DomainError('NOT_IN_HAREM', 'Você não é casado com este personagem.', 400);
    }

    if (!haremEntry.collectionId) {
      throw new DomainError('NOT_IN_COLLECTION', `${haremEntry.character.name} já não está em nenhuma coleção.`, 400);
    }

    const previousColName = haremEntry.collection?.name || 'Coleção';

    await this.prisma.haremEntry.update({
      where: { id: haremEntry.id },
      data: { collectionId: null, isHighlighted: false, collectionOrder: 0 },
    });

    return {
      success: true,
      character: { id: haremEntry.character.id, name: haremEntry.character.name },
      previousCollection: previousColName,
      message: `${haremEntry.character.name} foi removida da coleção "${previousColName}" e retornou ao harém geral.`,
    };
  }

  /**
   * Verifica se o personagem casa com alguma das palavras-chave de série da regra
   * (compara a série principal e as outras séries).
   */
  private characterMatchesSeriesKeywords(
    character: { series: string; otherSeries?: string[] },
    keywords: string[]
  ): boolean {
    if (!keywords.length) return false;
    const seriesCandidates = [character.series, ...(character.otherSeries || [])].filter(Boolean);
    return keywords.some((keyword) => seriesCandidates.some((series) => seriesMatchesKeyword(series, keyword)));
  }

  /**
   * Valida e normaliza a lista de palavras-chave de série (trim, dedupe case-insensitive,
   * limites de quantidade e tamanho). Lança DomainError em caso de excesso.
   */
  private cleanSeriesKeywords(series: string[]): string[] {
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const raw of series) {
      const keyword = String(raw || '').trim();
      if (!keyword) continue;
      if (keyword.length > MAX_COLLECTION_SERIES_KEYWORD_LENGTH) {
        throw new DomainError(
          'INVALID_SERIES_RULES',
          `Cada palavra-chave deve ter no máximo ${MAX_COLLECTION_SERIES_KEYWORD_LENGTH} caracteres.`,
          400
        );
      }
      const dedupeKey = normalizeSeriesText(keyword);
      if (!dedupeKey || seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      cleaned.push(keyword);
    }

    if (cleaned.length > MAX_COLLECTION_SERIES_KEYWORDS) {
      throw new DomainError(
        'INVALID_SERIES_RULES',
        `Uma coleção pode ter no máximo ${MAX_COLLECTION_SERIES_KEYWORDS} palavras-chave de série.`,
        400
      );
    }
    return cleaned;
  }

  /**
   * Define (ou limpa, com lista vazia) as palavras-chave de série de uma coleção.
   * A regra é aplicada retroativamente aos personagens do harém que ainda não
   * estão em nenhuma coleção e casam com as palavras-chave.
   */
  async setCollectionSeriesRules(
    userId: string,
    collectionIdOrName: string,
    series: string[]
  ) {
    return withBusinessSpan(
      'collection rules set',
      { 'waifu.user.id': userIdAttr(userId) },
      async (span) => {
        const identifier = (collectionIdOrName || '').trim();
        if (!identifier) {
          throw new DomainError('INVALID_IDENTIFIER', 'Informe o ID ou nome da coleção.', 400);
        }
        if (!Array.isArray(series)) {
          throw new DomainError('INVALID_SERIES_RULES', 'Informe a lista de séries da regra.', 400);
        }

        const cleaned = this.cleanSeriesKeywords(series);

        const collection = await this.resolveUserCollection(userId, identifier);
        if (!collection) {
          throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
        }

        const updated = await this.prisma.userCollection.update({
          where: { id: collection.id },
          data: { seriesKeywords: cleaned },
        });

        setAttrs({ 'waifu.collection.keywords_count': cleaned.length }, span);

        // Aplicação retroativa: personagens do harém sem coleção que casam com a regra
        const addedCharacters = await this.applySeriesRulesRetroactively(userId, collection.id, cleaned);

        setAttrs({ 'waifu.collection.retroactive_added': addedCharacters.length }, span);

        return {
          success: true,
          id: updated.id,
          name: updated.name,
          seriesKeywords: updated.seriesKeywords,
          retroactiveAdded: addedCharacters,
          message: cleaned.length
            ? `Regra da coleção "${updated.name}" definida com ${cleaned.length} palavra(s)-chave de série!${
                addedCharacters.length
                  ? ` ${addedCharacters.length} personagem(ns) do seu harém entraram automaticamente na pasta.`
                  : ''
              }`
            : `Regra de série da coleção "${updated.name}" removida. Novos casamentos não serão mais alocados automaticamente nesta pasta.`,
        };
      }
    );
  }

  /**
   * Aplica retroativamente as palavras-chave de série aos personagens do harém
   * sem coleção (exceto míticos), em lote com uma única query updateMany.
   */
  private async applySeriesRulesRetroactively(
    userId: string,
    collectionId: string,
    keywords: string[]
  ): Promise<{ id: string; name: string }[]> {
    if (!keywords.length) return [];

    const candidates = await this.prisma.haremEntry.findMany({
      where: { userId, collectionId: null, character: { isMythic: false } },
      select: {
        id: true,
        character: { select: { id: true, name: true, series: true, otherSeries: true } },
      },
    });

    const matchedEntryIds: string[] = [];
    const addedCharacters: { id: string; name: string }[] = [];
    for (const entry of candidates) {
      if (!this.characterMatchesSeriesKeywords(entry.character, keywords)) continue;
      matchedEntryIds.push(entry.id);
      addedCharacters.push({ id: entry.character.id, name: entry.character.name });
    }

    if (matchedEntryIds.length > 0) {
      await this.prisma.haremEntry.updateMany({
        where: { id: { in: matchedEntryIds }, collectionId: null },
        data: { collectionId, isHighlighted: false, collectionOrder: 0 },
      });
    }

    return addedCharacters;
  }

  /**
   * Alocação automática após casamento: se o personagem casa com alguma palavra-chave
   * de uma coleção do usuário (e ainda não está em nenhuma pasta), entra nela.
   * Retorna a coleção escolhida ou null. Nunca lança erro (best-effort).
   */
  async autoAssignCollectionForCharacter(
    userId: string,
    characterId: string
  ): Promise<{ id: string; name: string } | null> {
    return withBusinessSpan(
      'collection auto assign',
      { 'waifu.user.id': userIdAttr(userId) },
      async (span) => {
        const collections = await this.prisma.userCollection.findMany({
          where: { userId, seriesKeywords: { isEmpty: false } },
          orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        });
        if (!collections.length) return null;

        const [character, entry] = await Promise.all([
          this.prisma.character.findUnique({ where: { id: characterId } }),
          this.prisma.haremEntry.findUnique({
            where: { userId_characterId: { userId, characterId } },
          }),
        ]);
        if (!character || character.isMythic) return null;
        if (!entry || entry.collectionId) return null;

        const match = collections.find((col) =>
          this.characterMatchesSeriesKeywords(character, col.seriesKeywords)
        );
        if (!match) return null;

        await this.prisma.haremEntry.update({
          where: { id: entry.id },
          data: { collectionId: match.id, isHighlighted: false, collectionOrder: 0 },
        });

        setAttrs({ 'waifu.collection.auto_assigned': true }, span);
        return { id: match.id, name: match.name };
      }
    ).catch(() => null);
  }


  /**
   * Liga/desliga (ou fixa) o destaque de um personagem DENTRO da pasta.
   * Independente do favorito global do harém: sem teto e sem efeito fora da pasta.
   */
  async toggleHighlight(userId: string, collectionIdOrName: string, characterId: string, isHighlighted?: boolean) {
    return withBusinessSpan('collection highlight toggle', { 'waifu.user.id': userIdAttr(userId) }, async (span) => {
      const identifier = (collectionIdOrName || '').trim();
      const charId = (characterId || '').trim();
      if (!identifier || !charId) {
        throw new DomainError('INVALID_PARAMS', 'Informe a coleção e o ID do personagem.', 400);
      }

      const collection = await this.resolveUserCollection(userId, identifier);
      if (!collection) {
        throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
      }

      const entry = await this.prisma.haremEntry.findUnique({
        where: { userId_characterId: { userId, characterId: charId } },
        include: { character: { select: { id: true, name: true } } },
      });
      if (!entry) {
        throw new DomainError('NOT_IN_HAREM', 'Você não é casado com este personagem.', 400);
      }
      if (entry.collectionId !== collection.id) {
        throw new DomainError('NOT_IN_COLLECTION', `${entry.character.name} não está nesta coleção ("${collection.name}").`, 400);
      }

      const nextState = typeof isHighlighted === 'boolean' ? isHighlighted : !entry.isHighlighted;
      const updated = await this.prisma.haremEntry.update({
        where: { id: entry.id },
        data: { isHighlighted: nextState },
      });

      setAttrs({ 'waifu.collection.highlighted': nextState }, span);
      return {
        success: true,
        collection: { id: collection.id, name: collection.name },
        character: { id: updated.characterId, name: entry.character.name },
        isHighlighted: updated.isHighlighted,
        message: nextState
          ? `💫 ${entry.character.name} em destaque na coleção "${collection.name}"!`
          : `${entry.character.name} saiu dos destaques da coleção "${collection.name}".`,
      };
    });
  }

  /**
   * Define a ordenação manual dos personagens dentro de uma pasta (drag-and-drop).
   * A lista deve conter exatamente os personagens atuais da pasta, sem duplicatas.
   */
  async reorderCollectionCharacters(userId: string, collectionIdOrName: string, orderedCharacterIds: string[]) {
    return withBusinessSpan('collection characters reorder', { 'waifu.user.id': userIdAttr(userId) }, async (span) => {
      const identifier = (collectionIdOrName || '').trim();
      if (!identifier || !Array.isArray(orderedCharacterIds) || orderedCharacterIds.length === 0) {
        throw new DomainError('INVALID_ORDER', 'Lista de ordenação inválida.', 400);
      }
      if (new Set(orderedCharacterIds).size !== orderedCharacterIds.length) {
        throw new DomainError('INVALID_ORDER', 'Lista de ordenação contém personagens duplicados.', 400);
      }

      const collection = await this.resolveUserCollection(userId, identifier);
      if (!collection) {
        throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
      }

      const entries = await this.prisma.haremEntry.findMany({
        where: { userId, collectionId: collection.id },
        select: { id: true, characterId: true },
      });
      const entryByCharacterId = new Map(entries.map((e) => [e.characterId, e]));
      if (entries.length !== orderedCharacterIds.length || orderedCharacterIds.some((id) => !entryByCharacterId.has(id))) {
        throw new DomainError('INVALID_ORDER', 'A lista de ordenação deve conter exatamente os personagens da coleção.', 400);
      }

      await this.prisma.$transaction(
        orderedCharacterIds.map((characterId, index) =>
          this.prisma.haremEntry.update({
            where: { id: entryByCharacterId.get(characterId)!.id },
            data: { collectionOrder: index + 1 },
          })
        )
      );

      setAttrs({ 'waifu.collection.ordered_count': orderedCharacterIds.length }, span);
      return {
        success: true,
        collection: { id: collection.id, name: collection.name },
        count: orderedCharacterIds.length,
        message: `Ordem da coleção "${collection.name}" atualizada!`,
      };
    });
  }

  /**
   * Reordena as coleções do usuário conforme lista de IDs recebida
   */
  async reorderCollections(userId: string, orderedIds: string[]) {
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      throw new DomainError('INVALID_ORDER', 'Lista de ordenação inválida.', 400);
    }

    const userCols = await this.prisma.userCollection.findMany({
      where: { userId },
      select: { id: true },
    });
    const userColIdSet = new Set(userCols.map((c) => c.id));

    // Valida que todos os IDs informados pertencem ao usuário
    for (const id of orderedIds) {
      if (!userColIdSet.has(id)) {
        throw new DomainError('INVALID_COLLECTION_ID', `Coleção "${id}" não pertence a este usuário.`, 400);
      }
    }

    // Atualiza em transação atômica
    await this.prisma.$transaction(
      orderedIds.map((id, index) =>
        this.prisma.userCollection.update({
          where: { id },
          data: { position: index + 1 },
        })
      )
    );

    return this.listUserCollections(userId);
  }

  /**
   * Alterna ou define a visibilidade privada de uma coleção
   */
  async setCollectionPrivacy(userId: string, collectionIdOrName: string, isPrivate?: boolean) {
    const identifier = (collectionIdOrName || '').trim();
    if (!identifier) {
      throw new DomainError('INVALID_IDENTIFIER', 'Informe o ID ou nome da coleção.', 400);
    }

    const collection = await this.resolveUserCollection(userId, identifier);

    if (!collection) {
      throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
    }

    const nextState = typeof isPrivate === 'boolean' ? isPrivate : !collection.isPrivate;

    const updated = await this.prisma.userCollection.update({
      where: { id: collection.id },
      data: { isPrivate: nextState },
    });

    return {
      success: true,
      id: updated.id,
      name: updated.name,
      isPrivate: updated.isPrivate,
      message: updated.isPrivate
        ? `A coleção "${updated.name}" agora é privada e não será exibida no harém público.`
        : `A coleção "${updated.name}" agora é pública.`,
    };
  }

  async setCollectionLock(userId: string, identifier: string, isLocked?: boolean) {
    if (!identifier) {
      throw new DomainError('INVALID_IDENTIFIER', 'Informe o ID ou nome da coleção.', 400);
    }

    const collection = await this.resolveUserCollection(userId, identifier);

    if (!collection) {
      throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
    }

    const nextState = typeof isLocked === 'boolean' ? isLocked : !collection.isLocked;

    const updated = await this.prisma.userCollection.update({
      where: { id: collection.id },
      data: { isLocked: nextState },
    });

    return {
      success: true,
      id: updated.id,
      name: updated.name,
      isLocked: updated.isLocked,
      message: updated.isLocked
        ? `🔒 Coleção "${updated.name}" bloqueada!`
        : `🔓 Coleção "${updated.name}" desbloqueada!`,
    };
  }
}
