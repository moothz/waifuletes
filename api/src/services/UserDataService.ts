import type { Prisma, PrismaClient } from '@prisma/client';
import { DomainError } from '../errors/DomainError.js';
import { withBusinessSpan, setAttrs, userIdAttr } from '../telemetry.js';

type Tx = Prisma.TransactionClient;

export interface EraseResult {
  erased: boolean;
  freedMarriages: number;
  kakera: number;
}

export interface DeleteAccountResult {
  deleted: boolean;
  freedMarriages: number;
  kakera: number;
  publicId?: string;
}

export interface MoveResult {
  moved: boolean;
  replaced: boolean;
  freedMarriages: number;
  kakeraRemoved: number;
}

export class UserDataService {
  constructor(private readonly prisma: PrismaClient) {}

  async erase(userId: string): Promise<EraseResult> {
    return withBusinessSpan('user erase', { 'waifu.user.id': userIdAttr(userId) }, async (span) => {
      const result = await this.prisma.$transaction((tx) => this.eraseIn(tx, userId));
      setAttrs({ 'waifu.user.erased': result.erased, 'waifu.user.freed_marriages': result.freedMarriages }, span);
      return result;
    });
  }

  async move(from: string, to: string): Promise<MoveResult> {
    if (!from || !to || from === to) {
      throw new DomainError('INVALID_MOVE', 'Origem e destino precisam ser usuários diferentes.', 400);
    }
    return withBusinessSpan('user move', { 'waifu.user.id': userIdAttr(to) }, async (span) => {
      const result = await this.prisma.$transaction(async (tx) => {
        const source = await tx.user.findUnique({ where: { id: from }, select: { id: true } });
        if (!source) return { moved: false, replaced: false, freedMarriages: 0, kakeraRemoved: 0 };
        const target = await this.eraseIn(tx, to);
        await tx.user.update({ where: { id: from }, data: { id: to, platform: 'WHATSAPP' } });
        await tx.groupAdmin.updateMany({ where: { userId: from }, data: { userId: to } });
        return { moved: true, replaced: target.erased, freedMarriages: target.freedMarriages, kakeraRemoved: target.kakera };
      });
      setAttrs(
        {
          'waifu.user.moved': result.moved,
          'waifu.user.replaced': result.replaced,
          'waifu.user.freed_marriages': result.freedMarriages,
        },
        span
      );
      return result;
    });
  }

  async deleteAccount(userId: string, source: 'self' | 'admin' = 'self'): Promise<DeleteAccountResult> {
    return withBusinessSpan('user delete account', { 'waifu.user.id': userIdAttr(userId) }, async (span) => {
      const result = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { id: true, publicId: true, name: true, haremName: true, kakera: true, harem: { select: { characterId: true } } },
        });
        if (!user) return { deleted: false, freedMarriages: 0, kakera: 0 };
        const characterIds = user.harem.map((h) => h.characterId);
        if (characterIds.length > 0) {
          await tx.$executeRaw`
            UPDATE characters
            SET "claimCount" = GREATEST(0, "claimCount" - 1)
            WHERE id = ANY(${characterIds})
          `;
        }
        if (typeof tx.accountDeletion?.create === 'function') {
          await tx.accountDeletion.create({
            data: {
              userId,
              publicId: user.publicId,
              name: user.name,
              haremName: user.haremName ?? null,
              kakera: user.kakera,
              freedMarriages: characterIds.length,
              characterIds: characterIds.length > 0 ? characterIds : undefined,
              source,
            },
          });
        }
        await tx.groupAdmin.deleteMany({ where: { userId } });
        await tx.user.delete({ where: { id: userId } });
        return { deleted: true, freedMarriages: characterIds.length, kakera: user.kakera, publicId: user.publicId };
      });
      setAttrs({ 'waifu.user.deleted': result.deleted, 'waifu.user.freed_marriages': result.freedMarriages }, span);
      return result;
    });
  }

  private async eraseIn(tx: Tx, userId: string): Promise<EraseResult> {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, kakera: true, harem: { select: { characterId: true } } },
    });
    await tx.groupAdmin.deleteMany({ where: { userId } });
    if (!user) return { erased: false, freedMarriages: 0, kakera: 0 };
    const characterIds = user.harem.map((h) => h.characterId);
    if (characterIds.length > 0) {
      await tx.$executeRaw`
        UPDATE characters
        SET "claimCount" = GREATEST(0, "claimCount" - 1)
        WHERE id = ANY(${characterIds})
      `;
    }
    await tx.user.delete({ where: { id: userId } });
    return { erased: true, freedMarriages: characterIds.length, kakera: user.kakera };
  }
}
