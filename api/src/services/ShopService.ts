import {
  KakeraReason,
  OfferStatus,
  Prisma,
  PrismaClient,
  Rarity,
  ShopAuditAction,
  ShopItem,
  ShopItemCategory,
} from '@prisma/client';
import { Redis } from 'ioredis';
import { DomainError } from '../errors/DomainError.js';
import { CooldownService } from './CooldownService.js';
import { CatalogService } from './CatalogService.js';
import { config } from '../config.js';
import { COMPETITOR_INVESTMENT_REFUND_RATE } from './MarketInvestmentService.js';
import { isDonationOnlyConfig, isHiddenConfig, SHOP_CONSUMABLE_DEFAULTS, ShopConsumableConfig } from '../utils/shopCatalogSeed.js';
import { setAttrs, setOutcome, userIdAttr, withBusinessSpan, withTxSpans } from '../telemetry.js';

const RARITY_LABELS_PT: Record<Rarity, string> = {
  COMMON: 'Comum',
  UNCOMMON: 'Incomum',
  RARE: 'Raro',
  EPIC: 'Épico',
  LEGENDARY: 'Lendário',
};

export interface ShopListResult {
  items: Array<
    ShopItem & {
      ownedQuantity: number;
      equippedCount: number;
      weeklyPurchased: number;
      remainingThisWeek: number | null;
      cooldownRemainingSeconds: number;
      isEquippedBackground: boolean;
    }
  >;
  weeklyCycleStart: string;
  nextWeeklyResetAt: string;
  secondsUntilWeeklyReset: number;
  userKakera: number | null;
  equippedBackgroundId: string | null;
}

export type BorderBulkMode = 'auto' | 'assign' | 'clear';

export interface BorderBulkOptions {
  scope?: 'harem' | 'collection';
  collectionId?: string | null;
  mode: BorderBulkMode;
  itemId?: string | null;
  characterIds?: string[];
  dryRun?: boolean;
}

export interface BorderBulkAssignment {
  characterId: string;
  itemId: string;
  characterName?: string;
  itemName?: string;
}

const BORDER_RARITY_ORDER: Record<string, number> = {
  COMMON: 0,
  UNCOMMON: 1,
  RARE: 2,
  EPIC: 3,
  LEGENDARY: 4,
};

export function borderTierOf(item: { config?: unknown }): number {
  const tier = (item.config as { tier?: unknown } | null | undefined)?.tier;
  return Number.isInteger(tier) && (tier as number) >= 0 ? (tier as number) : 0;
}

