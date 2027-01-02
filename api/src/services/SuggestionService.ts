import { PrismaClient, SuggestionType, SuggestionStatus, Rarity, Gender, ListingStatus } from '@prisma/client';
import { Redis } from 'ioredis';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';
import { config } from '../config.js';
import { DomainError } from '../errors/DomainError.js';
import { optimizeImageUnder1Mb, MAX_IMAGE_UPLOAD_BYTES } from '../utils/imageOptimizer.js';
import { CharacterService, slugify, stripMudaeRankTags } from './CharacterService.js';
import { localMarriagePhotoPath } from './HaremService.js';
import { TelegramNotificationService } from './TelegramNotificationService.js';
import { NotificationService } from './NotificationService.js';
import { RarityAdvisorService } from './RarityAdvisorService.js';
import { rejectPendingOffersForListings } from './MarketService.js';
import { DivorceService } from './DivorceService.js';
import { getRarityForMudaeRank, RARITY_ORDER } from './MudaeRankSyncService.js';
import { withBusinessSpan, userIdAttr, setAttrs } from '../telemetry.js';

export type SuggestionBlockDuration = '24h' | '7d' | '30d' | 'forever';

/**
 * Tempos de bloqueio aceitos pela moderação. Único lugar onde esses números existem:
 * o bloqueio de chat (`ChatService`) usa o mesmo mapa para não divergir daqui.
 */
export const BLOCK_SECONDS: Record<SuggestionBlockDuration, number> = {
  '24h': 86400,
  '7d': 7 * 86400,
  '30d': 30 * 86400,
  forever: -1,
};

export const BLOCK_DURATIONS = Object.keys(BLOCK_SECONDS) as SuggestionBlockDuration[];

/** Normaliza um rank do Mudae vindo de JSON/multipart: vazio = não sugerido; inválido = undefined (validação no submit). */
export function parseSuggestedRank(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isInteger(n) && n >= 1 && n <= 10_000_000 ? n : undefined;
}

export interface UserSuggestionBlockInfo {
  userId: string;
  duration: SuggestionBlockDuration;
  blockedAt: string;
  expiresAt: string | null;
  reason?: string;
}