export function compareBorderCandidates(
  a: { config?: unknown; price: number; name: string; id: string },
  b: { config?: unknown; price: number; name: string; id: string }
): number {
  const byTier = borderTierOf(b) - borderTierOf(a);
  if (byTier !== 0) return byTier;
  if (b.price !== a.price) return b.price - a.price;
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

export interface BorderCandidateEntry {
  characterId: string;
  keys: number;
  claimedAt?: Date | string | null;
  character: { id: string; name: string; baseRarity: string; isMythic: boolean };
}

export function compareHaremBorderCandidates(a: BorderCandidateEntry, b: BorderCandidateEntry): number {
  const byRarity = (BORDER_RARITY_ORDER[b.character.baseRarity] ?? 0) - (BORDER_RARITY_ORDER[a.character.baseRarity] ?? 0);
  if (byRarity !== 0) return byRarity;
  if (b.keys !== a.keys) return b.keys - a.keys;
  const aTime = a.claimedAt ? new Date(a.claimedAt).getTime() : 0;
  const bTime = b.claimedAt ? new Date(b.claimedAt).getTime() : 0;
  if (aTime !== bTime) return aTime - bTime;
  return a.characterId.localeCompare(b.characterId);
}

export function planAutoBorderAssignments(
  entries: BorderCandidateEntry[],
  ownedBorders: Array<{ item: { id: string; name: string; price: number; config?: unknown }; quantity: number }>,
  equippedOutsideScope: Map<string, number>
): { assignments: BorderBulkAssignment[]; skippedMythic: string[]; unassigned: string[] } {
  const skippedMythic: string[] = [];
  const eligible = entries
    .filter((entry) => {
      if (entry.character.isMythic) {
        skippedMythic.push(entry.characterId);
        return false;
      }
      return true;
    })
    .sort(compareHaremBorderCandidates);

  const slots: string[] = [];
  const sortedBorders = [...ownedBorders].sort((a, b) => compareBorderCandidates(a.item, b.item));
  for (const { item, quantity } of sortedBorders) {
    const available = Math.max(0, quantity - (equippedOutsideScope.get(item.id) ?? 0));
    for (let i = 0; i < available; i++) slots.push(item.id);
  }

  const assignments: BorderBulkAssignment[] = [];
  const unassigned: string[] = [];
  eligible.forEach((entry, index) => {
    const itemId = slots[index];
    if (itemId) {
      assignments.push({ characterId: entry.characterId, itemId, characterName: entry.character.name });
    } else {
      unassigned.push(entry.characterId);
    }
  });
  return { assignments, skippedMythic, unassigned };
}

export class ShopService {
  constructor(
    private prisma: PrismaClient,
    private redis: Redis,
    private cooldownService: CooldownService,
    private catalogService?: CatalogService
  ) {}

  /** Data de expiração do estoque a partir do recebimento, ou null se o item não expira. */
  private expiryFromConfig(cfg: unknown, from: Date): Date | null {
    if (!cfg || typeof cfg !== 'object') return null;
    const days = (cfg as ShopConsumableConfig).expiresInDays;
    if (!Number.isInteger(days) || (days as number) <= 0) return null;
    return new Date(from.getTime() + (days as number) * 24 * 60 * 60 * 1000);
  }

  async listShopForUser(userId?: string): Promise<ShopListResult> {
    return withBusinessSpan(
      'shop list',
      { 'waifu.user.id': userIdAttr(userId) },
      async () => {
        const now = new Date();
        const cycle = this.cooldownService.getWeeklyCycleInfo(now);

        const items = (
          await this.prisma.shopItem.findMany({
            where: { isActive: true },
            orderBy: [{ sortOrder: 'asc' }, { price: 'asc' }, { name: 'asc' }],
          })
        ).filter((item: { config: unknown }) => !isHiddenConfig(item.config));

        let userKakera: number | null = null;
        let equippedBackgroundId: string | null = null;
        const ownedMap = new Map<string, { quantity: number; lastPurchasedAt: Date | null }>();
        const weeklyMap = new Map<string, number>();
        const equippedBorderMap = new Map<string, number>();

        if (userId) {
          const [user, inventories, weeklyRows, borderGroups] = await Promise.all([
            this.prisma.user.findUnique({
              where: { id: userId },
              select: { kakera: true, equippedBackgroundId: true },
            }),
            this.prisma.userInventory.findMany({
              where: { userId },
              select: { itemId: true, quantity: true, lastPurchasedAt: true },
            }),
            this.prisma.shopWeeklyPurchase.findMany({
              where: { userId, cycleStart: cycle.currentCycleStart },
              select: { itemId: true, quantity: true },
            }),
            this.prisma.haremEntry.groupBy({
              by: ['equippedBorderId'],
              where: { userId, equippedBorderId: { not: null } },
              _count: { _all: true },
            }),
          ]);

          userKakera = user?.kakera ?? 0;
          equippedBackgroundId = user?.equippedBackgroundId ?? null;

          for (const inv of inventories) {
            ownedMap.set(inv.itemId, { quantity: inv.quantity, lastPurchasedAt: inv.lastPurchasedAt });
          }
          for (const w of weeklyRows) {
            weeklyMap.set(w.itemId, w.quantity);
          }
          for (const g of borderGroups) {
            if (g.equippedBorderId) {
              equippedBorderMap.set(g.equippedBorderId, g._count._all);
            }
          }
        }

        const mapped = items.map((item) => {
          const inv = ownedMap.get(item.id);
          const ownedQuantity = inv?.quantity ?? 0;
          const equippedCount = equippedBorderMap.get(item.id) ?? 0;
          const weeklyPurchased = weeklyMap.get(item.id) ?? 0;
          const remainingThisWeek =
            item.weeklyLimit !== null ? Math.max(0, item.weeklyLimit - weeklyPurchased) : null;

          let cooldownRemainingSeconds = 0;
          if (item.cooldownSeconds && item.cooldownSeconds > 0 && inv?.lastPurchasedAt) {
            const elapsedSec = Math.floor((now.getTime() - inv.lastPurchasedAt.getTime()) / 1000);
            cooldownRemainingSeconds = Math.max(0, item.cooldownSeconds - elapsedSec);
          }

          return {
            ...item,
            ownedQuantity,
            equippedCount,
            weeklyPurchased,
            remainingThisWeek,
            cooldownRemainingSeconds,
            isEquippedBackground: item.category === ShopItemCategory.BACKGROUND && equippedBackgroundId === item.id,
          };
        });

        setAttrs({ 'waifu.shop.items_count': mapped.length });

        return {
          items: mapped,
          weeklyCycleStart: cycle.currentCycleStart.toISOString(),
          nextWeeklyResetAt: cycle.nextReset.toISOString(),
          secondsUntilWeeklyReset: cycle.secondsUntilReset,
          userKakera,
          equippedBackgroundId,
        };
      }
    );
  }

  async getUserInventory(userId: string) {
    return withBusinessSpan(
      'shop inventory',
      { 'waifu.user.id': userIdAttr(userId) },
      async () => {
        const now = new Date();
        const [user, inventories, equippedEntries] = await Promise.all([
          this.prisma.user.findUnique({
            where: { id: userId },
            select: {
              equippedBackgroundId: true,
              equippedBackground: true,
            },
          }),
          this.prisma.userInventory.findMany({
            where: { userId, quantity: { gt: 0 } },
            include: { item: true },
            orderBy: [{ item: { sortOrder: 'asc' } }, { item: { name: 'asc' } }],
          }),
          this.prisma.haremEntry.findMany({
            where: { userId, equippedBorderId: { not: null } },
            select: {
              characterId: true,
              equippedBorderId: true,
              character: { select: { id: true, name: true, series: true, baseRarity: true } },
            },
          }),
        ]);

        const equippedByBorder = new Map<string, Array<{ id: string; name: string; series: string; baseRarity: Rarity }>>();
        for (const entry of equippedEntries) {
          if (!entry.equippedBorderId) continue;
          const list = equippedByBorder.get(entry.equippedBorderId) ?? [];
          list.push(entry.character);
          equippedByBorder.set(entry.equippedBorderId, list);
        }

        const items = inventories.map((inv) => {
          const equippedCharacters = equippedByBorder.get(inv.itemId) ?? [];
          const equippedCount = equippedCharacters.length;
          const isExpired = Boolean(inv.expiresAt && inv.expiresAt.getTime() <= now.getTime());
          const availableCount = isExpired
            ? 0
            : inv.item.category === ShopItemCategory.BORDER
              ? Math.max(0, inv.quantity - equippedCount)
              : inv.quantity;

          let useCooldownRemainingSeconds = 0;
          if (inv.item.cooldownSeconds && inv.item.cooldownSeconds > 0 && inv.lastUsedAt) {
            const elapsedSec = Math.floor((now.getTime() - inv.lastUsedAt.getTime()) / 1000);
            useCooldownRemainingSeconds = Math.max(0, inv.item.cooldownSeconds - elapsedSec);
          }

          return {
            itemId: inv.itemId,
            quantity: inv.quantity,
            equippedCount,
            availableCount,
            equippedCharacters,
            isEquippedBackground: user?.equippedBackgroundId === inv.itemId,
            useCooldownRemainingSeconds,
            lastPurchasedAt: inv.lastPurchasedAt?.toISOString() ?? null,
            lastUsedAt: inv.lastUsedAt?.toISOString() ?? null,
            expiresAt: inv.expiresAt?.toISOString() ?? null,
            isExpired,
            item: inv.item,
          };
        });

        setAttrs({ 'waifu.shop.inventory_items': items.length });

        return {
          equippedBackgroundId: user?.equippedBackgroundId ?? null,
          equippedBackground: user?.equippedBackground ?? null,
          items,
        };
      }
    );
  }

  async buyItem(userId: string, itemId: string, quantity: number = 1) {
    return withBusinessSpan(
      'shop buy',
      {
        'waifu.user.id': userIdAttr(userId),
        'waifu.shop.item_id': itemId,
        'waifu.shop.quantity': quantity,
      },
      async () => {
        if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
          throw new DomainError('INVALID_QUANTITY', 'A quantidade deve ser um número inteiro entre 1 e 50.', 400);
        }

        const item = await this.prisma.shopItem.findUnique({ where: { id: itemId } });
        if (!item) {
          throw new DomainError('SHOP_ITEM_NOT_FOUND', 'Item não encontrado na loja.', 404);
        }
        if (!item.isActive || item.price < 0) {
          throw new DomainError('SHOP_ITEM_INACTIVE', 'Este item não está disponível para compra no momento.', 400);
        }
        if (isHiddenConfig(item.config)) {
          throw new DomainError('SHOP_ITEM_HIDDEN', 'Este item é oculto e só pode ser recebido por concessão/evento.', 403);
        }
        if (isDonationOnlyConfig(item.config)) {
          setOutcome('rejected', 'donation_only_item');
          throw new DomainError(
            'DONATION_ONLY_ITEM',
            `"${item.name}" é uma Recompensa de Doação: concedida por admin ou via doação, e não pode ser comprada com Zinthos.`,
            403
          );
        }
        if (item.maxOwned !== null && quantity > item.maxOwned) {
          throw new DomainError(
            'SHOP_MAX_OWNED_REACHED',
            `Você pode possuir no máximo ${item.maxOwned} unidade(s) de "${item.name}".`,
            409
          );
        }

        const totalCost = item.price * quantity;
        const now = new Date();
        const cycle = this.cooldownService.getWeeklyCycleInfo(now);

        setAttrs({
          'waifu.shop.category': item.category,
          'waifu.shop.cost': totalCost,
        });

        const txResult = await withTxSpans('shop buy tx', (inTx) =>
          this.prisma.$transaction((tx) =>
            inTx(async () => {
              // 1. Garante linha de inventário para trava atômica de maxOwned e checagem de cooldown
              await tx.userInventory.createMany({
                data: [{ userId, itemId, quantity: 0 }],
                skipDuplicates: true,
              });

              const existingInv = await tx.userInventory.findUnique({
                where: { userId_itemId: { userId, itemId } },
              });

              if (item.cooldownSeconds && item.cooldownSeconds > 0 && existingInv?.lastPurchasedAt) {
                const elapsedSec = Math.floor((now.getTime() - existingInv.lastPurchasedAt.getTime()) / 1000);
                if (elapsedSec < item.cooldownSeconds) {
                  const remaining = item.cooldownSeconds - elapsedSec;
                  throw new DomainError(
                    'SHOP_COOLDOWN_ACTIVE',
                    `Aguarde ${remaining}s para comprar "${item.name}" novamente.`,
                    429,
                    { remainingSeconds: remaining }
                  );
                }
              }

              // 2. Limite semanal atômico (reset segunda-feira 07:00 UTC)
              let weeklyPurchased = 0;
              if (item.weeklyLimit !== null) {
                await tx.shopWeeklyPurchase.createMany({
                  data: [{ userId, itemId, cycleStart: cycle.currentCycleStart, quantity: 0 }],
                  skipDuplicates: true,
                });

                const weeklyUpdated = await tx.shopWeeklyPurchase.updateMany({
                  where: {
                    userId,
                    itemId,
                    cycleStart: cycle.currentCycleStart,
                    quantity: { lte: item.weeklyLimit - quantity },
                  },
                  data: {
                    quantity: { increment: quantity },
                  },
                });

                if (weeklyUpdated.count === 0) {
                  throw new DomainError(
                    'SHOP_WEEKLY_LIMIT_EXCEEDED',
                    `Limite semanal de "${item.name}" (${item.weeklyLimit}/semana) atingido. Renova na segunda-feira!`,
                    409,
                    { weeklyLimit: item.weeklyLimit, nextResetAt: cycle.nextReset.toISOString() }
                  );
                }

                const weeklyRow = await tx.shopWeeklyPurchase.findUnique({
                  where: { userId_itemId_cycleStart: { userId, itemId, cycleStart: cycle.currentCycleStart } },
                  select: { quantity: true },
                });
                weeklyPurchased = weeklyRow?.quantity ?? quantity;
              }

              // 3. Guarda atômica de maxOwned + incremento no inventário
              const invUpdated = await tx.userInventory.updateMany({
                where: {
                  userId,
                  itemId,
                  ...(item.maxOwned !== null ? { quantity: { lte: item.maxOwned - quantity } } : {}),
                },
                data: {
                  quantity: { increment: quantity },
                  lastPurchasedAt: now,
                  ...(this.expiryFromConfig(item.config, now) ? { expiresAt: this.expiryFromConfig(item.config, now)! } : {}),
                },
              });

              if (invUpdated.count === 0) {
                throw new DomainError(
                  'SHOP_MAX_OWNED_REACHED',
                  `Você atingiu o limite máximo de ${item.maxOwned} unidade(s) de "${item.name}" no inventário.`,
                  409,
                  { maxOwned: item.maxOwned }
                );
              }

              // 4. Débito atômico de Zinthos
              if (totalCost > 0) {
                const debited = await tx.user.updateMany({
                  where: { id: userId, kakera: { gte: totalCost } },
                  data: { kakera: { decrement: totalCost } },
                });
                if (debited.count === 0) {
                  throw new DomainError(
                    'INSUFFICIENT_KAKERA',
                    `Saldo insuficiente. Necessário: ${totalCost.toLocaleString('pt-BR')} Zinthos.`,
                    400
                  );
                }

                await tx.kakeraTransaction.create({
                  data: {
                    userId,
                    amount: -totalCost,
                    reason: KakeraReason.SHOP_BUY,
                    metadata: {
                      itemId: item.id,
                      itemName: item.name,
                      category: item.category,
                      quantity,
                    },
                  },
                });
              }

              // 5. Registro de auditoria da loja
              await tx.shopAuditEvent.create({
                data: {
                  userId,
                  itemId: item.id,
                  action: ShopAuditAction.BUY,
                  quantity,
                  kakeraCost: totalCost,
                  source: 'shop',
                  metadata: {
                    itemName: item.name,
                    category: item.category,
                  },
                },
              });

              const [updatedUser, updatedInv] = await Promise.all([
                tx.user.findUnique({ where: { id: userId }, select: { kakera: true } }),
                tx.userInventory.findUnique({ where: { userId_itemId: { userId, itemId } }, select: { quantity: true } }),
              ]);

              return {
                newKakera: updatedUser?.kakera ?? 0,
                newQuantity: updatedInv?.quantity ?? quantity,
                weeklyPurchased,
              };
            })
          )
        );

        return {
          item,
          quantity,
          totalCost,
          newKakera: txResult.newKakera,
          newQuantity: txResult.newQuantity,
          weeklyPurchased: txResult.weeklyPurchased,
          remainingThisWeek:
            item.weeklyLimit !== null ? Math.max(0, item.weeklyLimit - txResult.weeklyPurchased) : null,
        };
      }
    );
  }

  async useConsumable(userId: string, itemId: string, options?: { characterId?: string }) {
    return withBusinessSpan(
      'shop use_consumable',
      {
        'waifu.user.id': userIdAttr(userId),
        'waifu.shop.item_id': itemId,
      },
      async () => {
        const item = await this.prisma.shopItem.findUnique({ where: { id: itemId } });
        if (!item) {
          throw new DomainError('SHOP_ITEM_NOT_FOUND', 'Item não encontrado.', 404);
        }
        if (item.category !== ShopItemCategory.CONSUMABLE) {
          throw new DomainError('ITEM_NOT_CONSUMABLE', 'Este item não é um consumível utilizável.', 400);
        }

        const cfg = (item.config || {}) as unknown as ShopConsumableConfig;
        const now = new Date();

        if (item.cooldownSeconds && item.cooldownSeconds > 0) {
          const invCheck = await this.prisma.userInventory.findUnique({
            where: { userId_itemId: { userId, itemId } },
            select: { lastUsedAt: true },
          });
          if (invCheck?.lastUsedAt) {
            const elapsedSec = Math.floor((now.getTime() - invCheck.lastUsedAt.getTime()) / 1000);
            if (elapsedSec < item.cooldownSeconds) {
              const remaining = item.cooldownSeconds - elapsedSec;
              throw new DomainError(
                'SHOP_COOLDOWN_ACTIVE',
                `Aguarde ${remaining}s para usar "${item.name}" novamente.`,
                429,
                { remainingSeconds: remaining }
              );
            }
          }
        }

        if (cfg.effect === 'ADD_ROLLS') {
          const rollsToAdd = Math.max(1, Number(cfg.rollsAmount || 9));

          const auditId = await withTxSpans('shop use_rolls tx', (inTx) =>
            this.prisma.$transaction((tx) =>
              inTx(async () => {
                const dec = await tx.userInventory.updateMany({
                  where: { userId, itemId, quantity: { gte: 1 } },
                  data: { quantity: { decrement: 1 }, lastUsedAt: now },
                });
                if (dec.count === 0) {
                  throw new DomainError('INSUFFICIENT_ITEM_QUANTITY', `Você não possui "${item.name}" no inventário.`, 400);
                }
                const ev = await tx.shopAuditEvent.create({
                  data: {
                    userId,
                    itemId,
                    action: ShopAuditAction.USE,
                    quantity: 1,
                    source: 'inventory',
                    metadata: { itemName: item.name, effect: cfg.effect, addedRolls: rollsToAdd },
                  },
                });
                return ev.id;
              })
            )
          );

          try {
            const rollsState = await this.cooldownService.addRolls(userId, rollsToAdd, 0);
            setAttrs({ 'waifu.shop.rolls_added': rollsToAdd });
            return {
              effect: cfg.effect,
              item,
              addedRolls: rollsToAdd,
              availableRolls: rollsState.availableRolls,
              maxRolls: rollsState.maxRolls,
              message: `🎲 Você usou ${item.name} e recebeu +${rollsToAdd} rolls!`,
            };
          } catch (redisErr) {
            // Estorna o item atomicamente se o Redis falhar
            await this.prisma.$transaction([
              this.prisma.userInventory.updateMany({
                where: { userId, itemId },
                data: { quantity: { increment: 1 } },
              }),
              this.prisma.shopAuditEvent.delete({ where: { id: auditId } }),
            ]).catch(() => {});
            throw redisErr;
          }
        }

        if (cfg.effect === 'RESET_CLAIM_COOLDOWNS') {
          const currentCooldowns = await this.cooldownService.getAllClaimCooldowns(userId);
          const hasAnyActive = Object.values(currentCooldowns.byRarity).some((entry) => entry.active);
          if (!hasAnyActive) {
            throw new DomainError(
              'NO_ACTIVE_COOLDOWNS',
              'Você não possui nenhum cooldown de casamento ativo no momento. O item não foi consumido.',
              409
            );
          }

          const auditId = await withTxSpans('shop use_sands tx', (inTx) =>
            this.prisma.$transaction((tx) =>
              inTx(async () => {
                const dec = await tx.userInventory.updateMany({
                  where: { userId, itemId, quantity: { gte: 1 } },
                  data: { quantity: { decrement: 1 }, lastUsedAt: now },
                });
                if (dec.count === 0) {
                  throw new DomainError('INSUFFICIENT_ITEM_QUANTITY', `Você não possui "${item.name}" no inventário.`, 400);
                }
                const ev = await tx.shopAuditEvent.create({
                  data: {
                    userId,
                    itemId,
                    action: ShopAuditAction.USE,
                    quantity: 1,
                    source: 'inventory',
                    metadata: { itemName: item.name, effect: cfg.effect },
                  },
                });
                return ev.id;
              })
            )
          );

          try {
            await this.cooldownService.resetClaimCooldowns(userId);
            return {
              effect: cfg.effect,
              item,
              message: `⏳ Você usou ${item.name}! Todos os seus cooldowns de casamento foram zerados.`,
            };
          } catch (redisErr) {
            await this.prisma.$transaction([
              this.prisma.userInventory.updateMany({
                where: { userId, itemId },
                data: { quantity: { increment: 1 } },
              }),
              this.prisma.shopAuditEvent.delete({ where: { id: auditId } }),
            ]).catch(() => {});
            throw redisErr;
          }
        }

        if (cfg.effect === 'UPGRADE_RARITY') {
          const characterId = options?.characterId;
          const fromRarity = cfg.fromRarity;
          const toRarity = cfg.toRarity;

          if (!characterId) {
            throw new DomainError('CHARACTER_REQUIRED', 'Selecione um personagem do seu harém para usar este item.', 400);
          }
          if (!fromRarity || !toRarity) {
            throw new DomainError('INVALID_ITEM_CONFIG', 'Configuração de raridade do item inválida.', 500);
          }

          setAttrs({
            'waifu.character.from_rarity': fromRarity,
            'waifu.character.to_rarity': toRarity,
          });

          const upgraded = await withTxSpans('shop use_upgrade_rarity tx', (inTx) =>
            this.prisma.$transaction((tx) =>
              inTx(async () => {
                const entry = await tx.haremEntry.findFirst({
                  where: { userId, characterId },
                  include: { character: true },
                });

                if (!entry) {
                  throw new DomainError(
                    'HAREM_CHARACTER_NOT_FOUND',
                    'Você só pode usar este item em um personagem que está no seu harém.',
                    404
                  );
                }

                const char = entry.character;
                if (char.isMythic) {
                  throw new DomainError('MYTHIC_NOT_ALLOWED', 'Personagens Míticos não podem receber medalhas ou troféus.', 409);
                }
                if (char.baseRarity !== fromRarity) {
                  throw new DomainError(
                    'INVALID_CHARACTER_RARITY',
                    `${item.name} só pode ser usado em personagens de raridade ${RARITY_LABELS_PT[fromRarity]} (atual: ${RARITY_LABELS_PT[char.baseRarity]}).`,
                    409
                  );
                }

                // Garante que o personagem não está em uma negociação em andamento nos Classificados
                const processingOffer = await tx.marketOffer.findFirst({
                  where: {
                    status: OfferStatus.PROCESSING,
                    listing: { characterId },
                  },
                  select: { id: true },
                });
                if (processingOffer) {
                  throw new DomainError(
                    'CHARACTER_IN_PROCESSING_TRADE',
                    'Este personagem está em uma negociação em processamento nos Classificados.',
                    409
                  );
                }

                const dec = await tx.userInventory.updateMany({
                  where: { userId, itemId, quantity: { gte: 1 } },
                  data: { quantity: { decrement: 1 }, lastUsedAt: now },
                });
                if (dec.count === 0) {
                  throw new DomainError('INSUFFICIENT_ITEM_QUANTITY', `Você não possui "${item.name}" no inventário.`, 400);
                }

                // Atualização atômica com guarda de raridade + reset de rarityRank (anti-exploit) + floor contra downgrade
                const updatedChar = await tx.character.updateMany({
                  where: { id: characterId, isMythic: false, baseRarity: fromRarity },
                  data: {
                    baseRarity: toRarity,
                    promotedRarityFloor: toRarity,
                    rarityRank: null,
                  },
                });
                if (updatedChar.count === 0) {
                  throw new DomainError(
                    'INVALID_CHARACTER_RARITY',
                    'A raridade do personagem mudou durante o processamento. Tente novamente.',
                    409
                  );
                }

                await tx.shopAuditEvent.create({
                  data: {
                    userId,
                    itemId,
                    action: ShopAuditAction.USE,
                    quantity: 1,
                    source: 'inventory',
                    targetCharacterId: characterId,
                    metadata: {
                      itemName: item.name,
                      effect: cfg.effect,
                      characterName: char.name,
                      fromRarity,
                      toRarity,
                    },
                  },
                });

                return {
                  characterId: char.id,
                  characterName: char.name,
                  fromRarity,
                  toRarity,
                };
              })
            )
          );

          // Invalida caches dependentes de contagem por raridade e recarrega o pool de rolls
          await Promise.all([
            this.redis.del(`rarity:total:${fromRarity}`, `rarity:total:${toRarity}`, 'cache:character_stats').catch(() => {}),
            this.catalogService ? this.catalogService.refreshPoolIfNeeded(true).catch(() => {}) : Promise.resolve(),
          ]);

          return {
            effect: cfg.effect,
            item,
            ...upgraded,
            message: `🏆 ${upgraded.characterName} foi promovida de ${RARITY_LABELS_PT[fromRarity]} para ${RARITY_LABELS_PT[toRarity]}!`,
          };
        }

        if (cfg.effect === 'ADD_KEY') {
          const characterId = options?.characterId;
          if (!characterId) {
            throw new DomainError('CHARACTER_REQUIRED', 'Selecione um personagem do seu harém para usar este item.', 400);
          }
          const maxKeys = config.SOULMATE_KEYS_REQUIRED ?? 10;
          setAttrs({ 'waifu.character.max_keys': maxKeys });

          // Expiração: purga FORA da transação (throw dentro faria rollback do zeroamento).
          const preInv = await this.prisma.userInventory.findUnique({
            where: { userId_itemId: { userId, itemId } },
            select: { expiresAt: true },
          });
          if (preInv?.expiresAt && preInv.expiresAt.getTime() <= now.getTime()) {
            await this.prisma.userInventory.update({
              where: { userId_itemId: { userId, itemId } },
              data: { quantity: 0, expiresAt: null },
            });
            throw new DomainError(
              'ITEM_EXPIRED',
              `"${item.name}" expirou (${preInv.expiresAt.toISOString()}). O estoque expirado foi removido.`,
              409
            );
          }

          const granted = await withTxSpans('shop use_add_key tx', (inTx) =>
            this.prisma.$transaction((tx) =>
              inTx(async () => {
                const entry = await tx.haremEntry.findFirst({
                  where: { userId, characterId },
                  include: { character: true },
                });
                if (!entry) {
                  throw new DomainError(
                    'HAREM_CHARACTER_NOT_FOUND',
                    'Você só pode usar este item em um personagem que está no seu harém.',
                    404
                  );
                }
                const char = entry.character;
                if (char.isMythic) {
                  throw new DomainError('MYTHIC_NOT_ALLOWED', 'Personagens Míticos não acumulam chaves nem viram soulmate.', 409);
                }
                const soulmateRecord = await tx.soulmate.findFirst({
                  where: { userId, characterId },
                  select: { id: true },
                });
                if (entry.keys >= maxKeys || soulmateRecord) {
                  throw new DomainError(
                    'ALREADY_SOULMATE',
                    `${char.name} já é sua Soulmate (${maxKeys} chaves). Escolha outro personagem.`,
                    409
                  );
                }

                const processingOffer = await tx.marketOffer.findFirst({
                  where: {
                    status: OfferStatus.PROCESSING,
                    listing: { characterId },
                  },
                  select: { id: true },
                });
                if (processingOffer) {
                  throw new DomainError(
                    'CHARACTER_IN_PROCESSING_TRADE',
                    'Este personagem está em uma negociação em processamento nos Classificados.',
                    409
                  );
                }

                const inv = await tx.userInventory.findUnique({
                  where: { userId_itemId: { userId, itemId } },
                  select: { quantity: true, expiresAt: true },
                });
                if (inv?.expiresAt && inv.expiresAt.getTime() <= now.getTime()) {
                  // Corrida após a pré-checagem: recusa sem conceder (purga já feita fora da tx).
                  throw new DomainError(
                    'ITEM_EXPIRED',
                    `"${item.name}" expirou (${inv.expiresAt.toISOString()}). O estoque expirado foi removido.`,
                    409
                  );
                }

                const dec = await tx.userInventory.updateMany({
                  where: { userId, itemId, quantity: { gte: 1 } },
                  data: { quantity: { decrement: 1 }, lastUsedAt: now },
                });
                if (dec.count === 0) {
                  throw new DomainError('INSUFFICIENT_ITEM_QUANTITY', `Você não possui "${item.name}" no inventário.`, 400);
                }

                const fromKeys = entry.keys;
                const updated = await tx.haremEntry.updateMany({
                  where: { id: entry.id, userId, keys: { lt: maxKeys } },
                  data: { keys: { increment: 1 } },
                });
                if (updated.count === 0) {
                  throw new DomainError('ALREADY_SOULMATE', `${char.name} já atingiu o limite de ${maxKeys} chaves.`, 409);
                }

                const updatedEntry = await tx.haremEntry.findUnique({
                  where: { id: entry.id },
                  select: { keys: true },
                });
                const toKeys = updatedEntry?.keys ?? Math.min(maxKeys, fromKeys + 1);
                const becameSoulmate = toKeys >= maxKeys;

                // Ao virar Soulmate, cotas próprias acumuladas viram progresso morto:
                // reembolsa 50% do investido (mesma proporção do refund quando
                // outro jogador casa com o personagem) e remove o investimento.
                // Antes do teto, as cotas seguem inalteradas.
                let refundedShares = 0;
                let refundedZinthos = 0;
                if (becameSoulmate) {
                  await tx.soulmate.upsert({
                    where: { userId_characterId: { userId, characterId } },
                    create: { userId, characterId },
                    update: {},
                  });
                  const ownInvestment = await tx.characterInvestment.findUnique({
                    where: { characterId_userId: { characterId, userId } },
                  });
                  if (ownInvestment) {
                    refundedShares = ownInvestment.shares;
                    refundedZinthos = Math.floor(ownInvestment.totalZinthos * COMPETITOR_INVESTMENT_REFUND_RATE);
                    if (refundedZinthos > 0) {
                      await tx.user.update({
                        where: { id: userId },
                        data: { kakera: { increment: refundedZinthos } },
                      });
                      await tx.kakeraTransaction.create({
                        data: {
                          userId,
                          amount: refundedZinthos,
                          reason: KakeraReason.MARKET_REFUND,
                          metadata: {
                            type: 'EGIDE_SOULMATE_SHARE_REFUND',
                            characterId,
                            characterName: char.name,
                            sharesLost: refundedShares,
                            totalInvested: ownInvestment.totalZinthos,
                            refundRate: COMPETITOR_INVESTMENT_REFUND_RATE,
                          },
                        },
                      });
                    }
                    await tx.characterInvestment.delete({ where: { id: ownInvestment.id } });
                  }
                }

                await tx.shopAuditEvent.create({
                  data: {
                    userId,
                    itemId,
                    action: ShopAuditAction.USE,
                    quantity: 1,
                    source: 'inventory',
                    targetCharacterId: characterId,
                    metadata: {
                      itemName: item.name,
                      effect: cfg.effect,
                      characterName: char.name,
                      fromKeys,
                      toKeys,
                      becameSoulmate,
                      refundedShares,
                      refundedZinthos,
                    },
                  },
                });

                return {
                  characterId: char.id,
                  characterName: char.name,
                  character: {
                    id: char.id,
                    name: char.name,
                    series: char.series,
                    rarity: char.baseRarity,
                    imageUrl: char.imageUrls?.[0] ?? null,
                  },
                  fromKeys,
                  toKeys,
                  becameSoulmate,
                  refundedShares,
                  refundedZinthos,
                };
              })
            )
          );

          return {
            effect: cfg.effect,
            item,
            ...granted,
            message: granted.becameSoulmate
              ? `💍 ${granted.characterName} virou sua Soulmate! ${granted.refundedZinthos > 0 ? `Suas ${granted.refundedShares} cota(s) foram reembolsadas com ${granted.refundedZinthos.toLocaleString('pt-BR')} Zinthos.` : ''}`
              : `🔑 ${granted.characterName} ganhou +1 chave (total: ${granted.toKeys}/${maxKeys})!`,
          };
        }

        throw new DomainError('UNSUPPORTED_CONSUMABLE_EFFECT', 'Efeito de consumível não suportado.', 400);
      }
    );
  }

  async equipBackground(userId: string, itemId: string | null) {
    return withBusinessSpan(
      'shop equip_background',
      {
        'waifu.user.id': userIdAttr(userId),
        'waifu.shop.item_id': itemId ?? 'none',
      },
      async () => {
        if (itemId === null) {
          await this.prisma.user.update({
            where: { id: userId },
            data: { equippedBackgroundId: null },
          });
          return { equippedBackgroundId: null, equippedBackground: null };
        }

        const item = await this.prisma.shopItem.findUnique({ where: { id: itemId } });
        if (!item || item.category !== ShopItemCategory.BACKGROUND) {
          throw new DomainError('INVALID_BACKGROUND_ITEM', 'Background inválido ou não encontrado.', 404);
        }

        const inv = await this.prisma.userInventory.findUnique({
          where: { userId_itemId: { userId, itemId } },
          select: { quantity: true },
        });
        if (!inv || inv.quantity < 1) {
          throw new DomainError('ITEM_NOT_OWNED', 'Você precisa adquirir este plano de fundo antes de equipá-lo.', 403);
        }

        await this.prisma.user.update({
          where: { id: userId },
          data: { equippedBackgroundId: itemId },
        });

        return { equippedBackgroundId: item.id, equippedBackground: item };
      }
    );
  }

  async equipCollectionBackground(userId: string, collectionId: string, itemId: string | null) {
    return withBusinessSpan(
      'shop equip_collection_background',
      {
        'waifu.user.id': userIdAttr(userId),
        'waifu.shop.item_id': itemId ?? 'none',
      },
      async () => {
        const col = await this.prisma.userCollection.findFirst({
          where: { id: collectionId, userId },
          select: { id: true, name: true },
        });
        if (!col) {
          throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
        }

        if (itemId === null) {
          await this.prisma.userCollection.update({
            where: { id: col.id },
            data: { equippedBackgroundId: null },
          });
          return {
            collectionId: col.id,
            equippedBackgroundId: null,
            equippedBackground: null,
          };
        }

        const item = await this.prisma.shopItem.findUnique({ where: { id: itemId } });
        if (!item || item.category !== ShopItemCategory.BACKGROUND) {
          throw new DomainError('INVALID_BACKGROUND_ITEM', 'Background inválido ou não encontrado.', 404);
        }

        const inv = await this.prisma.userInventory.findUnique({
          where: { userId_itemId: { userId, itemId } },
          select: { quantity: true },
        });
        if (!inv || inv.quantity < 1) {
          throw new DomainError('ITEM_NOT_OWNED', 'Você precisa adquirir este plano de fundo na Lojinha antes de equipá-lo.', 403);
        }

        await this.prisma.userCollection.update({
          where: { id: col.id },
          data: { equippedBackgroundId: item.id },
        });

        return {
          collectionId: col.id,
          equippedBackgroundId: item.id,
          equippedBackground: { id: item.id, name: item.name, config: item.config },
        };
      }
    );
  }

  async toggleBorderOrnament(userId: string, characterId: string, hide: boolean) {
    return withBusinessSpan(
      'shop toggle_border_ornament',
      {
        'waifu.user.id': userIdAttr(userId),
        'waifu.shop.border_ornament_hide': hide,
      },
      async () => {
        const entry = await this.prisma.haremEntry.findFirst({
          where: { userId, characterId },
          select: { id: true, equippedBorderId: true },
        });
        if (!entry) {
          throw new DomainError('HAREM_CHARACTER_NOT_FOUND', 'Personagem não encontrado no seu harém.', 404);
        }
        if (!entry.equippedBorderId) {
          throw new DomainError('NO_BORDER_EQUIPPED', 'Equipe uma borda neste personagem antes de ajustar o enfeite.', 409);
        }
        await this.prisma.haremEntry.update({
          where: { id: entry.id },
          data: { borderOrnamentOff: hide },
        });
        return { characterId, borderOrnamentOff: hide };
      }
    );
  }

  async equipBorder(userId: string, characterId: string, itemId: string | null) {
    return withBusinessSpan(
      'shop equip_border',
      {
        'waifu.user.id': userIdAttr(userId),
        'waifu.shop.item_id': itemId ?? 'none',
      },
      async () => {
        const entry = await this.prisma.haremEntry.findFirst({
          where: { userId, characterId },
          include: { character: { select: { id: true, name: true, isMythic: true } } },
        });
        if (!entry) {
          throw new DomainError('HAREM_CHARACTER_NOT_FOUND', 'Personagem não encontrado no seu harém.', 404);
        }
        if (entry.character.isMythic) {
          throw new DomainError(
            'MYTHIC_BORDER_NOT_ALLOWED',
            'Personagens Míticos usam personalização própria de borda no Editor Mítico.',
            409
          );
        }

        if (itemId === null) {
          await this.prisma.haremEntry.update({
            where: { id: entry.id },
            data: { equippedBorderId: null, borderOrnamentOff: false },
          });
          return { characterId, equippedBorderId: null, equippedBorder: null };
        }

        const item = await this.prisma.shopItem.findUnique({ where: { id: itemId } });
        if (!item || item.category !== ShopItemCategory.BORDER) {
          throw new DomainError('INVALID_BORDER_ITEM', 'Borda inválida ou não encontrada.', 404);
        }

        await withTxSpans('shop equip_border tx', (inTx) =>
          this.prisma.$transaction((tx) =>
            inTx(async () => {
              const inv = await tx.userInventory.findUnique({
                where: { userId_itemId: { userId, itemId } },
                select: { quantity: true },
              });
              if (!inv || inv.quantity < 1) {
                throw new DomainError('ITEM_NOT_OWNED', 'Você não possui esta borda no seu inventário.', 403);
              }

              const equippedElsewhere = await tx.haremEntry.count({
                where: {
                  userId,
                  equippedBorderId: itemId,
                  characterId: { not: characterId },
                },
              });

              if (equippedElsewhere >= inv.quantity) {
                throw new DomainError(
                  'BORDER_ALL_COPIES_EQUIPPED',
                  `Todas as suas ${inv.quantity} cópia(s) desta borda já estão equipadas em outros personagens. Desequipe uma ou compre outra unidade.`,
                  409
                );
              }

              await tx.haremEntry.update({
                where: { id: entry.id },
                data: { equippedBorderId: itemId, borderOrnamentOff: false },
              });
            })
          )
        );

        return { characterId, equippedBorderId: item.id, equippedBorder: item };
      }
    );
  }

  async equipBordersBulk(userId: string, opts: BorderBulkOptions) {
    return withBusinessSpan(
      'shop equip_borders_bulk',
      {
        'waifu.user.id': userIdAttr(userId),
        'waifu.shop.bulk_mode': opts.mode,
        'waifu.shop.bulk_scope': opts.scope ?? 'harem',
      },
      async () => {
        const mode = opts.mode;
        if (!['auto', 'assign', 'clear'].includes(mode)) {
          throw new DomainError('INVALID_BORDER_BULK_MODE', 'Modo de equipação em massa inválido.', 400);
        }
        const scope = opts.scope === 'collection' ? 'collection' : 'harem';
        const dryRun = Boolean(opts.dryRun);
        const collectionId = scope === 'collection' ? opts.collectionId ?? null : null;

        if (scope === 'collection') {
          if (!collectionId) {
            throw new DomainError('COLLECTION_REQUIRED', 'Informe a coleção para este escopo.', 400);
          }
          const col = await this.prisma.userCollection.findFirst({
            where: { id: collectionId, userId },
            select: { id: true },
          });
          if (!col) {
            throw new DomainError('COLLECTION_NOT_FOUND', 'Coleção não encontrada.', 404);
          }
        }

        const dedupedCharacterIds = [...new Set((opts.characterIds ?? []).filter((id) => typeof id === 'string' && id.length > 0))];

        const scopeWhere = scope === 'collection' ? { collectionId: collectionId as string } : {};

        const buildResult = (
          plan: {
            assignments: BorderBulkAssignment[];
            skippedMythic: string[];
            skippedNotFound?: string[];
            unassigned?: string[];
          },
          cleared: number
        ) => {
          setAttrs({
            'waifu.shop.bulk_applied': plan.assignments.length,
            'waifu.shop.bulk_cleared': cleared,
            'waifu.shop.bulk_skipped_mythic': plan.skippedMythic.length,
            'waifu.shop.bulk_unassigned': plan.unassigned?.length ?? 0,
          });
          return {
            mode,
            scope,
            collectionId,
            dryRun,
            applied: mode === 'clear' ? cleared : plan.assignments.length,
            assignments: plan.assignments,
            cleared,
            skippedMythic: plan.skippedMythic,
            skippedNotFound: plan.skippedNotFound ?? [],
            unassigned: plan.unassigned ?? [],
          };
        };

        if (mode === 'clear') {
          const where: Prisma.HaremEntryWhereInput = {
            userId,
            equippedBorderId: { not: null },
            ...(dedupedCharacterIds.length > 0 ? { characterId: { in: dedupedCharacterIds } } : scopeWhere),
          };
          if (dryRun) {
            const count = await this.prisma.haremEntry.count({ where });
            return buildResult({ assignments: [], skippedMythic: [] }, count);
          }
          const cleared = await withTxSpans('shop equip_borders_bulk clear tx', (inTx) =>
            this.prisma.$transaction((tx) =>
              inTx(async () => {
                const res = await tx.haremEntry.updateMany({
                  where,
                  data: { equippedBorderId: null, borderOrnamentOff: false },
                });
                return res.count;
              })
            )
          );
          return buildResult({ assignments: [], skippedMythic: [] }, cleared);
        }

        if (mode === 'assign') {
          if (!opts.itemId) {
            throw new DomainError('BORDER_ITEM_REQUIRED', 'Informe a borda a equipar.', 400);
          }
          if (dedupedCharacterIds.length === 0) {
            throw new DomainError('NO_CHARACTERS_SELECTED', 'Selecione ao menos um personagem.', 400);
          }
          const item = await this.prisma.shopItem.findUnique({ where: { id: opts.itemId } });
          if (!item || item.category !== ShopItemCategory.BORDER) {
            throw new DomainError('INVALID_BORDER_ITEM', 'Borda inválida ou não encontrada.', 404);
          }

          const runAssign = async (db: PrismaClient | Prisma.TransactionClient) => {
            const entries = await db.haremEntry.findMany({
              where: { userId, characterId: { in: dedupedCharacterIds } },
              include: { character: { select: { id: true, name: true, isMythic: true } } },
            });
            const foundIds = new Set(entries.map((e) => e.characterId));
            const skippedNotFound = dedupedCharacterIds.filter((id) => !foundIds.has(id));
            const skippedMythic: string[] = [];
            const eligible = entries.filter((e) => {
              if (e.character.isMythic) {
                skippedMythic.push(e.characterId);
                return false;
              }
              return true;
            });
            const alreadyEquippedIds = new Set(
              eligible.filter((e) => e.equippedBorderId === item.id).map((e) => e.characterId)
            );
            const toAssign = eligible.filter((e) => !alreadyEquippedIds.has(e.characterId));

            const inv = await db.userInventory.findUnique({
              where: { userId_itemId: { userId, itemId: item.id } },
              select: { quantity: true },
            });
            if (!inv || inv.quantity < 1) {
              throw new DomainError('ITEM_NOT_OWNED', 'Você não possui esta borda no seu inventário.', 403);
            }
            const equippedOutside = await db.haremEntry.count({
              where: {
                userId,
                equippedBorderId: item.id,
                characterId: { notIn: eligible.map((e) => e.characterId) },
              },
            });
            if (equippedOutside + eligible.length > inv.quantity) {
              throw new DomainError(
                'BORDER_ALL_COPIES_EQUIPPED',
                `Todas as suas ${inv.quantity} cópia(s) desta borda já estão equipadas ou em uso. Selecione menos personagens ou compre outra unidade.`,
                409
              );
            }

            const assignments: BorderBulkAssignment[] = toAssign.map((e) => ({
              characterId: e.characterId,
              itemId: item.id,
              characterName: e.character.name,
              itemName: item.name,
            }));
            if (dryRun) return { assignments, skippedMythic, skippedNotFound };
            if (toAssign.length > 0) {
              await db.haremEntry.updateMany({
                where: { id: { in: toAssign.map((e) => e.id) } },
                data: { equippedBorderId: item.id, borderOrnamentOff: false },
              });
            }
            return { assignments, skippedMythic, skippedNotFound };
          };

          if (dryRun) {
            return buildResult(await runAssign(this.prisma), 0);
          }
          const plan = await withTxSpans('shop equip_borders_bulk assign tx', (inTx) =>
            this.prisma.$transaction((tx) => inTx(async () => runAssign(tx)))
          );
          return buildResult(plan, 0);
        }

        // mode === 'auto'
        const runAuto = async (db: PrismaClient | Prisma.TransactionClient) => {
          const entries = await db.haremEntry.findMany({
            where: { userId, ...scopeWhere },
            include: { character: { select: { id: true, name: true, baseRarity: true, isMythic: true } } },
          });
          const owned = await db.userInventory.findMany({
            where: { userId, quantity: { gt: 0 }, item: { category: ShopItemCategory.BORDER } },
            include: { item: true },
          });
          const equippedOutsideScope = new Map<string, number>();
          if (scope === 'collection') {
            const groups = await db.haremEntry.groupBy({
              by: ['equippedBorderId'],
              where: {
                userId,
                equippedBorderId: { not: null },
                OR: [{ collectionId: { not: collectionId as string } }, { collectionId: null }],
              },
              _count: { _all: true },
            });
            for (const g of groups) {
              if (g.equippedBorderId) equippedOutsideScope.set(g.equippedBorderId, g._count._all);
            }
          }
          const plan = planAutoBorderAssignments(
            entries,
            owned.map((inv) => ({ item: inv.item, quantity: inv.quantity })),
            equippedOutsideScope
          );
          const itemNameById = new Map(owned.map((inv) => [inv.itemId, inv.item.name]));
          const enriched = plan.assignments.map((a) => ({ ...a, itemName: itemNameById.get(a.itemId) }));
          const cleared = entries.filter((e) => e.equippedBorderId !== null).length;
          if (dryRun) {
            return { ...plan, assignments: enriched, cleared };
          }
          if (entries.length > 0) {
            await db.haremEntry.updateMany({
              where: { id: { in: entries.map((e) => e.id) } },
              data: { equippedBorderId: null, borderOrnamentOff: false },
            });
          }
          const entryIdByCharacter = new Map(entries.map((e) => [e.characterId, e.id]));
          const entryIdsByBorder = new Map<string, string[]>();
          for (const assignment of enriched) {
            const entryId = entryIdByCharacter.get(assignment.characterId);
            if (!entryId) continue;
            const list = entryIdsByBorder.get(assignment.itemId);
            if (list) list.push(entryId);
            else entryIdsByBorder.set(assignment.itemId, [entryId]);
          }
          for (const [borderItemId, ids] of entryIdsByBorder) {
            await db.haremEntry.updateMany({
              where: { id: { in: ids } },
              data: { equippedBorderId: borderItemId, borderOrnamentOff: false },
            });
          }
          return { ...plan, assignments: enriched, cleared };
        };

        if (dryRun) {
          const result = await runAuto(this.prisma);
          return buildResult(result, result.cleared);
        }
        const result = await withTxSpans('shop equip_borders_bulk auto tx', (inTx) =>
          this.prisma.$transaction((tx) => inTx(async () => runAuto(tx)))
        );
        return buildResult(result, result.cleared);
      }
    );
  }

  async grantItemExternal(
    userIdOrPublicId: string,
    itemId: string,
    amount: number,
    source: string,
    metadata?: Record<string, unknown>,
    options?: { convertOverflowToZinthos?: boolean; expiresInDaysOverride?: number | null }
  ) {
    return withBusinessSpan(
      'shop grant_external',
      {
        'waifu.user.id': userIdAttr(userIdOrPublicId),
        'waifu.shop.item_id': itemId,
        'waifu.shop.quantity': amount,
        'waifu.shop.source': source,
      },
      async () => {
        if (!Number.isInteger(amount) || amount < 1 || amount > 100) {
          throw new DomainError('INVALID_AMOUNT', 'A quantidade deve ser um inteiro entre 1 e 100.', 400);
        }
        const expiresInDaysOverride = options?.expiresInDaysOverride;
        if (
          expiresInDaysOverride !== undefined &&
          expiresInDaysOverride !== null &&
          (!Number.isInteger(expiresInDaysOverride) || expiresInDaysOverride < 0 || expiresInDaysOverride > 3650)
        ) {
          throw new DomainError(
            'INVALID_EXPIRY_DAYS',
            'A expiração deve ser um inteiro entre 0 e 3650 dias (0 = sem expiração).',
            400
          );
        }

        const user = await this.prisma.user.findFirst({
          where: { OR: [{ id: userIdOrPublicId }, { publicId: userIdOrPublicId }] },
          select: { id: true, publicId: true, name: true },
        });
        if (!user) {
          throw new DomainError('USER_NOT_FOUND', 'Usuário não encontrado.', 404);
        }

        const item = await this.prisma.shopItem.findUnique({ where: { id: itemId } });
        if (!item) {
          throw new DomainError('SHOP_ITEM_NOT_FOUND', 'Item da loja não encontrado.', 404);
        }

        const cleanSource = String(source || 'external_api').slice(0, 64);
        const convertOverflow = Boolean(options?.convertOverflowToZinthos);

        const result = await withTxSpans('shop grant_external tx', (inTx) =>
          this.prisma.$transaction((tx) =>
            inTx(async () => {
              await tx.userInventory.createMany({
                data: [{ userId: user.id, itemId, quantity: 0 }],
                skipDuplicates: true,
              });

              const now = new Date();
              const current = await tx.userInventory.findUnique({
                where: { userId_itemId: { userId: user.id, itemId } },
                select: { quantity: true, expiresAt: true },
              });
              const isCurrentlyExpired = Boolean(current?.expiresAt && current.expiresAt.getTime() <= now.getTime());
              const currentQty = isCurrentlyExpired ? 0 : (current?.quantity ?? 0);

              let granted = amount;
              if (item.maxOwned !== null) {
                granted = Math.max(0, Math.min(amount, item.maxOwned - currentQty));
              }
              const overflow = Math.max(0, amount - granted);
              const convertedZinthos =
                overflow > 0 && convertOverflow && item.price > 0
                  ? Math.floor(item.price * SHOP_CONSUMABLE_DEFAULTS.EXTERNAL_OVERFLOW_ZINTHOS_RATE) * overflow
                  : 0;

              let newQuantity = currentQty;
              let grantedExpiresAt: Date | null = null;
              if (granted > 0) {
                // Override explícito (admin): dias informados vencem o `expiresInDays`
                // do config; 0/null = sem expiração (limpa uma expiração anterior).
                // Sem override, mantém o comportamento atual baseado no config.
                const newExpiry =
                  expiresInDaysOverride !== undefined
                    ? expiresInDaysOverride && expiresInDaysOverride > 0
                      ? new Date(now.getTime() + expiresInDaysOverride * 24 * 60 * 60 * 1000)
                      : null
                    : this.expiryFromConfig(item.config, now);
                const updated = await tx.userInventory.update({
                  where: { userId_itemId: { userId: user.id, itemId } },
                  data: {
                    quantity: isCurrentlyExpired ? granted : { increment: granted },
                    // Novo recebimento estende a expiração do estoque para a data mais recente (ou reinicia se estava expirado).
                    ...(newExpiry
                      ? {
                          expiresAt:
                            !isCurrentlyExpired && current?.expiresAt && current.expiresAt.getTime() > newExpiry.getTime()
                              ? current.expiresAt
                              : newExpiry,
                        }
                      : expiresInDaysOverride !== undefined || isCurrentlyExpired
                        ? { expiresAt: null }
                        : {}),
                  },
                  select: { quantity: true, expiresAt: true },
                });
                newQuantity = updated.quantity;
                grantedExpiresAt = updated.expiresAt;
              }

              if (convertedZinthos > 0) {
                await tx.user.update({
                  where: { id: user.id },
                  data: { kakera: { increment: convertedZinthos } },
                });
                await tx.kakeraTransaction.create({
                  data: {
                    userId: user.id,
                    amount: convertedZinthos,
                    reason: KakeraReason.EVENT_REWARD,
                    metadata: {
                      type: 'shop_overflow_conversion',
                      source: cleanSource,
                      itemId: item.id,
                      itemName: item.name,
                      overflow,
                      unitPrice: item.price,
                      conversionRate: SHOP_CONSUMABLE_DEFAULTS.EXTERNAL_OVERFLOW_ZINTHOS_RATE,
                    } as Prisma.InputJsonValue,
                  },
                });
              }

              if (granted > 0 || convertedZinthos > 0) {
                await tx.shopAuditEvent.create({
                  data: {
                    userId: user.id,
                    itemId: item.id,
                    action: ShopAuditAction.GRANT,
                    quantity: granted,
                    kakeraCost: 0,
                    source: cleanSource,
                    metadata: {
                      itemName: item.name,
                      category: item.category,
                      ...(overflow > 0 ? { overflow, convertedZinthos } : {}),
                      ...(expiresInDaysOverride !== undefined ? { expiresInDays: expiresInDaysOverride, expiresAt: grantedExpiresAt?.toISOString() ?? null } : {}),
                      ...(metadata || {}),
                    } as Prisma.InputJsonValue,
                  },
                });
              }

              return {
                granted,
                overflow,
                convertedZinthos,
                alreadyOwned: granted === 0,
                newQuantity,
                expiresAt: grantedExpiresAt?.toISOString() ?? null,
                expiresInDays: expiresInDaysOverride !== undefined ? expiresInDaysOverride : null,
              };
            })
          )
        );

        if (result.convertedZinthos > 0) {
          setAttrs({
            'waifu.shop.overflow': result.overflow,
            'waifu.shop.converted_zinthos': result.convertedZinthos,
          });
        }

        return {
          userId: user.id,
          itemId: item.id,
          itemName: item.name,
          category: item.category,
          maxOwned: item.maxOwned,
          itemPrice: item.price,
          source: cleanSource,
          ...result,
        };
      }
    );
  }
}