export class SuggestionService {
  private telegramService: TelegramNotificationService;
  private notificationService: NotificationService;
  private rarityAdvisorService: RarityAdvisorService;
  private divorceService: DivorceService;
  private pendingAiEvaluationTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private prisma: PrismaClient,
    private redis: Redis,
    private characterService: CharacterService
  ) {
    this.telegramService = new TelegramNotificationService(this.redis);
    this.notificationService = new NotificationService(this.prisma);
    this.rarityAdvisorService = new RarityAdvisorService();
    this.divorceService = new DivorceService(this.prisma, undefined, this.redis);
  }

  /**
   * Obtém informações de casamento de um personagem
   */
  async getCharacterMarriage(characterId: string, suggesterUserId?: string | null) {
    const haremEntry = await this.prisma.haremEntry.findUnique({
      where: { characterId },
      select: { userId: true, keys: true, user: { select: { id: true, name: true, publicId: true } } },
    });

    if (!haremEntry) {
      return { marriedUser: null, isMarriedToSuggester: false, isSoulmate: false, isSoulmateOfSuggester: false };
    }

    const isMarriedToSuggester = Boolean(suggesterUserId && haremEntry.userId === suggesterUserId);
    const isSoulmate = await this.isSoulmateOfEntry(haremEntry.userId, characterId, haremEntry.keys);
    return {
      marriedUser: { id: haremEntry.user.id, name: haremEntry.user.name, publicId: haremEntry.user.publicId },
      isMarriedToSuggester,
      isSoulmate,
      isSoulmateOfSuggester: Boolean(isSoulmate && isMarriedToSuggester),
    };
  }

  /** Soulmate = dono atual com o total de chaves exigido (10) ou registro em `soulmates` para este personagem. */
  private async isSoulmateOfEntry(ownerUserId: string, characterId: string, keys?: number | null): Promise<boolean> {
    if ((keys ?? 0) >= (config.SOULMATE_KEYS_REQUIRED ?? 10)) return true;
    if (typeof this.prisma.soulmate?.findFirst !== 'function') return false;
    const record = await this.prisma.soulmate.findFirst({
      where: { userId: ownerUserId, characterId },
      select: { id: true },
    });
    return Boolean(record);
  }

  /** Personagem é soulmate do dono atual (chaves ou registro) — raridade travada para sugestões. */
  async isCharacterSoulmate(characterId: string): Promise<boolean> {
    if (typeof this.prisma.haremEntry?.findUnique !== 'function') return false;
    const haremEntry = await this.prisma.haremEntry.findUnique({
      where: { characterId },
      select: { userId: true, keys: true },
    });
    if (!haremEntry) return false;
    return this.isSoulmateOfEntry(haremEntry.userId, characterId, haremEntry.keys);
  }

  /**
   * Verifica se o personagem já foi casado (possui registro atual no harém, já teve claimCount > 0, soulmate ou histórico de divórcio)
   */
  async wasCharacterEverMarried(characterId: string): Promise<boolean> {
    const cleanId = String(characterId).trim();
    const [haremEntry, character, soulmate, divorceTx] = await Promise.all([
      this.prisma.haremEntry?.findFirst
        ? this.prisma.haremEntry.findFirst({
            where: { characterId: cleanId },
            select: { id: true },
          })
        : (this.prisma.haremEntry?.findUnique
            ? this.prisma.haremEntry.findUnique({
                where: { characterId: cleanId },
                select: { id: true },
              })
            : null),
      this.prisma.character?.findFirst
        ? this.prisma.character.findFirst({
            where: {
              OR: [
                { id: cleanId },
                { id: cleanId.toLowerCase() },
              ],
            },
            select: { id: true, claimCount: true },
          })
        : (this.prisma.character?.findUnique
            ? this.prisma.character.findUnique({
                where: { id: cleanId },
                select: { id: true, claimCount: true },
              })
            : null),
      this.prisma.soulmate?.findFirst
        ? this.prisma.soulmate.findFirst({
            where: { characterId: cleanId },
            select: { id: true },
          })
        : null,
      this.prisma.kakeraTransaction?.findFirst
        ? this.prisma.kakeraTransaction.findFirst({
            where: {
              reason: 'DIVORCE',
              metadata: {
                path: ['characterId'],
                equals: cleanId,
              },
            },
            select: { id: true },
          })
        : null,
    ]);

    return Boolean(
      haremEntry ||
      (character && character.claimCount > 0) ||
      soulmate ||
      divorceTx
    );
  }

  /**
   * Bloqueia um usuário para impedi-lo de enviar sugestões (24h, 7d, 30d ou pra sempre)
   */
  async blockUserFromSuggestions(
    userIdOrPublicId: string,
    duration: SuggestionBlockDuration,
    reason = 'Suspeita de spam'
  ): Promise<UserSuggestionBlockInfo> {
    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userIdOrPublicId }, { publicId: userIdOrPublicId }] },
      select: { id: true, publicId: true, name: true },
    });

    if (!user) {
      throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    }

    const seconds = BLOCK_SECONDS[duration];
    if (seconds === undefined) {
      throw new DomainError('INVALID_DURATION', 'Duração de bloqueio inválida. Use: 24h, 7d, 30d ou forever.', 400);
    }

    const now = new Date();
    const expiresAt = seconds > 0 ? new Date(now.getTime() + seconds * 1000).toISOString() : null;

    const blockInfo: UserSuggestionBlockInfo = {
      userId: user.id,
      duration,
      blockedAt: now.toISOString(),
      expiresAt,
      reason,
    };

    const payload = JSON.stringify(blockInfo);

    if (seconds > 0) {
      await this.redis.set(`suggestion:block:${user.id}`, payload, 'EX', seconds);
      await this.redis.set(`suggestion:block:${user.publicId}`, payload, 'EX', seconds);
    } else {
      await this.redis.set(`suggestion:block:${user.id}`, payload);
      await this.redis.set(`suggestion:block:${user.publicId}`, payload);
    }

    return blockInfo;
  }

  /**
   * Desbloqueia um usuário para voltar a enviar sugestões
   */
  async unblockUserFromSuggestions(userIdOrPublicId: string): Promise<boolean> {
    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userIdOrPublicId }, { publicId: userIdOrPublicId }] },
      select: { id: true, publicId: true },
    });

    if (user) {
      await this.redis.del(`suggestion:block:${user.id}`, `suggestion:block:${user.publicId}`);
    } else {
      await this.redis.del(`suggestion:block:${userIdOrPublicId}`);
    }
    return true;
  }

  /**
   * Consulta se o usuário está bloqueado de enviar sugestões
   */
  async getUserSuggestionBlock(userIdOrPublicId: string): Promise<UserSuggestionBlockInfo | null> {
    const raw = await this.redis.get(`suggestion:block:${userIdOrPublicId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  /**
   * Valida se o usuário pode enviar sugestões. Se estiver bloqueado, lança DomainError 403.
   */
  async assertUserNotBlocked(userIdOrPublicId: string): Promise<void> {
    const block = await this.getUserSuggestionBlock(userIdOrPublicId);
    if (block) {
      throw new DomainError(
        'SUGGESTIONS_BLOCKED',
        'Você está temporariamente impedido de enviar sugestões por suspeita de spam.',
        403
      );
    }
  }

  /**
   * Envia uma sugestão de nova raridade para um personagem
   */
  async submitRaritySuggestion(userId: string, characterId: string, suggestedRarity: Rarity, reason: string) {
    return withBusinessSpan('suggestion submit', { 'waifu.suggestion.type': 'RARITY', 'waifu.user.id': userIdAttr(userId) }, () =>
      this.submitRaritySuggestionImpl(userId, characterId, suggestedRarity, reason)
    );
  }

  private async submitRaritySuggestionImpl(userId: string, characterId: string, suggestedRarity: Rarity, reason: string) {
    const character = await this.characterService.findCharacter(characterId);
    if (!character) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.', 404);
    }

    if (character.isMythic) {
      throw new DomainError('CANNOT_SUGGEST_MYTHIC', 'Personagens Míticos são criações sagradas e exclusivas de seus criadores. Sugestões e denúncias não são permitidas.', 400);
    }

    if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
      throw new DomainError('REASON_REQUIRED', 'É obrigatório informar uma justificativa clara (mínimo de 5 caracteres) para a mudança de raridade.', 400);
    }

    if (character.baseRarity === suggestedRarity) {
      throw new DomainError('SAME_RARITY', 'A raridade sugerida é exatamente igual à raridade atual do personagem.', 400);
    }

    if (await this.isCharacterSoulmate(character.id)) {
      throw new DomainError(
        'SOULMATE_RARITY_LOCKED',
        'Personagens soulmate não aceitam sugestões de troca de raridade. Você pode sugerir outros dados (nome, série, gênero, tags, rank ou descrição).',
        400
      );
    }

    // Se o personagem JÁ é Lendário não existe upgrade de raridade (apenas correção de dados),
    // então as travas de "personagem casado não pode virar Lendário" não se aplicam.
    const alreadyLegendary = character.baseRarity === 'LEGENDARY';
    const wasMarried = alreadyLegendary ? false : await this.wasCharacterEverMarried(character.id);
    if (wasMarried) {
      if (suggestedRarity === 'LEGENDARY') {
        throw new DomainError(
          'MARRIED_CHARACTER_MAX_EPIC',
          'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, é necessário criar um novo personagem fornecendo uma nova foto.',
          400
        );
      }

      const normalizedReason = reason
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      const attemptsLegendaryInReason = /\b(lenda\w*|legend\w*|upgrade\w*|subir raridade|aumentar raridade|mudar raridade|virar lenda\w*|passar pra lenda\w*|bota.*lenda\w*|coloca.*lenda\w*|p[oõ]e.*lenda\w*)/i.test(
        normalizedReason
      );
      if (attemptsLegendaryInReason) {
        throw new DomainError(
          'MARRIED_CHARACTER_MAX_EPIC',
          'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Não é permitido solicitar upgrade para Lendário no campo de justificativa.',
          400
        );
      }
    }

    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userId }, { publicId: userId }] },
      select: { id: true, name: true },
    });
    if (!user) {
      throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    }

    await this.assertUserNotBlocked(user.id);

    const fingerprint = createHash('sha256')
      .update(`rarity:${user.id}:${character.id}:${suggestedRarity}`)
      .digest('hex');

    return this.executeWithDebounce(fingerprint, async () => {
      const suggestion = await this.prisma.characterSuggestion.create({
        data: {
          characterId: character.id,
          userId: user.id,
          type: 'RARITY',
          status: 'PENDING',
          currentRarity: character.baseRarity,
          suggestedRarity,
          reason: reason.trim(),
        },
        include: {
          character: {
            select: { id: true, name: true, series: true, baseRarity: true, imageUrls: true },
          },
        },
      });

      const marriageInfo = await this.getCharacterMarriage(character.id, user.id);

      // Notifica Telegram
      await this.telegramService.notifySuggestion({
        id: suggestion.id,
        type: 'RARITY',
        characterId: character.id,
        currentRarity: character.baseRarity,
        suggestedRarity,
        reason: reason.trim(),
        userName: user?.name || userId,
        userId: user.id,
        character: {
          id: character.id,
          name: character.name,
          series: character.series,
          baseRarity: character.baseRarity,
          gender: character.gender,
          description: character.description,
          tags: character.tags,
          imageUrl: this.characterService.getRandomImageUrl(character.id, character.imageUrls),
          rank: character.rank,
          waifuRank: character.waifuRank,
        },
        marriedUser: marriageInfo.marriedUser,
        isMarriedToSuggester: marriageInfo.isMarriedToSuggester,
        isSoulmate: marriageInfo.isSoulmate,
        isSoulmateOfSuggester: marriageInfo.isSoulmateOfSuggester,
      }).catch((err) => console.error('Telegram notification error:', err));

      // Dispara parecer da IA em background (sem travar a interface do usuário)
      this.triggerBackgroundAiEvaluation(suggestion.id);

      return suggestion;
    });
  }

  /**
   * Envia uma sugestão de foto (adicionar nova, excluir errada ou substituir por outra)
   */
  async submitImageSuggestion(
    userId: string,
    characterId: string,
    imageBuffer?: Buffer | null,
    reason?: string,
    action: 'ADD' | 'DELETE' | 'REPLACE' = 'ADD',
    targetPhoto?: string
  ) {
    return withBusinessSpan(
      'suggestion submit',
      {
        'waifu.suggestion.type': 'IMAGE',
        'waifu.suggestion.photo_action': action,
        'waifu.upload.bytes': imageBuffer?.length,
        'waifu.user.id': userIdAttr(userId),
      },
      () => this.submitImageSuggestionImpl(userId, characterId, imageBuffer, reason, action, targetPhoto)
    );
  }

  private async submitImageSuggestionImpl(
    userId: string,
    characterId: string,
    imageBuffer?: Buffer | null,
    reason?: string,
    action: 'ADD' | 'DELETE' | 'REPLACE' = 'ADD',
    targetPhoto?: string
  ) {
    const character = await this.characterService.findCharacter(characterId);
    if (!character) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.', 404);
    }

    if (character.isMythic) {
      throw new DomainError('CANNOT_SUGGEST_MYTHIC', 'Personagens Míticos são criações sagradas e exclusivas de seus criadores. Sugestões e denúncias não são permitidas.', 400);
    }

    if (action === 'DELETE') {
      if (!targetPhoto) {
        throw new DomainError('TARGET_PHOTO_REQUIRED', 'É obrigatório selecionar a foto a ser excluída.', 400);
      }
      if (!reason || reason.trim().length < 5) {
        throw new DomainError('REASON_REQUIRED', 'É obrigatório informar o motivo da exclusão da foto (mínimo de 5 caracteres).', 400);
      }
    } else {
      if (!imageBuffer || imageBuffer.length === 0) {
        throw new DomainError('IMAGE_REQUIRED', 'Buffer de imagem não fornecido ou vazio.', 400);
      }
      if (action === 'REPLACE' && !targetPhoto) {
        throw new DomainError('TARGET_PHOTO_REQUIRED', 'É obrigatório selecionar a foto a ser substituída.', 400);
      }
    }

    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userId }, { publicId: userId }] },
      select: { id: true, name: true },
    });
    if (!user) {
      throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    }

    await this.assertUserNotBlocked(user.id);

    const imgHash = imageBuffer ? createHash('md5').update(imageBuffer).digest('hex') : 'no_img';
    const fingerprint = createHash('sha256')
      .update(`image:${user.id}:${character.id}:${action}:${targetPhoto || ''}:${imgHash}`)
      .digest('hex');

    return this.executeWithDebounce(fingerprint, async () => {
      let relPath: string | null = null;
      const suggestionId = randomUUID();

      if (imageBuffer && imageBuffer.length > 0) {
        if (imageBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
          throw new DomainError('PAYLOAD_TOO_LARGE', 'A imagem enviada é muito grande! Compacte ela antes', 413);
        }
        const optimized = await optimizeImageUnder1Mb(imageBuffer);
        const fileName = `${suggestionId}.${optimized.ext}`;
        const suggestionsDir = path.resolve(config.MEDIA_DIR, 'suggestions');

        await fs.mkdir(suggestionsDir, { recursive: true });
        const filePath = path.join(suggestionsDir, fileName);
        await fs.writeFile(filePath, optimized.buffer);

        relPath = `suggestions/${fileName}`;
      }

      const actionMetadata = JSON.stringify({ action, targetPhoto: targetPhoto || null });

      const suggestion = await this.prisma.characterSuggestion.create({
        data: {
          id: suggestionId,
          characterId: character.id,
          userId: user.id,
          type: 'IMAGE',
          status: 'PENDING',
          imageUrl: relPath,
          description: actionMetadata,
          reason: reason ? reason.trim() : null,
        },
        include: {
          character: {
            select: { id: true, name: true, series: true, baseRarity: true, imageUrls: true },
          },
        },
      });

      const marriageInfo = await this.getCharacterMarriage(character.id, user.id);

      // Notifica Telegram
      await this.telegramService.notifySuggestion({
        id: suggestion.id,
        type: 'IMAGE',
        characterId: character.id,
        imageUrl: relPath,
        photoAction: action,
        targetPhoto,
        reason: reason ? reason.trim() : null,
        userName: user.name || userId,
        userId: user.id,
        character: {
          id: character.id,
          name: character.name,
          series: character.series,
          baseRarity: character.baseRarity,
          gender: character.gender,
          description: character.description,
          tags: character.tags,
          imageUrl: this.characterService.getRandomImageUrl(character.id, character.imageUrls),
          rank: character.rank,
          waifuRank: character.waifuRank,
        },
        marriedUser: marriageInfo.marriedUser,
        isMarriedToSuggester: marriageInfo.isMarriedToSuggester,
        isSoulmate: marriageInfo.isSoulmate,
        isSoulmateOfSuggester: marriageInfo.isSoulmateOfSuggester,
      }).catch((err) => console.error('Telegram notification error:', err));

      // Dispara parecer da IA em background (sem travar a interface do usuário)
      this.triggerBackgroundAiEvaluation(suggestion.id);

      return suggestion;
    });
  }

  /**
   * Envia uma sugestão de foto personalizada para a foto oficial do casamento.
   * Exige estar casado com o personagem; a moderação aprova no /admin (ou Telegram)
   * e a foto enviada passa a valer como foto oficial do casal no site.
   */
  async submitMarriagePhotoSuggestion(
    userId: string,
    characterId: string,
    imageBuffer?: Buffer | null,
    reason?: string
  ) {
    return withBusinessSpan(
      'suggestion submit',
      {
        'waifu.suggestion.type': 'MARRIAGE_PHOTO',
        'waifu.upload.bytes': imageBuffer?.length,
        'waifu.user.id': userIdAttr(userId),
      },
      () => this.submitMarriagePhotoSuggestionImpl(userId, characterId, imageBuffer, reason)
    );
  }

  private async submitMarriagePhotoSuggestionImpl(
    userId: string,
    characterId: string,
    imageBuffer?: Buffer | null,
    reason?: string
  ) {
    const character = await this.characterService.findCharacter(characterId);
    if (!character) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.', 404);
    }

    if (!imageBuffer || imageBuffer.length === 0) {
      throw new DomainError('IMAGE_REQUIRED', 'Buffer de imagem não fornecido ou vazio.', 400);
    }

    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userId }, { publicId: userId }] },
      select: { id: true, name: true },
    });
    if (!user) {
      throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    }

    // Só o cônjuge casado com o personagem pode propor a foto oficial do casamento
    const haremEntry = await this.prisma.haremEntry.findFirst({
      where: { userId: user.id, characterId: character.id },
      select: { id: true },
    });
    if (!haremEntry) {
      throw new DomainError(
        'NOT_IN_HAREM',
        'Você precisa estar casado com este personagem para enviar a foto oficial do casamento.',
        404
      );
    }

    await this.assertUserNotBlocked(user.id);

    const imgHash = createHash('md5').update(imageBuffer).digest('hex');
    const fingerprint = createHash('sha256')
      .update(`marriage_photo:${user.id}:${character.id}:${imgHash}`)
      .digest('hex');

    return this.executeWithDebounce(fingerprint, async () => {
      if (imageBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
        throw new DomainError('PAYLOAD_TOO_LARGE', 'A imagem enviada é muito grande! Compacte ela antes', 413);
      }
      const optimized = await optimizeImageUnder1Mb(imageBuffer);
      const fileName = `${randomUUID()}.${optimized.ext}`;
      const suggestionsDir = path.resolve(config.MEDIA_DIR, 'suggestions');

      await fs.mkdir(suggestionsDir, { recursive: true });
      const filePath = path.join(suggestionsDir, fileName);
      await fs.writeFile(filePath, optimized.buffer);

      const relPath = `suggestions/${fileName}`;

      const suggestion = await this.prisma.characterSuggestion.create({
        data: {
          characterId: character.id,
          userId: user.id,
          type: 'MARRIAGE_PHOTO',
          status: 'PENDING',
          imageUrl: relPath,
          reason: reason ? reason.trim() : null,
        },
        include: {
          character: {
            select: { id: true, name: true, series: true, baseRarity: true, imageUrls: true },
          },
        },
      });

      const marriageInfo = await this.getCharacterMarriage(character.id, user.id);

      // Notifica Telegram
      await this.telegramService.notifySuggestion({
        id: suggestion.id,
        type: 'MARRIAGE_PHOTO',
        characterId: character.id,
        imageUrl: relPath,
        reason: reason ? reason.trim() : null,
        userName: user.name || userId,
        userId: user.id,
        character: {
          id: character.id,
          name: character.name,
          series: character.series,
          baseRarity: character.baseRarity,
          gender: character.gender,
          description: character.description,
          tags: character.tags,
          imageUrl: this.characterService.getRandomImageUrl(character.id, character.imageUrls),
          rank: character.rank,
          waifuRank: character.waifuRank,
        },
        marriedUser: marriageInfo.marriedUser,
        isMarriedToSuggester: marriageInfo.isMarriedToSuggester,
        isSoulmate: marriageInfo.isSoulmate,
        isSoulmateOfSuggester: marriageInfo.isSoulmateOfSuggester,
      }).catch((err) => console.error('Telegram notification error:', err));

      return suggestion;
    });
  }

  /**
   * Envia uma sugestão de edição de informações do personagem (nome, série, gênero, descrição, raridade, tags)
   */
  async submitEditSuggestion(
    userId: string,
    characterId: string,
    data: {
      suggestedName?: string;
      suggestedSeries?: string;
      suggestedGender?: Gender;
      suggestedDescription?: string;
      suggestedPersonality?: string;
      suggestedRarity?: Rarity;
      suggestedTags?: string[];
      suggestedRank?: number | null;
      reason: string;
    }
  ) {
    return withBusinessSpan('suggestion submit', { 'waifu.suggestion.type': 'EDIT', 'waifu.user.id': userIdAttr(userId) }, () =>
      this.submitEditSuggestionImpl(userId, characterId, data)
    );
  }

  private async submitEditSuggestionImpl(
    userId: string,
    characterId: string,
    data: {
      suggestedName?: string;
      suggestedSeries?: string;
      suggestedGender?: Gender;
      suggestedDescription?: string;
      suggestedPersonality?: string;
      suggestedRarity?: Rarity;
      suggestedTags?: string[];
      suggestedRank?: number | null;
      reason: string;
    }
  ) {
    const character = await this.characterService.findCharacter(characterId);
    if (!character) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.', 404);
    }

    if (character.isMythic) {
      throw new DomainError('CANNOT_SUGGEST_MYTHIC', 'Personagens Míticos são criações sagradas e exclusivas de seus criadores. Sugestões e denúncias não são permitidas.', 400);
    }

    if (!data.reason || typeof data.reason !== 'string' || data.reason.trim().length < 5) {
      throw new DomainError('REASON_REQUIRED', 'É obrigatório informar uma justificativa clara (mínimo de 5 caracteres) para as alterações.', 400);
    }

    if (
      data.suggestedRank !== undefined &&
      data.suggestedRank !== null &&
      (!Number.isInteger(data.suggestedRank) || data.suggestedRank < 1 || data.suggestedRank > 10_000_000)
    ) {
      throw new DomainError('INVALID_RANK', 'O rank do Mudae deve ser um número inteiro positivo.', 400);
    }

    if (data.suggestedPersonality !== undefined && data.suggestedPersonality.trim().length > 0) {
      const len = data.suggestedPersonality.trim().length;
      if (len < 20 || len > 360) {
        throw new DomainError('INVALID_PERSONALITY', 'A personalidade deve ter entre 20 e 360 caracteres (2 a 3 traços, voz e tiques).', 400);
      }
    }

    // A tag mudae-rank:* é derivada do campo rank — nunca editável pelo usuário.
    const cleanSuggestedTags = data.suggestedTags !== undefined ? stripMudaeRankTags(data.suggestedTags) : undefined;
    const curTagsNorm = [...stripMudaeRankTags(character.tags)].sort().join(',');
    const sugTagsNorm = [...(cleanSuggestedTags || [])].sort().join(',');
    const tagsChanged = cleanSuggestedTags !== undefined && sugTagsNorm !== curTagsNorm;
    const rankChanged =
      data.suggestedRank !== undefined && data.suggestedRank !== null && data.suggestedRank !== character.rank;

    const hasChanges = Boolean(
      (data.suggestedName && data.suggestedName.trim() !== character.name.trim()) ||
      (data.suggestedSeries && data.suggestedSeries.trim() !== character.series.trim()) ||
      (data.suggestedGender && data.suggestedGender !== character.gender) ||
      (data.suggestedDescription !== undefined && data.suggestedDescription.trim() !== (character.description || '').trim()) ||
      (data.suggestedPersonality !== undefined && data.suggestedPersonality.trim() !== (character.personality || '').trim()) ||
      (data.suggestedRarity && data.suggestedRarity !== character.baseRarity) ||
      tagsChanged ||
      rankChanged
    );

    if (!hasChanges) {
      throw new DomainError('NO_CHANGES', 'Nenhuma alteração foi sugerida em relação aos dados atuais do personagem. Altere ao menos um campo (nome, série, gênero, raridade, tags, rank Mudae ou descrição) antes de enviar.', 400);
    }

    if (data.suggestedRarity && data.suggestedRarity !== character.baseRarity && (await this.isCharacterSoulmate(character.id))) {
      throw new DomainError(
        'SOULMATE_RARITY_LOCKED',
        'Personagens soulmate não aceitam sugestões de troca de raridade. Você pode sugerir outros dados (nome, série, gênero, tags, rank ou descrição).',
        400
      );
    }

    // Personagem que já é Lendário não está passando por upgrade: não há o que verificar.
    const alreadyLegendary = character.baseRarity === 'LEGENDARY';
    const wasMarried = alreadyLegendary ? false : await this.wasCharacterEverMarried(character.id);
    if (wasMarried) {
      if (data.suggestedRarity === 'LEGENDARY') {
        throw new DomainError(
          'MARRIED_CHARACTER_MAX_EPIC',
          'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Você deveria ter feito a sugestão antes de se casar com o personagem, esta ação é mal vista pela administração, pois parece abuso do sistema para tentar fazer upgrade nos seus personagens. Para sugerir a versão Lendária, é necessário criar um novo personagem fornecendo uma nova foto.',
          400
        );
      }

      const normalizedReason = (data.reason || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      const attemptsLegendaryInReason = /\b(lenda\w*|legend\w*|upgrade\w*|subir raridade|aumentar raridade|mudar raridade|virar lenda\w*|passar pra lenda\w*|bota.*lenda\w*|coloca.*lenda\w*|p[oõ]e.*lenda\w*)/i.test(
        normalizedReason
      );
      if (attemptsLegendaryInReason) {
        throw new DomainError(
          'MARRIED_CHARACTER_MAX_EPIC',
          'Este personagem já foi casado. A raridade máxima permitida para o mesmo é ÉPICO. Não é permitido solicitar upgrade para Lendário no campo de justificativa em edições de dados. Para sugerir a versão Lendária, é obrigatório criar um novo personagem fornecendo uma nova foto.',
          400
        );
      }
    }

    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userId }, { publicId: userId }] },
      select: { id: true, name: true },
    });
    if (!user) {
      throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    }

    await this.assertUserNotBlocked(user.id);

    const fingerprint = createHash('sha256')
      .update(
        `edit:${user.id}:${character.id}:${data.suggestedName || ''}:${data.suggestedSeries || ''}:${data.suggestedGender || ''}:${data.suggestedRarity || ''}:${(cleanSuggestedTags || []).join(',')}:${data.suggestedRank ?? ''}:${data.suggestedDescription || ''}:${data.suggestedPersonality || ''}`
      )
      .digest('hex');

    return this.executeWithDebounce(fingerprint, async () => {
      const suggestion = await this.prisma.characterSuggestion.create({
        data: {
          characterId: character.id,
          userId: user.id,
          type: 'EDIT',
          status: 'PENDING',
          characterName: character.name,
          series: character.series,
          description: character.description,
          currentRarity: character.baseRarity,
          suggestedName: data.suggestedName?.trim() || null,
          suggestedSeries: data.suggestedSeries?.trim() || null,
          suggestedGender: data.suggestedGender || null,
          suggestedDescription: data.suggestedDescription !== undefined ? data.suggestedDescription.trim() : null,
          suggestedPersonality: data.suggestedPersonality !== undefined ? data.suggestedPersonality.trim() : null,
          suggestedRarity: data.suggestedRarity || null,
          // Sem suggestedTags, grava as tags atuais (sem mudae-rank:*) para a aprovação não apagar nada.
          suggestedTags: cleanSuggestedTags !== undefined ? cleanSuggestedTags : stripMudaeRankTags(character.tags),
          suggestedRank: data.suggestedRank ?? null,
          reason: data.reason.trim(),
        },
        include: {
          character: {
            select: { id: true, name: true, series: true, baseRarity: true, imageUrls: true },
          },
        },
      });

      const marriageInfo = await this.getCharacterMarriage(character.id, user.id);

      // Notifica Telegram
      await this.telegramService.notifySuggestion({
        id: suggestion.id,
        type: 'EDIT',
        characterId: character.id,
        suggestedName: data.suggestedName?.trim() || null,
        suggestedSeries: data.suggestedSeries?.trim() || null,
        suggestedGender: data.suggestedGender || null,
        suggestedDescription: data.suggestedDescription !== undefined ? data.suggestedDescription.trim() : null,
        suggestedPersonality: data.suggestedPersonality !== undefined ? data.suggestedPersonality.trim() : null,
        suggestedRarity: data.suggestedRarity || null,
        suggestedTags: cleanSuggestedTags || null,
        suggestedRank: data.suggestedRank ?? null,
        reason: data.reason.trim(),
        userName: user.name || userId,
        userId: user.id,
        character: {
          id: character.id,
          name: character.name,
          series: character.series,
          baseRarity: character.baseRarity,
          gender: character.gender,
          description: character.description,
          personality: character.personality,
          tags: character.tags,
          imageUrl: this.characterService.getRandomImageUrl(character.id, character.imageUrls),
          rank: character.rank,
          waifuRank: character.waifuRank,
        },
        marriedUser: marriageInfo.marriedUser,
        isMarriedToSuggester: marriageInfo.isMarriedToSuggester,
        isSoulmate: marriageInfo.isSoulmate,
        isSoulmateOfSuggester: marriageInfo.isSoulmateOfSuggester,
      }).catch((err) => console.error('Telegram notification error:', err));

      // Dispara parecer da IA em background (sem travar a interface do usuário)
      this.triggerBackgroundAiEvaluation(suggestion.id);

      return suggestion;
    });
  }

  /**
   * Envia uma sugestão de NOVO personagem para o catálogo
   */
  async submitNewCharacterSuggestion(
    userId: string,
    data: {
      name: string;
      series: string;
      rarity: Rarity;
      gender?: Gender;
      tags?: string[];
      description?: string;
      reason?: string;
      imageBuffer?: Buffer;
      originCharacterId?: string;
    }
  ) {
    return withBusinessSpan(
      'suggestion submit',
      { 'waifu.suggestion.type': 'NEW_CHARACTER', 'waifu.upload.bytes': data?.imageBuffer?.length, 'waifu.user.id': userIdAttr(userId) },
      () => this.submitNewCharacterSuggestionImpl(userId, data)
    );
  }

  private async submitNewCharacterSuggestionImpl(
    userId: string,
    data: {
      name: string;
      series: string;
      rarity: Rarity;
      gender?: Gender;
      tags?: string[];
      description?: string;
      reason?: string;
      imageBuffer?: Buffer;
      originCharacterId?: string;
    }
  ) {
    if (!data.name || data.name.trim().length < 2) {
      throw new DomainError('INVALID_NAME', 'O nome do personagem deve conter ao menos 2 caracteres.', 400);
    }

    if (!data.series || data.series.trim().length < 2) {
      throw new DomainError('INVALID_SERIES', 'A série/origem deve conter ao menos 2 caracteres.', 400);
    }

    if (data.rarity === 'LEGENDARY' && (!data.imageBuffer || data.imageBuffer.length === 0)) {
      throw new DomainError('IMAGE_REQUIRED', 'É obrigatório fornecer uma nova foto para sugerir um personagem na raridade Lendária.', 400);
    }

    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userId }, { publicId: userId }] },
      select: { id: true, name: true },
    });
    if (!user) {
      throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
    }

    await this.assertUserNotBlocked(user.id);

    const imgHash = data.imageBuffer ? createHash('md5').update(data.imageBuffer).digest('hex') : 'no_img';
    const fingerprint = createHash('sha256')
      .update(
        `new_char:${user.id}:${data.name.trim().toLowerCase()}:${data.series.trim().toLowerCase()}:${data.rarity}:${data.originCharacterId || ''}:${imgHash}`
      )
      .digest('hex');

    return this.executeWithDebounce(fingerprint, async () => {
      let relPath: string | null = null;
      const suggestionId = randomUUID();

      if (data.imageBuffer && data.imageBuffer.length > 0) {
        if (data.imageBuffer.length > MAX_IMAGE_UPLOAD_BYTES) {
          throw new DomainError('PAYLOAD_TOO_LARGE', 'A imagem enviada é muito grande! Compacte ela antes', 413);
        }
        const optimized = await optimizeImageUnder1Mb(data.imageBuffer);
        const fileName = `${suggestionId}.${optimized.ext}`;
        const suggestionsDir = path.resolve(config.MEDIA_DIR, 'suggestions');
        await fs.mkdir(suggestionsDir, { recursive: true });
        const filePath = path.join(suggestionsDir, fileName);
        await fs.writeFile(filePath, optimized.buffer);
        relPath = `suggestions/${fileName}`;
      }

      const suggestion = await this.prisma.characterSuggestion.create({
        data: {
          id: suggestionId,
          characterId: data.originCharacterId || null,
          userId: user.id,
          type: 'NEW_CHARACTER',
          status: 'PENDING',
          characterName: data.name.trim(),
          series: data.series.trim(),
          description: data.description ? data.description.trim() : null,
          suggestedRarity: data.rarity || 'COMMON',
          suggestedGender: data.gender || 'FEMALE',
          suggestedTags: data.tags || [],
          imageUrl: relPath,
          reason: data.reason ? data.reason.trim() : null,
        },
      });

      let marriageInfo: any = { marriedUser: null, isMarriedToSuggester: false, isSoulmate: false, isSoulmateOfSuggester: false };
      let originChar: any = null;
      if (data.originCharacterId) {
        originChar = await this.characterService.findCharacter(data.originCharacterId);
        marriageInfo = await this.getCharacterMarriage(data.originCharacterId, user.id);
      }

      // Notifica Telegram
      await this.telegramService.notifySuggestion({
        id: suggestion.id,
        type: 'NEW_CHARACTER',
        characterId: data.originCharacterId || undefined,
        characterName: data.name.trim(),
        series: data.series.trim(),
        description: data.description ? data.description.trim() : null,
        suggestedRarity: data.rarity || 'COMMON',
        suggestedGender: data.gender || 'FEMALE',
        imageUrl: relPath,
        reason: data.reason ? data.reason.trim() : null,
        userName: user.name || userId,
        userId: user.id,
        character: originChar ? {
          id: originChar.id,
          name: originChar.name,
          series: originChar.series,
          baseRarity: originChar.baseRarity,
          gender: originChar.gender,
          description: originChar.description,
          tags: originChar.tags,
          imageUrl: this.characterService.getRandomImageUrl(originChar.id, originChar.imageUrls),
        } : undefined,
        marriedUser: marriageInfo.marriedUser,
        isMarriedToSuggester: marriageInfo.isMarriedToSuggester,
        isSoulmate: marriageInfo.isSoulmate,
        isSoulmateOfSuggester: marriageInfo.isSoulmateOfSuggester,
      }).catch((err) => console.error('Telegram notification error:', err));

      // Dispara parecer da IA em background (sem travar a interface do usuário)
      this.triggerBackgroundAiEvaluation(suggestion.id);

      return suggestion;
    });
  }

  /**
   * Envia uma denúncia de exclusão para um personagem (botão 🔞 na home ou comando WhatsApp)
   */
  async submitDeleteSuggestion(characterId: string, userId?: string, reason?: string, explicitUserName?: string) {
    return withBusinessSpan('suggestion submit', { 'waifu.suggestion.type': 'DELETE_CHARACTER', 'waifu.user.id': userIdAttr(userId) }, () =>
      this.submitDeleteSuggestionImpl(characterId, userId, reason, explicitUserName)
    );
  }

  private async submitDeleteSuggestionImpl(characterId: string, userId?: string, reason?: string, explicitUserName?: string) {
    const character = await this.characterService.findCharacter(characterId);
    if (!character) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.', 404);
    }

    if (character.isMythic) {
      throw new DomainError('CANNOT_SUGGEST_MYTHIC', 'Personagens Míticos são criações sagradas e exclusivas de seus criadores. Sugestões e denúncias não são permitidas.', 400);
    }

    let userName = explicitUserName || 'Anônimo na Web';
    let resolvedUserId: string | null = null;
    if (userId) {
      const user = await this.prisma.user.findFirst({
        where: { OR: [{ id: userId }, { publicId: userId }] },
        select: { id: true, name: true },
      });
      if (user) {
        resolvedUserId = user.id;
        if (!explicitUserName && user.name) userName = user.name;
      }
    }

    if (resolvedUserId) {
      await this.assertUserNotBlocked(resolvedUserId);
    } else if (userId) {
      await this.assertUserNotBlocked(userId);
    }

    const fingerprint = createHash('sha256')
      .update(`delete:${resolvedUserId || userId || 'anon'}:${character.id}:${(reason || '').trim()}`)
      .digest('hex');

    return this.executeWithDebounce(fingerprint, async () => {
      const suggestion = await this.prisma.characterSuggestion.create({
        data: {
          characterId: character.id,
          userId: resolvedUserId,
          type: 'DELETE_CHARACTER',
          status: 'PENDING',
          reason: reason ? reason.trim() : 'Conteúdo inadequado ou denúncia de exclusão (🔞).',
        },
        include: {
          character: {
            select: { id: true, name: true, series: true, baseRarity: true, imageUrls: true },
          },
        },
      });

      const marriageInfo = await this.getCharacterMarriage(character.id, resolvedUserId);

      // Notifica Telegram
      await this.telegramService.notifySuggestion({
        id: suggestion.id,
        type: 'DELETE_CHARACTER',
        characterId: character.id,
        reason: reason ? reason.trim() : 'Conteúdo inadequado ou denúncia de exclusão (🔞).',
        userName,
        userId: resolvedUserId,
        character: {
          id: character.id,
          name: character.name,
          series: character.series,
          baseRarity: character.baseRarity,
          gender: character.gender,
          description: character.description,
          tags: character.tags,
          imageUrl: this.characterService.getRandomImageUrl(character.id, character.imageUrls),
          rank: character.rank,
          waifuRank: character.waifuRank,
        },
        marriedUser: marriageInfo.marriedUser,
        isMarriedToSuggester: marriageInfo.isMarriedToSuggester,
        isSoulmate: marriageInfo.isSoulmate,
        isSoulmateOfSuggester: marriageInfo.isSoulmateOfSuggester,
      }).catch((err) => console.error('Telegram notification error:', err));

      // Dispara parecer da IA em background (sem travar a interface do usuário)
      this.triggerBackgroundAiEvaluation(suggestion.id);

      return suggestion;
    });
  }

  /**
   * Lista sugestões com filtros e paginação
   */
  /**
   * Classifica se uma sugestão EDIT altera raridade e/ou dados gerais do personagem
   */
  private classifyEditSuggestionChanges(s: {
    type: string;
    currentRarity?: string | null;
    suggestedRarity?: string | null;
    suggestedName?: string | null;
    suggestedSeries?: string | null;
    suggestedGender?: string | null;
    suggestedDescription?: string | null;
    suggestedPersonality?: string | null;
    suggestedTags?: string[] | null;
    suggestedRank?: number | null;
    character?: {
      name?: string | null;
      series?: string | null;
      baseRarity?: string | null;
      gender?: string | null;
      description?: string | null;
      personality?: string | null;
      tags?: string[] | null;
      rank?: number | null;
    } | null;
  }): { rarityChanged: boolean; generalChanged: boolean } {
    const char = s.character;
    const baseRarity = s.currentRarity || char?.baseRarity || null;
    const rarityChanged = Boolean(s.suggestedRarity && (!baseRarity || s.suggestedRarity !== baseRarity));
    const mudaeRankChanged =
      s.suggestedRank !== undefined && s.suggestedRank !== null && s.suggestedRank !== (char?.rank ?? null);

    if (!char) {
      return { rarityChanged, generalChanged: !rarityChanged || mudaeRankChanged };
    }

    const nameChanged = Boolean(s.suggestedName && s.suggestedName.trim() !== (char.name || '').trim());
    const seriesChanged = Boolean(s.suggestedSeries && s.suggestedSeries.trim() !== (char.series || '').trim());
    const genderChanged = Boolean(s.suggestedGender && s.suggestedGender !== char.gender);

    const curTagsNorm = [...stripMudaeRankTags(char.tags)].sort().join(',');
    const sugTagsNorm = [...stripMudaeRankTags(s.suggestedTags)].sort().join(',');
    const tagsChanged = s.suggestedTags !== undefined && s.suggestedTags !== null && sugTagsNorm !== curTagsNorm;

    const curDesc = (char.description || '').trim();
    const sugDesc = (s.suggestedDescription || '').trim();
    const descChanged =
      s.suggestedDescription !== undefined && s.suggestedDescription !== null && sugDesc !== curDesc;

    const curPers = (char.personality || '').trim();
    const sugPers = (s.suggestedPersonality || '').trim();
    const persChanged =
      s.suggestedPersonality !== undefined && s.suggestedPersonality !== null && sugPers !== curPers;
    const generalChanged = nameChanged || seriesChanged || genderChanged || tagsChanged || descChanged || persChanged || mudaeRankChanged;
    return { rarityChanged, generalChanged };
  }

  async listSuggestions(filter: {
    status?: SuggestionStatus | 'all';
    type?: SuggestionType | 'IMAGE_REPLACE' | 'IMAGE_ADD' | 'IMAGE_DELETE' | 'REPORT_REMOVE' | 'all' | string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: any = {};
    if (filter.status && filter.status !== 'all') {
      where.status = filter.status;
    }

    const suggestionInclude = {
      character: {
        select: {
          id: true,
          name: true,
          series: true,
          baseRarity: true,
          gender: true,
          isActive: true,
          description: true,
          tags: true,
          rank: true,
          imageUrls: true,
          haremEntries: {
            select: {
              keys: true,
              user: {
                select: { id: true, name: true, publicId: true },
              },
            },
          },
        },
      },
      user: {
        select: { id: true, publicId: true, name: true },
      },
    };

    let total: number;
    let suggestions: any[];

    if (filter.type === 'RARITY' || filter.type === 'EDIT') {
      const candidateWhere: any = {
        ...where,
        type: filter.type === 'RARITY' ? { in: ['RARITY', 'EDIT'] } : 'EDIT',
      };

      const candidates = await this.prisma.characterSuggestion.findMany({
        where: candidateWhere,
        orderBy: [{ createdAt: 'desc' }],
        select: {
          id: true,
          type: true,
          currentRarity: true,
          suggestedRarity: true,
          suggestedName: true,
          suggestedSeries: true,
          suggestedGender: true,
          suggestedDescription: true,
          suggestedTags: true,
          suggestedRank: true,
          character: {
            select: {
              name: true,
              series: true,
              baseRarity: true,
              gender: true,
              description: true,
              tags: true,
              rank: true,
            },
          },
        },
      });

      const matchingIds = candidates
        .filter((s) => {
          if (s.type === 'RARITY') {
            return filter.type === 'RARITY';
          }
          const { rarityChanged, generalChanged } = this.classifyEditSuggestionChanges(s);
          if (filter.type === 'RARITY') {
            return rarityChanged;
          }
          // Dados Gerais (EDIT): exclui sugestões que sejam apenas troca de raridade
          return generalChanged || !rarityChanged;
        })
        .map((s) => s.id);

      total = matchingIds.length;
      const pageIds = matchingIds.slice(skip, skip + limit);

      if (pageIds.length === 0) {
        suggestions = [];
      } else {
        const fetched = await this.prisma.characterSuggestion.findMany({
          where: { id: { in: pageIds } },
          include: suggestionInclude,
        });
        const byId = new Map(fetched.map((item) => [item.id, item]));
        suggestions = pageIds.map((id) => byId.get(id)).filter(Boolean);
      }
    } else {
      if (filter.type && filter.type !== 'all') {
        if (filter.type === 'IMAGE_REPLACE') {
          where.type = 'IMAGE';
          where.description = { contains: '"action":"REPLACE"' };
        } else if (filter.type === 'IMAGE_ADD') {
          where.type = 'IMAGE';
          where.OR = [
            { description: null },
            {
              AND: [
                { NOT: { description: { contains: '"action":"REPLACE"' } } },
                { NOT: { description: { contains: '"action":"DELETE"' } } },
              ],
            },
          ];
        } else if (filter.type === 'IMAGE_DELETE') {
          where.type = 'IMAGE';
          where.description = { contains: '"action":"DELETE"' };
        } else if (filter.type === 'REPORT_REMOVE') {
          where.type = 'DELETE_CHARACTER';
        } else {
          where.type = filter.type;
        }
      }

      [total, suggestions] = await Promise.all([
        this.prisma.characterSuggestion.count({ where }),
        this.prisma.characterSuggestion.findMany({
          where,
          skip,
          take: limit,
          orderBy: [{ createdAt: 'desc' }],
          include: suggestionInclude,
        }),
      ]);
    }

    const userIds = [...new Set(suggestions.map((s) => s.userId).filter(Boolean))] as string[];
    const blockMap: Record<string, UserSuggestionBlockInfo> = {};
    if (userIds.length > 0) {
      const blockKeys = userIds.map((uid) => `suggestion:block:${uid}`);
      const rawBlocks = await this.redis.mget(blockKeys);
      rawBlocks.forEach((b) => {
        if (b) {
          try {
            const parsed = JSON.parse(b);
            if (parsed?.userId) {
              blockMap[parsed.userId] = parsed;
            }
          } catch (_) {}
        }
      });
    }

    const advisorKeys = suggestions.map((s) => `suggestion:ai:${s.id}`);
    const rawAdvisors = advisorKeys.length > 0 ? await this.redis.mget(advisorKeys) : [];
    const advisorMap: Record<string, any> = {};
    rawAdvisors.forEach((raw, idx) => {
      if (raw) {
        try {
          advisorMap[suggestions[idx].id] = JSON.parse(raw);
        } catch (_) {}
      }
    });

    const soulmatePairs = new Set<string>();
    const listedCharacterIds = [...new Set(suggestions.map((s) => s.characterId).filter(Boolean))] as string[];
    if (listedCharacterIds.length > 0 && typeof this.prisma.soulmate?.findMany === 'function') {
      const records = await this.prisma.soulmate.findMany({
        where: { characterId: { in: listedCharacterIds } },
        select: { userId: true, characterId: true },
      });
      records.forEach((r) => soulmatePairs.add(`${r.userId}:${r.characterId}`));
    }

    return {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      data: suggestions.map((s) => {
        let actionData: { action?: string; targetPhoto?: string } | null = null;
        if (s.type === 'IMAGE' && s.description) {
          try {
            actionData = JSON.parse(s.description);
          } catch (_) {}
        }

        const marriedUser = s.character?.haremEntries?.[0]?.user || null;
        const isMarriedToSuggester = Boolean(marriedUser && s.userId && marriedUser.id === s.userId);
        const isSoulmate = Boolean(
          (s.character?.haremEntries?.[0]?.keys ?? 0) >= (config.SOULMATE_KEYS_REQUIRED ?? 10) ||
          (marriedUser && s.characterId ? soulmatePairs.has(`${marriedUser.id}:${s.characterId}`) : false)
        );
        const userBlock = s.userId ? blockMap[s.userId] || null : null;

        return {
          id: s.id,
          characterId: s.characterId,
          userId: s.userId,
          type: s.type,
          status: s.status,
          characterName: s.characterName,
          series: s.series,
          description: s.description,
          actionData,
          aiAdvisor: advisorMap[s.id] || null,
          currentRarity: s.currentRarity,
          suggestedRarity: s.suggestedRarity,
          suggestedName: s.suggestedName,
          suggestedSeries: s.suggestedSeries,
          suggestedGender: s.suggestedGender,
          suggestedDescription: s.suggestedDescription,
          suggestedTags: s.suggestedTags,
          suggestedRank: s.suggestedRank,
          reason: s.reason,
          imageUrl: s.imageUrl ? `${config.PUBLIC_BASE_URL}/media/${s.imageUrl}` : null,
          rawImageUrl: s.imageUrl,
          reviewedAt: s.reviewedAt,
          reviewedBy: s.reviewedBy,
          rejectionReason: s.rejectionReason,
          createdAt: s.createdAt,
          marriage: marriedUser ? { id: marriedUser.id, name: marriedUser.name, publicId: marriedUser.publicId } : null,
          isMarriedToSuggester,
          isSoulmate,
          isSoulmateOfSuggester: Boolean(isSoulmate && isMarriedToSuggester),
          isUserBlocked: Boolean(userBlock),
          userBlockInfo: userBlock,
          character: s.character
            ? {
                ...s.character,
                imageUrl: this.characterService.getRandomImageUrl(s.character.id, s.character.imageUrls),
                imageUrls: s.character.imageUrls.map((img: string) => this.characterService.formatImageUrl(s.character!.id, img)),
                rawImageUrls: s.character.imageUrls,
              }
            : null,
          user: s.user
            ? {
                id: s.user.id,
                name: s.user.name,
                publicId: s.user.publicId,
              }
            : null,
        };
      }),
    };
  }

  /**
   * Contagem de sugestões PENDING por tipo de filtro da aba de moderação.
   * Reusa a mesma semântica de listSuggestions (subdivisão de IMAGE em
   * REPLACE/ADD/DELETE e divisão RARITY/EDIT via classifyEditSuggestionChanges)
   * para que os contadores das pílulas batam com o que cada filtro exibe.
   */
  async getPendingTypeCounts() {
    const pending = await this.prisma.characterSuggestion.findMany({
      where: { status: 'PENDING' },
      select: {
        id: true,
        type: true,
        description: true,
        currentRarity: true,
        suggestedRarity: true,
        suggestedName: true,
        suggestedSeries: true,
        suggestedGender: true,
        suggestedDescription: true,
        suggestedTags: true,
        suggestedRank: true,
        character: {
          select: {
            name: true,
            series: true,
            baseRarity: true,
            gender: true,
            description: true,
            tags: true,
            rank: true,
          },
        },
      },
    });

    const byType: Record<string, number> = {
      all: pending.length,
      IMAGE_REPLACE: 0,
      IMAGE_ADD: 0,
      IMAGE_DELETE: 0,
      MARRIAGE_PHOTO: 0,
      REPORT_REMOVE: 0,
      RARITY: 0,
      NEW_CHARACTER: 0,
      EDIT: 0,
    };

    for (const s of pending) {
      if (s.type === 'IMAGE') {
        const desc = s.description || '';
        if (desc.includes('"action":"REPLACE"')) byType.IMAGE_REPLACE++;
        else if (desc.includes('"action":"DELETE"')) byType.IMAGE_DELETE++;
        else byType.IMAGE_ADD++;
      } else if (s.type === 'MARRIAGE_PHOTO') {
        byType.MARRIAGE_PHOTO++;
      } else if (s.type === 'DELETE_CHARACTER') {
        byType.REPORT_REMOVE++;
      } else if (s.type === 'NEW_CHARACTER') {
        byType.NEW_CHARACTER++;
      } else if (s.type === 'RARITY') {
        byType.RARITY++;
      } else if (s.type === 'EDIT') {
        const { rarityChanged, generalChanged } = this.classifyEditSuggestionChanges(s);
        if (rarityChanged) byType.RARITY++;
        if (generalChanged || !rarityChanged) byType.EDIT++;
      }
    }

    return { total: pending.length, byType };
  }

  /**
   * Lista sugestões de um usuário específico
   */
  async listUserSuggestions(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { OR: [{ id: userId }, { publicId: userId }] },
      select: { id: true },
    });
    const targetUserId = user ? user.id : userId;

    const suggestions = await this.prisma.characterSuggestion.findMany({
      where: { userId: targetUserId },
      orderBy: [{ createdAt: 'desc' }],
      include: {
        character: {
          select: { id: true, name: true, series: true, baseRarity: true, imageUrls: true },
        },
      },
    });

    return suggestions.map((s) => {
      let actionData: { action?: string; targetPhoto?: string } | null = null;
      if (s.type === 'IMAGE' && s.description) {
        try {
          actionData = JSON.parse(s.description);
        } catch (_) {}
      }

      return {
        id: s.id,
        characterId: s.characterId,
        type: s.type,
        status: s.status,
        characterName: s.characterName,
        series: s.series,
        description: s.description,
        actionData,
        currentRarity: s.currentRarity,
        suggestedRarity: s.suggestedRarity,
        suggestedName: s.suggestedName,
        suggestedSeries: s.suggestedSeries,
        suggestedGender: s.suggestedGender,
        suggestedDescription: s.suggestedDescription,
        suggestedTags: s.suggestedTags,
        suggestedRank: s.suggestedRank,
        reason: s.reason,
        imageUrl: s.imageUrl ? `${config.PUBLIC_BASE_URL}/media/${s.imageUrl}` : null,
        reviewedAt: s.reviewedAt,
        reviewedBy: s.reviewedBy,
        rejectionReason: s.rejectionReason,
        createdAt: s.createdAt,
        character: s.character
          ? {
              ...s.character,
              imageUrl: this.characterService.getRandomImageUrl(s.character.id, s.character.imageUrls),
              imageUrls: s.character.imageUrls.map((img) => this.characterService.formatImageUrl(s.character!.id, img)),
              rawImageUrls: s.character.imageUrls,
            }
          : null,
      };
    });
  }

  /**
   * Aceita uma sugestão e aplica a alteração automaticamente
   */
  async approveSuggestion(
    suggestionId: string,
    reviewedBy = 'admin',
    overrideRarity?: string,
    overridePhotoAction?: 'ADD' | 'REPLACE'
  ) {
    return withBusinessSpan('suggestion approve', {}, () =>
      this.approveSuggestionImpl(suggestionId, reviewedBy, overrideRarity, overridePhotoAction)
    );
  }

  private async approveSuggestionImpl(
    suggestionId: string,
    reviewedBy = 'admin',
    overrideRarity?: string,
    overridePhotoAction?: 'ADD' | 'REPLACE'
  ) {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
      include: { character: true },
    });

    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }

    setAttrs({ 'waifu.suggestion.type': suggestion.type });
    if (suggestion.status !== 'PENDING') {
      throw new DomainError('SUGGESTION_ALREADY_REVIEWED', `Esta sugestão já foi avaliada anteriormente (${suggestion.status}).`, 400);
    }

    // Snapshot pré-aprovação para o "Desfazer" (capturado antes de qualquer mutação).
    let undoSnapshot: any = await this.captureUndoSnapshot(suggestion);

    const validRarities = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'];
    const chosenRarity = overrideRarity && validRarities.includes(overrideRarity.toUpperCase())
      ? (overrideRarity.toUpperCase() as Rarity)
      : null;

    let successMessage = 'Sugestão aprovada e aplicada com sucesso!';
    const changesSummary: string[] = [];

    if (suggestion.type === 'RARITY' && suggestion.character) {
      const finalRarity = chosenRarity || suggestion.suggestedRarity || 'COMMON';
      // Sem upgrade real de raridade (o personagem já é Lendário), a trava de casamento não se aplica.
      if (finalRarity === 'LEGENDARY' && suggestion.character.baseRarity !== 'LEGENDARY') {
        const wasMarried = await this.wasCharacterEverMarried(suggestion.character.id);
        if (wasMarried) {
          throw new DomainError(
            'MARRIED_CHARACTER_CANNOT_BE_LEGENDARY',
            `O personagem ${suggestion.character.name} já foi casado e sua raridade máxima permitida é ÉPICO. Para versão Lendária, deve ser criado um novo personagem.`,
            400
          );
        }
      }
      await this.prisma.character.update({
        where: { id: suggestion.character.id },
        data: { baseRarity: finalRarity },
      });
      changesSummary.push(`Raridade alterada de ${suggestion.character.baseRarity} para ${finalRarity}`);
      successMessage = `Raridade de ${suggestion.character.name} alterada para ${finalRarity}!`;
    } else if (suggestion.type === 'EDIT' && suggestion.character) {
      const dataToUpdate: any = {};
      if (suggestion.suggestedName) {
        dataToUpdate.name = suggestion.suggestedName;
        if (suggestion.suggestedName !== suggestion.character.name) {
          changesSummary.push(`Nome atualizado para "${suggestion.suggestedName}"`);
        }
      }
      if (suggestion.suggestedSeries) {
        dataToUpdate.series = suggestion.suggestedSeries;
        if (suggestion.suggestedSeries !== suggestion.character.series) {
          changesSummary.push(`Série atualizada para "${suggestion.suggestedSeries}"`);
        }
      }
      if (suggestion.suggestedGender) {
        dataToUpdate.gender = suggestion.suggestedGender;
        if (suggestion.suggestedGender !== suggestion.character.gender) {
          changesSummary.push(`Gênero atualizado para ${suggestion.suggestedGender}`);
        }
      }
      if (suggestion.suggestedDescription !== null && suggestion.suggestedDescription !== undefined) {
        dataToUpdate.description = suggestion.suggestedDescription;
        changesSummary.push('Biografia/Descrição atualizada');
      }
      if (suggestion.suggestedPersonality !== null && suggestion.suggestedPersonality !== undefined) {
        dataToUpdate.personality = suggestion.suggestedPersonality;
        changesSummary.push('Personalidade atualizada');
      }
      const targetRarity = chosenRarity || suggestion.suggestedRarity || null;
      if (targetRarity && targetRarity !== suggestion.character.baseRarity) {
        dataToUpdate.baseRarity = targetRarity;
        changesSummary.push(`Raridade alterada para ${targetRarity}`);
      }
      // Se o personagem JÁ é Lendário, manter Lendário não é upgrade de raridade: nenhuma verificação é feita.
      if (targetRarity === 'LEGENDARY' && suggestion.character.baseRarity !== 'LEGENDARY') {
        const wasMarried = await this.wasCharacterEverMarried(suggestion.character.id);
        if (wasMarried) {
          throw new DomainError(
            'MARRIED_CHARACTER_CANNOT_BE_LEGENDARY',
            `O personagem ${suggestion.character.name} já foi casado e sua raridade máxima permitida é ÉPICO. Para versão Lendária, deve ser criado um novo personagem.`,
            400
          );
        }
      }
      const hasSuggestedTags = suggestion.suggestedTags !== undefined && suggestion.suggestedTags !== null;
      const hasSuggestedRank = suggestion.suggestedRank !== undefined && suggestion.suggestedRank !== null;
      if (hasSuggestedRank && suggestion.suggestedRank !== suggestion.character.rank) {
        dataToUpdate.rank = suggestion.suggestedRank;
        changesSummary.push(`Rank Mudae atualizado de ${suggestion.character.rank ?? '(sem rank)'} para ${suggestion.suggestedRank}`);
      }
      if (hasSuggestedTags || hasSuggestedRank) {
        // mudae-rank:* é derivada do rank: preserva/sincroniza a partir dele, nunca da lista sugerida.
        const baseTags = stripMudaeRankTags(hasSuggestedTags ? suggestion.suggestedTags : suggestion.character.tags);
        const effectiveRank = hasSuggestedRank ? suggestion.suggestedRank : suggestion.character.rank;
        dataToUpdate.tags = effectiveRank != null ? [...baseTags, `mudae-rank:${effectiveRank}`] : baseTags;
        if (hasSuggestedTags) {
          changesSummary.push(`Tags atualizadas: ${baseTags.length > 0 ? baseTags.join(', ') : '(nenhuma)'}`);
        }
      }

      const updated = await this.prisma.character.update({
        where: { id: suggestion.character.id },
        data: dataToUpdate,
      });
      successMessage = `Dados de ${updated.name} atualizados com sucesso!`;
    } else if (suggestion.type === 'IMAGE' && suggestion.character) {
      let actionData: { action?: string; targetPhoto?: string } | null = null;
      if (suggestion.description) {
        try {
          actionData = JSON.parse(suggestion.description);
        } catch (_) {}
      }

      // Moderador pode forçar ação explícita (ADD ou REPLACE); senão respeita a proposta original
      const effectiveAction = overridePhotoAction || actionData?.action || 'ADD';

      if (effectiveAction === 'DELETE' && actionData?.targetPhoto) {
        const target = actionData.targetPhoto;
        const filtered = (suggestion.character.imageUrls || []).filter((img) =>
          img !== target && !img.endsWith(target) && !target.endsWith(img)
        );
        await this.prisma.character.update({
          where: { id: suggestion.character.id },
          data: { imageUrls: filtered },
        });
        changesSummary.push('Foto removida da galeria');
        successMessage = `Foto de ${suggestion.character.name} removida com sucesso!`;
      } else if (effectiveAction === 'REPLACE' && suggestion.imageUrl) {
        const sourcePath = path.resolve(config.MEDIA_DIR, suggestion.imageUrl);
        const uploadsDir = path.resolve(config.MEDIA_DIR, 'uploads', 'characters', suggestion.character.id);
        await fs.mkdir(uploadsDir, { recursive: true });

        const targetFileName = `${Date.now()}_default.png`;
        const targetFilePath = path.join(uploadsDir, targetFileName);

        try {
          await fs.copyFile(sourcePath, targetFilePath);
          const newRelPath = `uploads/characters/${suggestion.character.id}/${targetFileName}`;
          const target = actionData?.targetPhoto || suggestion.character.imageUrls[0];
          const currentList = [...(suggestion.character.imageUrls || [])];
          let idx = -1;
          if (target) {
            idx = currentList.findIndex((img) =>
              img === target || img.endsWith(target) || target.endsWith(img)
            );
          }
          if (idx === -1 && currentList.length > 0) {
            idx = 0; // Substitui a primeira foto se alvo não foi localizado ou não especificado
          }

          if (idx !== -1) {
            currentList[idx] = newRelPath;
          } else {
            currentList.unshift(newRelPath);
          }

          await this.prisma.character.update({
            where: { id: suggestion.character.id },
            data: { imageUrls: currentList },
          });
          changesSummary.push('Foto principal da galeria substituída');
          successMessage = `Foto de ${suggestion.character.name} substituída com sucesso!`;
        } catch (err: any) {
          throw new DomainError('IMAGE_APPLY_FAILED', `Falha ao processar substituição de imagem: ${err.message}`, 500);
        }
      } else if (suggestion.imageUrl) {
        // ADD normal: adiciona à galeria sem apagar nenhuma foto existente
        await this.addImageToGallery(suggestion.character.id, suggestion.imageUrl, suggestion.character.imageUrls);
        changesSummary.push('Nova foto adicionada à galeria');
        successMessage = `Nova foto aplicada a ${suggestion.character.name}!`;
      }
    } else if (suggestion.type === 'MARRIAGE_PHOTO' && suggestion.character) {
      // Foto personalizada aprovada: vira a foto oficial do casamento do personagem
      // (media/marriages/<characterId>.jpg), com prioridade sobre a foto gerada pela Ravena.
      if (!suggestion.imageUrl) {
        throw new DomainError('IMAGE_APPLY_FAILED', 'Sugestão de foto de casamento sem imagem para aplicar.', 500);
      }
      const sourcePath = path.resolve(config.MEDIA_DIR, suggestion.imageUrl);
      const targetFilePath = localMarriagePhotoPath(config.MEDIA_DIR, suggestion.character.id);
      try {
        await fs.mkdir(path.dirname(targetFilePath), { recursive: true });
        await sharp(sourcePath).jpeg({ quality: 90 }).toFile(targetFilePath);
      } catch (err: any) {
        throw new DomainError('IMAGE_APPLY_FAILED', `Falha ao processar foto de casamento: ${err.message}`, 500);
      }
      changesSummary.push('Foto oficial do casamento atualizada com a foto enviada pelo jogador');
      successMessage = `Foto de casamento de ${suggestion.character.name} atualizada com a foto enviada!`;
    } else if (suggestion.type === 'NEW_CHARACTER') {
      const charName = suggestion.characterName || 'Personagem Sem Nome';
      const baseSlug = slugify(charName) || `char-${Date.now()}`;
      let targetId = baseSlug;

      // Verifica se id já existe
      const existing = await this.prisma.character.findUnique({ where: { id: targetId } });
      if (existing) {
        const candidateId = `${baseSlug}-legendary`;
        const candidateExists = await this.prisma.character.findUnique({ where: { id: candidateId } });
        targetId = candidateExists
          ? `${baseSlug}-${Math.floor(Math.random() * 9000 + 1000)}`
          : candidateId;
      }

      let officialImages: string[] = [];
      if (suggestion.imageUrl) {
        const sourcePath = path.resolve(config.MEDIA_DIR, suggestion.imageUrl);
        const uploadsDir = path.resolve(config.MEDIA_DIR, 'uploads', 'characters', targetId);
        await fs.mkdir(uploadsDir, { recursive: true });

        const targetFileName = 'default.png';
        const targetFilePath = path.join(uploadsDir, targetFileName);

        try {
          await fs.copyFile(sourcePath, targetFilePath);
          officialImages = [`uploads/characters/${targetId}/${targetFileName}`];
        } catch (_) {}
      }

      const createdChar = await this.prisma.character.create({
        data: {
          id: targetId,
          name: charName,
          series: suggestion.series || 'Indefinida',
          gender: suggestion.suggestedGender || 'FEMALE',
          tags: suggestion.suggestedTags || [],
          description: suggestion.description || null,
          baseRarity: chosenRarity || suggestion.suggestedRarity || 'COMMON',
          imageUrls: officialImages,
          isActive: true,
        },
      });

      // Se o usuário que sugeriu tiver espaço na wishlist, adiciona automaticamente
      if (suggestion.userId) {
        const currentCount = await this.prisma.wishlistEntry.count({
          where: { userId: suggestion.userId },
        });
        if (currentCount < config.WISHLIST_MAX_ITEMS) {
          await this.prisma.wishlistEntry.create({
            data: {
              userId: suggestion.userId,
              characterId: createdChar.id,
            },
          });
        }
      }

      // Vincula a sugestão ao id criado
      undoSnapshot = { createdCharacterId: createdChar.id };
      await this.prisma.characterSuggestion.update({
        where: { id: suggestion.id },
        data: { characterId: createdChar.id },
      });

      successMessage = `Personagem ${createdChar.name} criado e adicionado ao catálogo com sucesso!`;
    } else if (suggestion.type === 'DELETE_CHARACTER' && suggestion.characterId) {
      // Quem era casado perde o personagem e recebe compensação (antes de desativar, para o rank ainda contar)
      const compensation = await this.divorceService.compensateReportRemoval(
        suggestion.characterId,
        suggestion.userId
      );
      const investmentRefunds = await this.divorceService.refundReportRemovalInvestments(
        suggestion.characterId
      );
      await this.prisma.character.update({
        where: { id: suggestion.characterId },
        data: { isActive: false },
      });
      await this.cancelActiveListingsForCharacter(suggestion.characterId);
      successMessage = `Personagem desativado/removido do catálogo com sucesso.`;
      const currency = `${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}`;
      if (compensation) {
        successMessage += ` Dono compensado com ${compensation.compensation} ${currency} (${compensation.compensationMultiplier}x o divórcio${compensation.selfReported ? ', autodenúncia' : ''}).`;
        this.notificationService
          .createNotification({
            userId: compensation.userId,
            type: 'SYSTEM',
            title: 'Personagem removido do catálogo',
            message: `${compensation.characterName} foi removido do catálogo após denúncia e saiu do seu harém. Você recebeu ${compensation.compensation} ${currency} de compensação (${compensation.compensationMultiplier}x o valor do divórcio).`,
            metadata: {
              characterId: compensation.characterId,
              compensation: compensation.compensation,
              compensationMultiplier: compensation.compensationMultiplier,
            },
            force: true,
          })
          .catch((err) => console.error('Erro ao notificar compensação por denúncia:', err));
      }
      if (investmentRefunds.length > 0) {
        successMessage += this.notifyReportInvestmentRefunds(investmentRefunds, currency);
      }
    }

    // Notifica jogadores casados ou que têm na wishlist se houve alteração em waifu existente
    if (changesSummary.length > 0 && suggestion.character?.id) {
      this.notificationService
        .notifyCharacterModification(suggestion.character.id, changesSummary)
        .catch((err) => console.error('Erro ao notificar alteração de waifu:', err));

      this.characterService.updateCharacterScore(suggestion.character.id).catch(() => {});
    }

    // Notifica o autor da sugestão
    if (suggestion.userId) {
      const charName = suggestion.character?.name || suggestion.characterName || 'Personagem';
      this.notificationService
        .notifySuggestionReview(suggestion.userId, charName, 'APPROVED', suggestion.type)
        .catch((err) => console.error('Erro ao notificar autor da sugestão:', err));
    }

    const updated = await this.prisma.characterSuggestion.update({
      where: { id: suggestion.id },
      data: {
        status: 'APPROVED',
        reviewedAt: new Date(),
        reviewedBy: chosenRarity && chosenRarity !== suggestion.suggestedRarity
          ? `${reviewedBy} (${chosenRarity})`
          : reviewedBy,
        ...(chosenRarity ? { suggestedRarity: chosenRarity } : {}),
        ...(undoSnapshot ? { undoSnapshot } : {}),
      },
    });

    // Invalida cache de personagens no Redis
    await this.invalidateCharacterCaches();

    return {
      success: true,
      data: {
        message: successMessage,
        suggestion: updated,
      },
    };
  }

  /**
   * Copia uma imagem de sugestão (relPath em MEDIA_DIR) para a galeria do
   * personagem e a coloca no topo de imageUrls, sem remover fotos existentes.
   * Retorna o relPath final.
   */
  private async addImageToGallery(characterId: string, sourceRelPath: string, currentImageUrls?: string[] | null): Promise<string> {
    const sourcePath = path.resolve(config.MEDIA_DIR, sourceRelPath);
    const uploadsDir = path.resolve(config.MEDIA_DIR, 'uploads', 'characters', characterId);
    await fs.mkdir(uploadsDir, { recursive: true });

    const targetFileName = `${Date.now()}_${randomUUID().slice(0, 8)}_default.png`;
    const targetFilePath = path.join(uploadsDir, targetFileName);
    try {
      await fs.copyFile(sourcePath, targetFilePath);
    } catch (err: any) {
      throw new DomainError('IMAGE_APPLY_FAILED', `Falha ao mover arquivo de imagem: ${err.message}`, 500);
    }
    const newRelPath = `uploads/characters/${characterId}/${targetFileName}`;
    await this.prisma.character.update({
      where: { id: characterId },
      data: { imageUrls: [newRelPath, ...(currentImageUrls || [])] },
    });
    return newRelPath;
  }

  /**
   * "+ Add Foto" da aba Foto Casamento: adiciona a foto enviada à galeria do
   * personagem, sem virar foto oficial de casamento. Para o usuário a sugestão
   * aparece como negada com "Aceita como foto de personagem".
   */
  async acceptMarriagePhotoAsGallery(suggestionId: string, reviewedBy = 'admin') {
    return withBusinessSpan(
      'suggestion accept-as-gallery',
      { 'waifu.suggestion.type': 'MARRIAGE_PHOTO' },
      () => this.acceptMarriagePhotoAsGalleryImpl(suggestionId, reviewedBy)
    );
  }

  private async acceptMarriagePhotoAsGalleryImpl(suggestionId: string, reviewedBy = 'admin') {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
      include: { character: true },
    });

    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }
    if (suggestion.status !== 'PENDING') {
      throw new DomainError('SUGGESTION_ALREADY_REVIEWED', `Esta sugestão já foi avaliada anteriormente (${suggestion.status}).`, 400);
    }
    if (suggestion.type !== 'MARRIAGE_PHOTO' || !suggestion.character || !suggestion.imageUrl) {
      throw new DomainError('INVALID_SUGGESTION_TYPE', 'Apenas sugestões de foto de casamento pendentes podem ser aceitas como foto de personagem.', 400);
    }

    const reviewData = {
      status: 'REJECTED' as const,
      rejectionReason: 'Aceita como foto de personagem',
      reviewedAt: new Date(),
      reviewedBy,
    };

    // Reserva atômica do status PENDING para evitar duplicação da foto em cliques concorrentes.
    let updated: any;
    const hasUpdateMany = typeof (this.prisma.characterSuggestion as any).updateMany === 'function';
    if (hasUpdateMany) {
      const claim = await this.prisma.characterSuggestion.updateMany({
        where: { id: suggestion.id, status: 'PENDING' },
        data: reviewData,
      });
      if (claim.count === 0) {
        throw new DomainError('SUGGESTION_ALREADY_REVIEWED', 'Esta sugestão já foi avaliada anteriormente.', 400);
      }
      try {
        await this.addImageToGallery(suggestion.character.id, suggestion.imageUrl, suggestion.character.imageUrls);
      } catch (err) {
        await this.prisma.characterSuggestion.update({
          where: { id: suggestion.id },
          data: { status: 'PENDING', rejectionReason: null, reviewedAt: null, reviewedBy: null },
        }).catch(() => {});
        throw err;
      }
      updated = await this.prisma.characterSuggestion.findUnique({ where: { id: suggestion.id } });
    } else {
      await this.addImageToGallery(suggestion.character.id, suggestion.imageUrl, suggestion.character.imageUrls);
      updated = await this.prisma.characterSuggestion.update({
        where: { id: suggestion.id },
        data: reviewData,
      });
    }

    if (suggestion.userId) {
      this.notificationService
        .notifySuggestionReview(suggestion.userId, suggestion.character.name, 'REJECTED', suggestion.type, 'Aceita como foto de personagem')
        .catch((err) => console.error('Erro ao notificar autor da sugestão:', err));
    }
    this.notificationService
      .notifyCharacterModification(suggestion.character.id, ['Nova foto adicionada à galeria'])
      .catch((err) => console.error('Erro ao notificar alteração de waifu:', err));
    this.characterService.updateCharacterScore(suggestion.character.id).catch(() => {});
    await this.invalidateCharacterCaches();

    return {
      success: true,
      data: {
        message: 'Foto adicionada à galeria do personagem (sem virar foto de casamento).',
        suggestion: updated,
      },
    };
  }

  /**
   * Rejeita uma sugestão com motivo opcional
   */
  async rejectSuggestion(suggestionId: string, rejectionReason?: string, reviewedBy = 'admin') {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
    });

    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }

    if (suggestion.status !== 'PENDING') {
      throw new DomainError('SUGGESTION_ALREADY_REVIEWED', `Esta sugestão já foi avaliada anteriormente (${suggestion.status}).`, 400);
    }

    const updated = await this.prisma.characterSuggestion.update({
      where: { id: suggestion.id },
      data: {
        status: 'REJECTED',
        rejectionReason: rejectionReason ? rejectionReason.trim() : null,
        reviewedAt: new Date(),
        reviewedBy,
      },
    });

    // Notifica o autor da sugestão sobre a rejeição
    if (suggestion.userId) {
      const charName = suggestion.characterName || 'Personagem';
      this.notificationService
        .notifySuggestionReview(suggestion.userId, charName, 'REJECTED', suggestion.type, rejectionReason)
        .catch((err) => console.error('Erro ao notificar rejeição de sugestão:', err));
    }

    return {
      success: true,
      data: {
        message: 'Sugestão rejeitada.',
        suggestion: updated,
      },
    };
  }

  /**
   * Captura o estado do personagem ANTES de aplicar uma aprovação (Desfazer).
   * Só RARITY/EDIT/IMAGE/MARRIAGE_PHOTO têm estado prévio; NEW_CHARACTER registra
   * o id criado após o create e DELETE_CHARACTER é restaurado pela compensação.
   */
  private async captureUndoSnapshot(suggestion: any): Promise<Record<string, unknown> | null> {
    if (!suggestion.character || !['RARITY', 'EDIT', 'IMAGE', 'MARRIAGE_PHOTO'].includes(suggestion.type)) {
      return null;
    }
    const c = suggestion.character;
    let hasMarriagePhoto = false;
    try {
      await fs.access(localMarriagePhotoPath(config.MEDIA_DIR, c.id));
      hasMarriagePhoto = true;
    } catch (_) {}
    return {
      characterId: c.id,
      name: c.name,
      series: c.series,
      gender: c.gender,
      description: c.description ?? null,
      personality: c.personality ?? null,
      tags: [...(c.tags || [])],
      rank: c.rank ?? null,
      baseRarity: c.baseRarity,
      imageUrls: [...(c.imageUrls || [])],
      hasMarriagePhoto,
    };
  }

  /**
   * Restaurar sugestão RECUSADA: volta para PENDING para nova avaliação.
   */
  async restoreSuggestion(suggestionId: string, reviewedBy = 'admin') {
    return withBusinessSpan('suggestion restore', {}, () =>
      this.restoreSuggestionImpl(suggestionId, reviewedBy)
    );
  }

  private async restoreSuggestionImpl(suggestionId: string, _reviewedBy = 'admin') {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
    });

    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }
    if (suggestion.status !== 'REJECTED') {
      throw new DomainError('SUGGESTION_NOT_REJECTED', `Esta sugestão não está recusada (${suggestion.status}).`, 400);
    }

    const updated = await this.prisma.characterSuggestion.update({
      where: { id: suggestion.id },
      data: { status: 'PENDING', rejectionReason: null, reviewedAt: null, reviewedBy: null },
    });

    return {
      success: true,
      data: { message: 'Sugestão restaurada para pendente.', suggestion: updated },
    };
  }

  /**
   * Desfazer aprovação (Foto, descrição, dados...): volta o personagem ao estado
   * capturado no snapshot pré-aprovação e devolve a sugestão para PENDING.
   * Aprovações anteriores à feature não têm snapshot: restaura só os campos
   * registrados na sugestão (raridade, nome, série, descrição; foto excluída).
   * Exclusões (DELETE_CHARACTER) usam restoreDeletedSuggestion.
   */
  async undoApprovedSuggestion(suggestionId: string, reviewedBy = 'admin') {
    return withBusinessSpan('suggestion undo', {}, () => this.undoApprovedSuggestionImpl(suggestionId, reviewedBy));
  }

  private async undoApprovedSuggestionImpl(suggestionId: string, reviewedBy = 'admin') {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
      include: { character: true },
    });

    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }
    if (suggestion.status !== 'APPROVED') {
      throw new DomainError('SUGGESTION_NOT_APPROVED', `Esta sugestão não está aprovada (${suggestion.status}).`, 400);
    }
    if (suggestion.type === 'DELETE_CHARACTER') {
      throw new DomainError('USE_RESTORE', 'Personagens excluídos usam o botão Restaurar (com ou sem bonificação).', 400);
    }

    const snapshot: any = (suggestion as any).undoSnapshot || null;
    let message = 'Aprovação desfeita: personagem voltou ao estado anterior.';

    if (suggestion.type === 'NEW_CHARACTER' && suggestion.characterId) {
      await this.prisma.character.update({
        where: { id: suggestion.characterId },
        data: { isActive: false },
      });
      if (suggestion.userId && typeof (this.prisma as any).wishlistEntry?.deleteMany === 'function') {
        await this.prisma.wishlistEntry.deleteMany({
          where: { userId: suggestion.userId, characterId: suggestion.characterId },
        });
      }
      message = 'Aprovação desfeita: personagem criado desativado.';
    } else if (snapshot?.createdCharacterId) {
      await this.prisma.character.update({
        where: { id: snapshot.createdCharacterId },
        data: { isActive: false },
      });
      message = 'Aprovação desfeita: personagem criado desativado.';
    } else if (suggestion.character) {
      const characterId = suggestion.character.id;
      const dataToRestore: any = {};

      if (snapshot && typeof snapshot === 'object' && 'name' in snapshot) {
        if (snapshot.name != null) dataToRestore.name = snapshot.name;
        if (snapshot.series != null) dataToRestore.series = snapshot.series;
        if (snapshot.gender != null) dataToRestore.gender = snapshot.gender;
        if ('description' in snapshot) dataToRestore.description = snapshot.description;
        if ('personality' in snapshot) dataToRestore.personality = snapshot.personality;
        if (Array.isArray(snapshot.tags)) dataToRestore.tags = snapshot.tags;
        if ('rank' in snapshot) dataToRestore.rank = snapshot.rank;
        if (snapshot.baseRarity) dataToRestore.baseRarity = snapshot.baseRarity;
        if (Array.isArray(snapshot.imageUrls)) {
          dataToRestore.imageUrls = snapshot.imageUrls;
          // Remove arquivos copiados pela aprovação que não existiam antes (best effort).
          const currentUrls: string[] = suggestion.character.imageUrls || [];
          for (const url of currentUrls) {
            if (!snapshot.imageUrls.includes(url) && url.startsWith(`uploads/characters/${characterId}/`)) {
              try {
                await fs.rm(path.resolve(config.MEDIA_DIR, url), { force: true });
              } catch (_) {}
            }
          }
        }
        if (snapshot.hasMarriagePhoto === false) {
          try {
            await fs.rm(localMarriagePhotoPath(config.MEDIA_DIR, characterId), { force: true });
          } catch (_) {}
        }
      } else {
        // Fallback sem snapshot: só o que a sugestão registrou como valor anterior.
        if (suggestion.type === 'RARITY' && suggestion.currentRarity) {
          dataToRestore.baseRarity = suggestion.currentRarity;
        }
        if (suggestion.type === 'EDIT') {
          if (suggestion.characterName) dataToRestore.name = suggestion.characterName;
          if (suggestion.series) dataToRestore.series = suggestion.series;
          if (suggestion.description != null) dataToRestore.description = suggestion.description;
          if (suggestion.currentRarity) dataToRestore.baseRarity = suggestion.currentRarity;
        }
        if (suggestion.type === 'IMAGE' && suggestion.description) {
          try {
            const actionData = JSON.parse(suggestion.description);
            if (actionData?.action === 'DELETE' && actionData.targetPhoto) {
              const currentUrls: string[] = suggestion.character.imageUrls || [];
              if (!currentUrls.includes(actionData.targetPhoto)) {
                dataToRestore.imageUrls = [...currentUrls, actionData.targetPhoto];
              }
            }
          } catch (_) {}
        }
        if (suggestion.type === 'MARRIAGE_PHOTO') {
          try {
            await fs.rm(localMarriagePhotoPath(config.MEDIA_DIR, characterId), { force: true });
          } catch (_) {}
        }
      }

      if (Object.keys(dataToRestore).length > 0) {
        await this.prisma.character.update({ where: { id: characterId }, data: dataToRestore });
      }
      this.characterService.updateCharacterScore(characterId).catch(() => {});
    }

    const updated = await this.prisma.characterSuggestion.update({
      where: { id: suggestion.id },
      data: { status: 'PENDING', reviewedAt: null, reviewedBy: null },
    });

    await this.invalidateCharacterCaches();

    return {
      success: true,
      data: { message, suggestion: updated },
    };
  }

  /**
   * Restaurar personagem excluído por denúncia aprovada (DELETE_CHARACTER).
   * - Apenas Restaurar: reativa e recria o casamento do dono compensado (se houver),
   *   mantendo a bonificação. Listings cancelados e cotas reembolsadas na exclusão
   *   não são restaurados (os dados foram apagados na aprovação).
   * - Restaurar e tirar bonificação: idem, debitando a compensação do dono,
   *   limitada ao saldo atual (nunca negativo; registra só o debitado).
   */
  async restoreDeletedSuggestion(
    suggestionId: string,
    options: { deductCompensation?: boolean } = {},
    reviewedBy = 'admin'
  ) {
    return withBusinessSpan('suggestion restore_deleted', {}, () =>
      this.restoreDeletedSuggestionImpl(suggestionId, options, reviewedBy)
    );
  }

  private async restoreDeletedSuggestionImpl(
    suggestionId: string,
    options: { deductCompensation?: boolean },
    reviewedBy = 'admin'
  ) {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
      include: { character: true },
    });

    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }
    if (suggestion.type !== 'DELETE_CHARACTER' || !suggestion.characterId) {
      throw new DomainError('NOT_DELETE_SUGGESTION', 'Restaurar de exclusão só vale para denúncias de exclusão.', 400);
    }
    if (suggestion.status !== 'APPROVED') {
      throw new DomainError('SUGGESTION_NOT_APPROVED', `Esta sugestão não está aprovada (${suggestion.status}).`, 400);
    }

    const characterId = suggestion.characterId;
    const character = suggestion.character;
    if (!character) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado.', 404);
    }
    if (character.isActive) {
      throw new DomainError('CHARACTER_ALREADY_ACTIVE', 'Personagem já está ativo.', 400);
    }
    if (typeof this.prisma.haremEntry?.findUnique === 'function') {
      const existing = await this.prisma.haremEntry.findUnique({ where: { characterId } });
      if (existing) {
        throw new DomainError('ALREADY_RESTORED', 'Personagem já voltou a ter dono.', 400);
      }
    }

    // Compensação mais recente da aprovação (dono, chaves, valor, soulmate).
    const compensationTx = await this.prisma.kakeraTransaction.findFirst({
      where: {
        metadata: {
          path: ['source'],
          equals: 'report_removal_compensation',
        },
        AND: [{ metadata: { path: ['characterId'], equals: characterId } }],
      },
      orderBy: { createdAt: 'desc' },
    });
    const meta: any = compensationTx?.metadata || null;
    const compensationUserId: string | null = meta?.characterId ? (compensationTx as any).userId : null;
    const compensationAmount: number = Number(meta?.compensation) || 0;
    const keysAccumulated: number = Math.max(1, Number(meta?.keysAccumulated) || 1);
    const wasSoulmate: boolean = Boolean(meta?.isSoulmate);

    let debited = 0;
    const result = await this.prisma.$transaction(async (tx) => {
      // Só incrementa claimCount se houver casamento sendo restaurado (personagem solteiro só reativa).
      const reactivateData = compensationUserId
        ? { isActive: true, claimCount: { increment: 1 } }
        : { isActive: true };
      if (typeof (tx.character as any).updateMany === 'function') {
        const reactivated = await tx.character.updateMany({
          where: { id: characterId, isActive: false },
          data: reactivateData,
        });
        if (reactivated.count === 0) {
          throw new DomainError('CHARACTER_ALREADY_ACTIVE', 'Personagem já está ativo.', 400);
        }
      } else {
        await tx.character.update({
          where: { id: characterId },
          data: reactivateData,
        });
      }

      let restoredMarriage: { userId: string; keys: number; compensation: number } | null = null;
      if (compensationUserId) {
        await tx.haremEntry.create({
          data: {
            userId: compensationUserId,
            characterId,
            claimedInGroup: 'ADMIN_RESTORE_REPORT',
            keys: keysAccumulated,
          },
        });
        if (wasSoulmate && typeof (tx as any).soulmate?.create === 'function') {
          try {
            await tx.soulmate.create({ data: { userId: compensationUserId, characterId } });
          } catch (_) {
            // Já existia (re-restauração manual) — mantém.
          }
        }
        restoredMarriage = { userId: compensationUserId, keys: keysAccumulated, compensation: compensationAmount };

        if (options.deductCompensation && compensationAmount > 0) {
          const alreadyReversed = await tx.kakeraTransaction.findFirst({
            where: {
              metadata: {
                path: ['source'],
                equals: 'report_removal_compensation_reversal',
              },
              AND: [{ metadata: { path: ['suggestionId'], equals: suggestion.id } }],
            },
          });
          if (!alreadyReversed) {
            const user = await tx.user.findUnique({ where: { id: compensationUserId }, select: { kakera: true } });
            debited = Math.min(compensationAmount, Math.max(0, user?.kakera || 0));
            if (debited > 0) {
              if (typeof (tx.user as any).updateMany === 'function') {
                // Guarda atômica CHECK (kakera >= 0) conforme AGENTS.md §3.3
                let deducted = await tx.user.updateMany({
                  where: { id: compensationUserId, kakera: { gte: debited } },
                  data: { kakera: { decrement: debited } },
                });
                if (deducted.count === 0) {
                  const fresh = await tx.user.findUnique({ where: { id: compensationUserId }, select: { kakera: true } });
                  debited = Math.min(compensationAmount, Math.max(0, fresh?.kakera || 0));
                  if (debited > 0) {
                    deducted = await tx.user.updateMany({
                      where: { id: compensationUserId, kakera: { gte: debited } },
                      data: { kakera: { decrement: debited } },
                    });
                    if (deducted.count === 0) debited = 0;
                  }
                }
              } else {
                await tx.user.update({
                  where: { id: compensationUserId },
                  data: { kakera: { decrement: debited } },
                });
              }
            }
            await tx.kakeraTransaction.create({
              data: {
                userId: compensationUserId,
                amount: -debited,
                reason: 'ADMIN_GRANT',
                metadata: {
                  source: 'report_removal_compensation_reversal',
                  characterId,
                  suggestionId: suggestion.id,
                  compensationTxId: compensationTx?.id || null,
                  compensation: compensationAmount,
                  debited,
                  capped: debited < compensationAmount,
                },
              },
            });
          }
        }
      }
      return { restoredMarriage };
    });

    await this.invalidateCharacterCaches();
    this.characterService.updateCharacterScore(characterId).catch(() => {});

    let message = `Personagem ${character.name} restaurado ao catálogo.`;
    if (result.restoredMarriage) {
      message += ` Casamento com o dono anterior restaurado (${result.restoredMarriage.keys} chave(s)).`;
    }
    if (options.deductCompensation && compensationAmount > 0) {
      message += debited > 0
        ? ` Bonificação estornada: ${debited} Zinthos debitados do dono${debited < compensationAmount ? ' (saldo insuficiente — limitado a 0)' : ''}.`
        : ' Bonificação mantida (dono sem saldo para estorno).';
    }

    return {
      success: true,
      data: {
        message,
        restoredMarriage: result.restoredMarriage,
        debited,
        compensation: compensationAmount,
      },
    };
  }

  /**
   * Aplica aprovações em lote para uma lista de IDs pendentes
   */
  private async approveSuggestionIds(ids: string[], reviewedBy = 'admin') {
    return withBusinessSpan('suggestion approve.batch', { 'waifu.suggestion.batch_size': ids.length }, () =>
      this.approveSuggestionIdsImpl(ids, reviewedBy)
    );
  }

  private async approveSuggestionIdsImpl(ids: string[], reviewedBy = 'admin') {
    const results: any[] = [];
    for (const id of ids) {
      try {
        const res = await this.approveSuggestion(id, reviewedBy);
        results.push({ id, success: true, message: res.data?.message });
      } catch (err: any) {
        results.push({ id, success: false, error: err.message });
      }
    }

    await this.invalidateCharacterCaches();

    return {
      success: true,
      data: {
        total: ids.length,
        approvedCount: results.filter((r) => r.success).length,
        results,
      },
    };
  }

  /**
   * Aceita e aplica todas as sugestões pendentes de uma vez
   */
  async approveAllSuggestions(reviewedBy = 'admin') {
    const pendings = await this.prisma.characterSuggestion.findMany({
      where: { status: 'PENDING' },
      select: { id: true },
    });

    return this.approveSuggestionIds(
      pendings.map((p) => p.id),
      reviewedBy
    );
  }

  /**
   * Aceita e aplica um subconjunto específico de sugestões pendentes (ex: itens filtrados na página)
   */
  async approveSuggestionsBatch(ids: string[], reviewedBy = 'admin') {
    const uniqueIds = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id.trim().length > 0)));
    if (uniqueIds.length === 0) {
      return {
        success: true,
        data: { total: 0, approvedCount: 0, results: [] },
      };
    }

    const pendings = await this.prisma.characterSuggestion.findMany({
      where: {
        id: { in: uniqueIds },
        status: 'PENDING',
      },
      select: { id: true },
    });

    return this.approveSuggestionIds(
      pendings.map((p) => p.id),
      reviewedBy
    );
  }

  /**
   * Apaga a notificação enviada ao Telegram de uma sugestão
   */
  async deleteTelegramNotification(suggestionId: string): Promise<boolean> {
    return this.telegramService.deleteSuggestionMessage(suggestionId, this.redis);
  }

  /**
   * Deleta uma sugestão e remove sua mensagem do Telegram
   */
  async deleteSuggestion(suggestionId: string) {
    this.clearPendingAiEvaluation(suggestionId);
    await this.deleteTelegramNotification(suggestionId).catch(() => {});
    return this.prisma.characterSuggestion.delete({
      where: { id: suggestionId },
    });
  }

  /**
   * Cancela (remove) uma sugestão pendente enviada pelo próprio usuário,
   * apagando também a mensagem da sugestão no Telegram.
   */
  async cancelUserSuggestion(userId: string, suggestionId: string) {
    return withBusinessSpan(
      'suggestion cancel',
      { 'waifu.user.id': userIdAttr(userId) },
      async () => {
        const suggestion = await this.prisma.characterSuggestion.findFirst({
          where: { id: suggestionId, userId },
        });

        if (!suggestion) {
          throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
        }

        if (suggestion.status !== 'PENDING') {
          throw new DomainError(
            'SUGGESTION_ALREADY_REVIEWED',
            `Esta sugestão já foi avaliada anteriormente (${suggestion.status}) e não pode ser cancelada.`,
            400
          );
        }

        const deleted = await this.prisma.characterSuggestion.deleteMany({
          where: { id: suggestionId, userId, status: 'PENDING' },
        });

        if (deleted.count === 0) {
          throw new DomainError(
            'SUGGESTION_ALREADY_REVIEWED',
            'Esta sugestão já foi avaliada ou removida anteriormente e não pode ser cancelada.',
            400
          );
        }

        this.clearPendingAiEvaluation(suggestionId);
        await this.deleteTelegramNotification(suggestionId).catch(() => {});

        return {
          success: true,
          data: { message: 'Sugestão cancelada com sucesso.' },
        };
      }
    );
  }

  /**
   * Apaga a notificação enviada ao Telegram de uma denúncia de múltiplos rolls
   */
  async deleteMultiReportTelegramNotification(reportId: string): Promise<boolean> {
    return this.telegramService.deleteMultiReportMessage(reportId, this.redis);
  }

  /**
   * Submete denúncia de múltiplos personagens (rolls múltiplos) e notifica o Telegram
   */
  async submitMultiRollReport(data: {
    slots: Array<{
      slot: number;
      characterId?: string | null;
      characterName?: string | null;
      series?: string | null;
      rarity?: string | null;
      imageUrl?: string | null;
    }>;
    gridImageBase64?: string | null;
    reason?: string | null;
    userId?: string | null;
    userName?: string | null;
    source?: string | null;
  }) {
    const slotsKey = (data.slots || []).map((s) => `${s.slot}:${s.characterId || ''}`).join(',');
    const fingerprint = createHash('sha256')
      .update(`multireport:${data.userId || 'anon'}:${slotsKey}:${(data.reason || '').trim()}`)
      .digest('hex');

    return this.executeWithDebounce(fingerprint, async () => {
      const reportId = randomUUID().replace(/-/g, '').slice(0, 12);

      await this.telegramService.notifyMultiRollReport({
        id: reportId,
        slots: (data.slots || []).map((s) => ({
          slot: s.slot,
          characterId: s.characterId || null,
          characterName: s.characterName || null,
          series: s.series || null,
          rarity: s.rarity || 'COMMON',
          imageUrl: s.imageUrl || null,
          removed: false,
        })),
        gridImageBase64: data.gridImageBase64,
        reason: data.reason,
        userId: data.userId,
        userName: data.userName,
        source: data.source,
      });

      return { id: reportId, slotsCount: (data.slots || []).length };
    });
  }

  /**
   * Desativa um personagem do catálogo a partir de uma moderação via Telegram
   */
  async deactivateCharacter(characterId: string, reason = 'Denúncia', moderatorName = 'moderator') {
    const cleanId = String(characterId).trim();
    let character = await this.prisma.character.findUnique({
      where: { id: cleanId },
    });

    if (!character && cleanId.toLowerCase() !== cleanId) {
      character = await this.prisma.character.findUnique({
        where: { id: cleanId.toLowerCase() },
      });
    }

    if (!character) {
      const matches = await this.prisma.character.findMany({
        where: {
          name: { equals: cleanId, mode: 'insensitive' },
        },
        take: 5,
      });

      if (matches.length > 1) {
        const candidates = matches
          .map((c) => `${c.name} (${c.series}) [${c.id}]`)
          .join(', ');
        throw new DomainError(
          'AMBIGUOUS_CHARACTER_NAME',
          `Há mais de um personagem chamado "${cleanId}". Informe o ID exato para desativar: ${candidates}.`,
          409,
        );
      }

      character = matches[0] ?? null;
    }
    if (!character) return null;

    const investmentRefunds = await this.divorceService.refundReportRemovalInvestments(character.id);
    if (investmentRefunds.length > 0) {
      const currency = `${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}`;
      this.notifyReportInvestmentRefunds(investmentRefunds, currency);
    }

    await this.prisma.character.update({
      where: { id: character.id },
      data: { isActive: false },
    });

    await this.cancelActiveListingsForCharacter(character.id);

    await this.prisma.characterSuggestion.create({
      data: {
        characterId: character.id,
        type: 'DELETE_CHARACTER',
        status: 'APPROVED',
        reason,
        reviewedBy: moderatorName,
        reviewedAt: new Date(),
      },
    }).catch(() => {});

    await this.invalidateCharacterCaches();
    return character;
  }

  /**
   * Cancela anúncios ativos e recusa propostas pendentes quando o personagem é desativado
   */
  private async cancelActiveListingsForCharacter(characterId: string): Promise<void> {
    if (typeof (this.prisma as any).marketListing?.findMany !== 'function') {
      return;
    }

    const activeListings = await this.prisma.marketListing.findMany({
      where: { characterId, status: ListingStatus.ACTIVE },
      select: { id: true },
    });

    if (activeListings.length === 0) return;

    const listingIds = activeListings.map((l) => l.id);
    await rejectPendingOffersForListings(this.prisma, listingIds);
    await this.prisma.marketListing.updateMany({
      where: { id: { in: listingIds } },
      data: { status: ListingStatus.CANCELLED },
    });
  }

  /**
   * Invalida as chaves de cache de personagens no Redis
   */
  private async invalidateCharacterCaches() {
    try {
      const keys = await this.redis.keys('cache:characters:*');
      if (keys.length > 0) {
        await this.redis.del(...keys);
      }
    } catch (_) {}
  }

  /**
   * Executa uma ação com debounce em nível de Redis baseado em um fingerprint dos dados.
   * Se uma solicitação idêntica for enviada concorrentemente ou dentro da janela de TTL,
   * retorna o resultado já existente sem duplicar registros no banco ou notificações no Telegram.
   */
  private async executeWithDebounce<T>(
    fingerprint: string,
    action: () => Promise<T>,
    ttlSeconds = 15
  ): Promise<T> {
    const cacheKey = `suggestion:debounce:${fingerprint}`;
    const lockKey = `suggestion:lock:${fingerprint}`;

    // 1. Se já temos o resultado recente em cache, retorna diretamente
    if (this.redis) {
      try {
        const cached = await this.redis.get(cacheKey);
        if (cached) {
          return JSON.parse(cached) as T;
        }
      } catch (_) {}
    }

    // 2. Tenta adquirir o lock atômico para esta solicitação
    let acquired = false;
    if (this.redis) {
      try {
        const res = await this.redis.set(lockKey, '1', 'EX', 10, 'NX');
        acquired = res === 'OK';
      } catch (_) {
        acquired = true; // Se o Redis falhar, prossegue normalmente
      }
    } else {
      acquired = true;
    }

    if (!acquired && this.redis) {
      // 3. Outra requisição idêntica está em processamento concorrente no mesmo instante.
      // Aguarda até 3 segundos pela conclusão da primeira e retorno do cache.
      for (let i = 0; i < 30; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        try {
          const cached = await this.redis.get(cacheKey);
          if (cached) {
            return JSON.parse(cached) as T;
          }
        } catch (_) {}
      }
    }

    try {
      const result = await action();
      if (this.redis) {
        try {
          await this.redis.set(cacheKey, JSON.stringify(result), 'EX', ttlSeconds);
        } catch (_) {}
      }
      return result;
    } finally {
      if (acquired && this.redis) {
        try {
          await this.redis.del(lockKey);
        } catch (_) {}
      }
    }
  }

  /**
   * Obtém o parecer da IA salvo para uma sugestão ou avalia sob demanda
   */
  async getOrEvaluateAiAdvisor(suggestionId: string, refresh = false) {
    return withBusinessSpan('ai_advisor lookup', { 'waifu.ai.refresh': refresh }, () =>
      this.getOrEvaluateAiAdvisorImpl(suggestionId, refresh)
    );
  }

  private async getOrEvaluateAiAdvisorImpl(suggestionId: string, refresh = false) {
    if (!refresh && this.redis) {
      try {
        const cached = await this.redis.get(`suggestion:ai:${suggestionId}`);
        if (cached) {
          setAttrs({ 'waifu.ai.cache': 'hit' });
          const parsed = JSON.parse(cached);
          if (parsed?.structured?.agreesWithUser) {
            const current = await this.prisma.characterSuggestion.findUnique({
              where: { id: suggestionId },
              select: { status: true },
            });
            if (current?.status === 'PENDING') {
              try {
                const approved = await this.maybeAutoApproveSuggestion(suggestionId, parsed);
                if (approved) parsed.autoApproved = true;
              } catch (_) {}
            }
          }
          return parsed;
        }
      } catch (_) {}
    }
    setAttrs({ 'waifu.ai.cache': 'miss' });

    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
      include: {
        character: true,
        user: true,
      },
    });

    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }

    const marriageInfo = suggestion.characterId && suggestion.userId
      ? await this.getCharacterMarriage(suggestion.characterId, suggestion.userId)
      : { marriedUser: null, isMarriedToSuggester: false, isSoulmate: false, isSoulmateOfSuggester: false };

    let actionData: { action?: string; targetPhoto?: string } | null = null;
    if (suggestion.type === 'IMAGE' && suggestion.description) {
      try {
        actionData = JSON.parse(suggestion.description);
      } catch (_) {}
    }

    const notifyData = {
      id: suggestion.id,
      type: suggestion.type,
      characterId: suggestion.characterId,
      characterName: suggestion.character?.name || suggestion.characterName,
      series: suggestion.character?.series || suggestion.series,
      currentRarity: suggestion.currentRarity || suggestion.character?.baseRarity,
      suggestedRarity: suggestion.suggestedRarity,
      suggestedName: suggestion.suggestedName,
      suggestedSeries: suggestion.suggestedSeries,
      suggestedGender: suggestion.suggestedGender,
      suggestedDescription: suggestion.suggestedDescription,
      suggestedPersonality: suggestion.suggestedPersonality,
      suggestedTags: suggestion.suggestedTags,
      suggestedRank: suggestion.suggestedRank,
      photoAction: (actionData?.action as any) || (suggestion.type === 'IMAGE' ? 'ADD' : null),
      targetPhoto: actionData?.targetPhoto || null,
      reason: suggestion.reason,
      imageUrl: suggestion.imageUrl,
      userName: suggestion.user?.name || 'Usuário',
      userId: suggestion.userId,
      character: suggestion.character ? {
        id: suggestion.character.id,
        name: suggestion.character.name,
        series: suggestion.character.series,
        baseRarity: suggestion.character.baseRarity,
        gender: suggestion.character.gender,
        description: suggestion.character.description,
        tags: suggestion.character.tags,
        imageUrl: this.characterService.getRandomImageUrl(suggestion.character.id, suggestion.character.imageUrls),
        rank: suggestion.character.rank,
        waifuRank: suggestion.character.waifuRank,
      } : null,
      marriedUser: marriageInfo.marriedUser,
      isMarriedToSuggester: marriageInfo.isMarriedToSuggester,
      isSoulmate: marriageInfo.isSoulmate,
      isSoulmateOfSuggester: marriageInfo.isSoulmateOfSuggester,
    };

    const result = await this.rarityAdvisorService.evaluateRaritySuggestionDetailed(notifyData, this.redis);
    if (!result.evaluation) {
      throw new DomainError(
        result.error?.code || 'AI_ADVISOR_UNAVAILABLE',
        result.error?.message || 'Não foi possível obter o parecer da IA no momento.',
        result.error?.statusCode || 502
      );
    }

    let autoApproved = false;
    // Se a sugestão ainda está pendente e a IA concorda com a raridade proposta pelo usuário, auto-aprova
    if (suggestion.status === 'PENDING' && result.evaluation.structured?.agreesWithUser) {
      try {
        const approved = await this.maybeAutoApproveSuggestion(suggestion.id, result.evaluation);
        if (approved) {
          autoApproved = true;
        }
      } catch (err: any) {
        console.warn(`[SuggestionService] Falha ao tentar auto-aprovar sugestão ${suggestion.id}:`, err?.message || err);
      }
    }

    return {
      ...result.evaluation,
      autoApproved,
    };
  }

  /**
   * Auto-aprova uma sugestão se a IA concordar com o usuário e as regras de negócio permitirem.
   */
  async maybeAutoApproveSuggestion(suggestionId: string, evaluation: any): Promise<boolean> {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
      include: { character: true },
    });

    if (!suggestion || suggestion.status !== 'PENDING') {
      return false;
    }

    // Auto-aprovação é restrita a alterações de raridade
    if (suggestion.type !== 'RARITY' && !(suggestion.type === 'EDIT' && suggestion.suggestedRarity)) {
      return false;
    }

    const targetRarity = evaluation?.structured?.recommendedRarity || suggestion.suggestedRarity;
    if (!targetRarity || !evaluation?.structured?.agreesWithUser) {
      return false;
    }

    // Soulmate: raridade travada para sugestões (o campo fica desabilitado no modal e o submit é rejeitado).
    if (suggestion.characterId && (await this.isCharacterSoulmate(suggestion.characterId))) {
      console.warn(
        `[SuggestionService] Auto-aprovação ignorada para ${suggestion.character?.name || suggestion.characterId}: personagem soulmate.`
      );
      return false;
    }

    // Downgrade: não autoaprovar — exceto quando o rank Mudae cadastrado pertence de fato à faixa-alvo.
    // Sem rank cadastrado, downgrade sempre vai para revisão manual (evita Lendário -> Comum -> cotas -> voltar).
    const currentRarity = suggestion.character?.baseRarity;
    if (currentRarity && RARITY_ORDER[targetRarity as Rarity] < RARITY_ORDER[currentRarity as Rarity]) {
      const rankRarity = suggestion.character?.rank != null ? getRarityForMudaeRank(suggestion.character.rank) : null;
      if (rankRarity !== targetRarity) {
        console.warn(
          `[SuggestionService] Auto-aprovação de downgrade ${currentRarity} -> ${targetRarity} ignorada para ${suggestion.character?.name || suggestion.characterId}: rank Mudae não confirma a raridade-alvo.`
        );
        return false;
      }
    }

    // Trava de segurança: se o personagem já foi casado, não pode virar Lendário
    if (targetRarity === 'LEGENDARY' && suggestion.character?.baseRarity !== 'LEGENDARY') {
      const wasMarried = await this.wasCharacterEverMarried(suggestion.character?.id || '');
      if (wasMarried) {
        console.warn(
          `[SuggestionService] Auto-aprovação para LEGENDARY ignorada para ${suggestion.character?.name}: personagem já foi casado.`
        );
        return false;
      }
    }

    await this.approveSuggestion(suggestion.id, 'ia-auto-approval', targetRarity);
    console.log(
      `[SuggestionService] Sugestão ${suggestion.id} (${suggestion.character?.name || suggestion.characterId}) auto-aprovada com sucesso pela IA (${targetRarity}).`
    );
    return true;
  }

  /**
   * Dispara em background a consulta do parecer da IA e tenta auto-aprovação se houver consenso.
   * A avaliação só roda após `SUGGESTION_AI_EVALUATION_DELAY_MS` (10 min por
   * padrão) do envio, para o usuário poder cancelar a sugestão antes da
   * auto-aprovação. Delay 0 = imediato. Timer em processo: restart da API
   * perde timers armados (a sugestão fica pendente, sem perda de dado).
   */
  triggerBackgroundAiEvaluation(suggestionId: string): void {
    const delay = Number(config.SUGGESTION_AI_EVALUATION_DELAY_MS);
    this.scheduleAiEvaluation(suggestionId, Number.isFinite(delay) && delay > 0 ? delay : 0);
  }

  private clearPendingAiEvaluation(suggestionId: string): void {
    const timer = this.pendingAiEvaluationTimers.get(suggestionId);
    if (timer) {
      clearTimeout(timer);
      this.pendingAiEvaluationTimers.delete(suggestionId);
    }
  }

  private scheduleAiEvaluation(suggestionId: string, delayMs: number): void {
    this.clearPendingAiEvaluation(suggestionId);

    const run = async (): Promise<void> => {
      this.pendingAiEvaluationTimers.delete(suggestionId);
      try {
        if (typeof this.prisma?.characterSuggestion?.findUnique !== 'function') return;
        const suggestion = await this.prisma.characterSuggestion.findUnique({
          where: { id: suggestionId },
          select: { id: true, type: true, suggestedRarity: true, status: true, createdAt: true },
        });
        if (!suggestion || suggestion.status !== 'PENDING') return;

        // Avalia em background apenas sugestões que envolvem raridade
        if (suggestion.type !== 'RARITY' && !(suggestion.type === 'EDIT' && suggestion.suggestedRarity)) {
          return;
        }

        // Nunca avaliar antes do delay medido desde o envio: se o timer
        // disparou cedo (ex.: config alterada entre armar e disparar),
        // rearme apenas o restante.
        if (suggestion.createdAt) {
          const ageMs = Date.now() - new Date(suggestion.createdAt).getTime();
          if (Number.isFinite(ageMs) && ageMs < delayMs) {
            this.scheduleAiEvaluation(suggestionId, delayMs - ageMs);
            return;
          }
        }

        await this.getOrEvaluateAiAdvisor(suggestionId, false);
      } catch (err: any) {
        console.warn(`[SuggestionService] Erro no parecer de IA em background para ${suggestionId}:`, err?.message || err);
      }
    };

    if (delayMs <= 0) {
      setImmediate(() => void run());
      return;
    }

    const timer = setTimeout(() => void run(), delayMs);
    timer.unref?.();
    this.pendingAiEvaluationTimers.set(suggestionId, timer);
  }

  /**
   * Busca possíveis personagens duplicados para uma sugestão (ex: denúncia de duplicata).
   * Combina busca por similaridade de nome/série (pg_trgm + normalização fonética) e filtro opcional por LLM.
   */
  async findPossibleDuplicates(suggestionId: string) {
    const suggestion = await this.prisma.characterSuggestion.findUnique({
      where: { id: suggestionId },
      include: { character: true },
    });
    if (!suggestion) {
      throw new DomainError('SUGGESTION_NOT_FOUND', 'Sugestão não encontrada.', 404);
    }

    const targetId = suggestion.characterId;
    const targetName = suggestion.character?.name || suggestion.characterName || '';
    const targetSeries = suggestion.character?.series || suggestion.series || '';
    if (!targetName) return [];

    const normalize = (s: string) =>
      s
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/ou/g, 'o')
        .replace(/uu/g, 'u')
        .replace(/k/g, 'c')
        .replace(/ph/g, 'f')
        .replace(/y/g, 'i')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const normTargetName = normalize(targetName);
    const cacheKey = `dup_candidates_v2:${targetId || suggestionId}`;
    if (this.redis) {
      try {
        const cached = await this.redis.get(cacheKey);
        if (cached) return JSON.parse(cached);
      } catch (_) {}
    }

    type RawCandidate = {
      id: string;
      name: string;
      series: string;
      baseRarity: string;
      imageUrls: string[];
      nameSim: number;
      seriesSim: number;
    };

    const rawCandidates = await this.prisma.$queryRaw<RawCandidate[]>`
      SELECT
        c.id,
        c.name,
        c.series,
        c."baseRarity",
        c."imageUrls",
        similarity(c.name, ${targetName}) AS "nameSim",
        similarity(c.series, ${targetSeries}) AS "seriesSim"
      FROM characters c
      WHERE c."isActive" = true
        AND (${targetId}::text IS NULL OR c.id <> ${targetId})
        AND (
          similarity(c.name, ${targetName}) > 0.35
          OR (${targetSeries} <> '' AND similarity(c.series, ${targetSeries}) > 0.55)
        )
      ORDER BY
        (similarity(c.name, ${targetName}) * 2 + similarity(c.series, ${targetSeries})) DESC
      LIMIT 25
    `;

    const candidateIds = rawCandidates.map((c) => c.id);
    const haremEntries = candidateIds.length > 0
      ? await this.prisma.haremEntry.findMany({
          where: { characterId: { in: candidateIds } },
          select: {
            characterId: true,
            user: { select: { id: true, name: true } },
          },
        })
      : [];

    const marriageByCharId = new Map<string, { userId: string; userName: string }>();
    for (const h of haremEntries) {
      marriageByCharId.set(h.characterId, { userId: h.user.id, userName: h.user.name });
    }

    const enriched = rawCandidates.map((c) => {
      const normName = normalize(c.name);
      const phoneticExact = normName === normTargetName;
      const marriage = marriageByCharId.get(c.id) || null;
      return {
        id: c.id,
        name: c.name,
        series: c.series,
        baseRarity: c.baseRarity,
        imageUrl: c.imageUrls?.[0]
          ? this.characterService.formatImageUrl(c.id, c.imageUrls[0])
          : '/media/characters/default.jpg',
        isMarried: Boolean(marriage),
        marriedToName: marriage?.userName || null,
        nameSim: Number(c.nameSim || 0),
        seriesSim: Number(c.seriesSim || 0),
        phoneticExact,
      };
    });

    // Ordena priorizando match fonético exato, depois similaridade de nome e série
    enriched.sort((a, b) => {
      if (a.phoneticExact !== b.phoneticExact) return a.phoneticExact ? -1 : 1;
      const scoreA = a.nameSim * 2 + a.seriesSim;
      const scoreB = b.nameSim * 2 + b.seriesSim;
      return scoreB - scoreA;
    });

    let result = enriched.slice(0, 10);

    // Se houver LLM configurado e candidatos da mesma série com nomes diferentes, pede ajuda para ranquear
    if (config.LLM_URL && enriched.length > 0) {
      try {
        const listText = enriched
          .slice(0, 20)
          .map((c, idx) => `${idx + 1}. id="${c.id}" | nome="${c.name}" | serie="${c.series}" | raridade=${c.baseRarity}`)
          .join('\n');

        const prompt = `Você é um moderador de catálogo de personagens de anime/jogos.
Personagem denunciado: nome="${targetName}", série="${targetSeries}".
Lista de candidatos no banco:
${listText}

Retorne APENAS um JSON array com os IDs dos candidatos que provavelmente são o MESMO personagem (considere variações de romanização como Tojo/Toujo/Toujou, Rico/Riko, nomes em inglês/japonês, ou apelidos/títulos na mesma série). Se nenhum parecer duplicado, retorne [].`;

        const llmRes = await fetch(config.LLM_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(config.LLM_KEY ? { Authorization: `Bearer ${config.LLM_KEY}` } : {}),
          },
          body: JSON.stringify({
            model: config.LLM_MODEL,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.1,
            max_tokens: 300,
          }),
          signal: AbortSignal.timeout(8000),
        });

        if (llmRes.ok) {
          const data: any = await llmRes.json();
          const content = data?.choices?.[0]?.message?.content || '';
          const match = content.match(/\[[\s\S]*?\]/);
          if (match) {
            const ids: string[] = JSON.parse(match[0]);
            if (Array.isArray(ids) && ids.length > 0) {
              const idSet = new Set(ids);
              const llmPicked = enriched.filter((c) => idSet.has(c.id));
              const others = enriched.filter((c) => !idSet.has(c.id));
              result = [...llmPicked, ...others].slice(0, 10);
            }
          }
        }
      } catch (_) {
        // Fallback silencioso para o ranking algorítmico
      }
    }

    if (this.redis) {
      try {
        await this.redis.set(cacheKey, JSON.stringify(result), 'EX', 3600);
      } catch (_) {}
    }

    return result;
  }

  /**
   * Remove um personagem duplicado diretamente (como se uma denúncia tivesse sido aceita para ele),
   * aplicando compensação ao dono casado e mantendo a sugestão original intacta.
   */
  async removeDuplicateCharacter(characterId: string, suggestionId?: string) {
    const character = await this.prisma.character.findUnique({
      where: { id: characterId },
      select: { id: true, name: true, isActive: true },
    });
    if (!character || !character.isActive) {
      throw new DomainError('CHARACTER_NOT_FOUND', 'Personagem não encontrado ou já removido.', 404);
    }

    let reporterUserId: string | null = null;
    if (suggestionId) {
      const suggestion = await this.prisma.characterSuggestion.findUnique({
        where: { id: suggestionId },
        select: { userId: true },
      });
      reporterUserId = suggestion?.userId || null;
    }

    const compensation = await this.divorceService.compensateReportRemoval(
      characterId,
      reporterUserId
    );
    const investmentRefunds = await this.divorceService.refundReportRemovalInvestments(characterId);
    await this.prisma.character.update({
      where: { id: characterId },
      data: { isActive: false },
    });
    await this.cancelActiveListingsForCharacter(characterId);

    let message = `Personagem ${character.name} removido do catálogo com sucesso.`;
    const currency = `${config.CURRENCY_NAME} ${config.CURRENCY_EMOJI}`;
    if (compensation) {
      message += ` Dono compensado com ${compensation.compensation} ${currency} (${compensation.compensationMultiplier}x o divórcio${compensation.selfReported ? ', autodenúncia' : ''}).`;
      this.notificationService
        .createNotification({
          userId: compensation.userId,
          type: 'SYSTEM',
          title: 'Personagem removido do catálogo',
          message: `${compensation.characterName} foi removido do catálogo após denúncia e saiu do seu harém. Você recebeu ${compensation.compensation} ${currency} de compensação (${compensation.compensationMultiplier}x o valor do divórcio).`,
          metadata: {
            characterId: compensation.characterId,
            compensation: compensation.compensation,
            compensationMultiplier: compensation.compensationMultiplier,
          },
          force: true,
        })
        .catch((err) => console.error('Erro ao notificar compensação por denúncia:', err));
    }
    if (investmentRefunds.length > 0) {
      message += this.notifyReportInvestmentRefunds(investmentRefunds, currency);
    }

    await this.invalidateCharacterCaches();
    return { message, compensation, investmentRefunds };
  }

  private notifyReportInvestmentRefunds(
    refunds: Array<{
      userId: string;
      characterId: string;
      characterName: string;
      shares: number;
      totalInvested: number;
      refundAmount: number;
      bonusAmount: number;
      refundRate: number;
    }>,
    currency: string
  ): string {
    const bonusPct = Math.round((config.REPORT_REMOVAL_INVESTMENT_REFUND_RATE - 1) * 100);
    let totalRefunded = 0;

    for (const ref of refunds) {
      totalRefunded += ref.refundAmount;
      this.notificationService
        .createNotification({
          userId: ref.userId,
          type: 'SYSTEM',
          title: 'Cotas reembolsadas',
          message: `${ref.characterName} foi removido do catálogo. Suas ${ref.shares} cota(s) foram devolvidas com ${ref.refundAmount} ${currency} (valor investido + ${bonusPct}% de bônus).`,
          metadata: {
            characterId: ref.characterId,
            shares: ref.shares,
            totalInvested: ref.totalInvested,
            refundAmount: ref.refundAmount,
            bonusAmount: ref.bonusAmount,
          },
          force: true,
        })
        .catch((err) => console.error('Erro ao notificar reembolso de cotas por remoção:', err));
    }

    return ` ${refunds.length} investidor(es) de cotas reembolsado(s) com ${totalRefunded} ${currency} (+${bonusPct}%).`;
  }
}
