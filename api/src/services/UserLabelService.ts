import { PrismaClient } from '@prisma/client';
import { DomainError } from '../errors/DomainError.js';
import { setAttrs, setOutcome, userIdAttr, withBusinessSpan } from '../telemetry.js';

export const LABEL_LIMITS = {
  maxLabels: 20,
  maxNameLength: 15,
  maxSearchResults: 10,
} as const;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface LabelDto {
  id: string;
  name: string;
  color: string;
  canViewPrivateHarem: boolean;
  createdAt: Date;
}

export interface LabelAssignmentDto {
  labelId: string;
  targetPublicId: string;
  targetName: string;
  targetHaremCount: number;
  label: LabelDto;
}

/**
 * Etiquetas do jogador: até 20 etiquetas próprias (nome + cor) aplicadas a
 * outros jogadores como uma "coleção". Quem aplica vê a etiqueta; o alvo não.
 * No máximo 1 etiqueta por jogador alvo (reaplicar substitui a anterior).
 */
export class UserLabelService {
  constructor(private prisma: PrismaClient) {}

  async list(ownerId: string): Promise<{ labels: LabelDto[]; assignments: LabelAssignmentDto[] }> {
    return withBusinessSpan('labels list', { 'waifu.user.id': userIdAttr(ownerId) }, async (span) => {
      const [labels, assignments] = await Promise.all([
        this.prisma.userLabel.findMany({
          where: { userId: ownerId },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.userLabelAssignment.findMany({
          where: { ownerUserId: ownerId },
          orderBy: { createdAt: 'desc' },
          include: {
            label: true,
            target: {
              select: {
                publicId: true,
                name: true,
                _count: { select: { harem: true } },
              },
            },
          },
        }),
      ]);
      setAttrs({ 'waifu.labels.count': labels.length, 'waifu.labels.assignments': assignments.length }, span);
      setOutcome('ok', undefined, span);
      return {
        labels: labels.map((l) => ({ id: l.id, name: l.name, color: l.color, canViewPrivateHarem: Boolean(l.canViewPrivateHarem), createdAt: l.createdAt })),
        assignments: assignments.map((a) => ({
          labelId: a.labelId,
          targetPublicId: a.target.publicId,
          targetName: a.target.name,
          targetHaremCount: a.target._count.harem,
          label: { id: a.label.id, name: a.label.name, color: a.label.color, canViewPrivateHarem: Boolean(a.label.canViewPrivateHarem), createdAt: a.label.createdAt },
        })),
      };
    });
  }

  async create(ownerId: string, rawName: string, rawColor: string): Promise<LabelDto> {
    return withBusinessSpan('labels create', { 'waifu.user.id': userIdAttr(ownerId) }, async (span) => {
      const name = this.normalizeName(rawName);
      const color = this.normalizeColor(rawColor);

      const count = await this.prisma.userLabel.count({ where: { userId: ownerId } });
      if (count >= LABEL_LIMITS.maxLabels) {
        setOutcome('rejected', 'label_limit', span);
        throw new DomainError('LABEL_LIMIT_REACHED', `Você pode ter no máximo ${LABEL_LIMITS.maxLabels} etiquetas.`, 409);
      }

      const duplicate = await this.prisma.userLabel.findFirst({ where: { userId: ownerId, name } });
      if (duplicate) {
        setOutcome('rejected', 'label_duplicate_name', span);
        throw new DomainError('LABEL_NAME_TAKEN', 'Você já tem uma etiqueta com esse nome.', 409);
      }

      const label = await this.prisma.userLabel.create({ data: { userId: ownerId, name, color } });
      setOutcome('ok', undefined, span);
      return { id: label.id, name: label.name, color: label.color, canViewPrivateHarem: Boolean(label.canViewPrivateHarem), createdAt: label.createdAt };
    });
  }

  async update(ownerId: string, labelId: string, rawName?: string, rawColor?: string, canViewPrivateHarem?: boolean): Promise<LabelDto> {
    return withBusinessSpan('labels update', { 'waifu.user.id': userIdAttr(ownerId) }, async (span) => {
      const label = await this.prisma.userLabel.findFirst({ where: { id: labelId, userId: ownerId } });
      if (!label) {
        setOutcome('rejected', 'label_not_found', span);
        throw new DomainError('LABEL_NOT_FOUND', 'Etiqueta não encontrada.', 404);
      }

      const data: { name?: string; color?: string; canViewPrivateHarem?: boolean } = {};
      if (rawName !== undefined) data.name = this.normalizeName(rawName);
      if (rawColor !== undefined) data.color = this.normalizeColor(rawColor);
      if (canViewPrivateHarem !== undefined) data.canViewPrivateHarem = Boolean(canViewPrivateHarem);

      if (data.name && data.name !== label.name) {
        const duplicate = await this.prisma.userLabel.findFirst({
          where: { userId: ownerId, name: data.name, id: { not: label.id } },
        });
        if (duplicate) {
          setOutcome('rejected', 'label_duplicate_name', span);
          throw new DomainError('LABEL_NAME_TAKEN', 'Você já tem uma etiqueta com esse nome.', 409);
        }
      }

      const updated = await this.prisma.userLabel.update({ where: { id: label.id }, data });
      setOutcome('ok', undefined, span);
      return { id: updated.id, name: updated.name, color: updated.color, canViewPrivateHarem: Boolean(updated.canViewPrivateHarem), createdAt: updated.createdAt };
    });
  }

  async remove(ownerId: string, labelId: string): Promise<void> {
    return withBusinessSpan('labels remove', { 'waifu.user.id': userIdAttr(ownerId) }, async (span) => {
      const label = await this.prisma.userLabel.findFirst({ where: { id: labelId, userId: ownerId } });
      if (!label) {
        setOutcome('rejected', 'label_not_found', span);
        throw new DomainError('LABEL_NOT_FOUND', 'Etiqueta não encontrada.', 404);
      }
      // As atribuições caem em cascata (FK onDelete: Cascade)
      await this.prisma.userLabel.delete({ where: { id: label.id } });
      setOutcome('ok', undefined, span);
    });
  }

  async assign(ownerId: string, targetPublicId: string, labelId: string): Promise<LabelAssignmentDto> {
    return withBusinessSpan('labels assign', { 'waifu.user.id': userIdAttr(ownerId) }, async (span) => {
      const [label, target] = await Promise.all([
        this.prisma.userLabel.findFirst({ where: { id: labelId, userId: ownerId } }),
        this.prisma.user.findUnique({
          where: { publicId: targetPublicId },
          select: {
            id: true,
            publicId: true,
            name: true,
            _count: { select: { harem: true } },
          },
        }),
      ]);
      if (!label) {
        setOutcome('rejected', 'label_not_found', span);
        throw new DomainError('LABEL_NOT_FOUND', 'Etiqueta não encontrada.', 404);
      }
      if (!target) {
        setOutcome('rejected', 'label_target_not_found', span);
        throw new DomainError('USER_NOT_FOUND', 'Jogador não encontrado.', 404);
      }

      // 1 etiqueta por jogador alvo: reaplicar substitui a etiqueta anterior
      const assignment = await this.prisma.userLabelAssignment.upsert({
        where: { ownerUserId_targetUserId: { ownerUserId: ownerId, targetUserId: target.id } },
        create: { ownerUserId: ownerId, targetUserId: target.id, labelId: label.id },
        update: { labelId: label.id },
        include: { label: true },
      });

      setOutcome('ok', undefined, span);
      return {
        labelId: assignment.labelId,
        targetPublicId: target.publicId,
        targetName: target.name,
        targetHaremCount: target._count.harem,
        label: { id: label.id, name: label.name, color: label.color, canViewPrivateHarem: Boolean(label.canViewPrivateHarem), createdAt: label.createdAt },
      };
    });
  }

  /**
   * True se o dono aplicou a `viewerId` uma etiqueta com o acesso
   * compartilhado ligado (olho on). É o único caminho além do dono para
   * ver harém geral e coleções privadas.
   */
  async hasSharedHaremAccess(ownerId: string, viewerId: string): Promise<boolean> {
    if (!ownerId || !viewerId || ownerId === viewerId) return false;
    const count = await this.prisma.userLabelAssignment.count({
      where: {
        ownerUserId: ownerId,
        targetUserId: viewerId,
        label: { canViewPrivateHarem: true },
      },
    });
    return count > 0;
  }

  async unassign(ownerId: string, targetPublicId: string): Promise<void> {
    return withBusinessSpan('labels unassign', { 'waifu.user.id': userIdAttr(ownerId) }, async (span) => {
      const target = await this.prisma.user.findUnique({
        where: { publicId: targetPublicId },
        select: { id: true },
      });
      if (!target) {
        setOutcome('rejected', 'label_target_not_found', span);
        throw new DomainError('USER_NOT_FOUND', 'Jogador não encontrado.', 404);
      }
      await this.prisma.userLabelAssignment.deleteMany({
        where: { ownerUserId: ownerId, targetUserId: target.id },
      });
      setOutcome('ok', undefined, span);
    });
  }

  /**
   * Busca jogadores por nome para a atribuição de etiquetas.
   * Expõe apenas publicId e nome (mesmo recorte PII do resto da web).
   */
  async searchUsers(ownerId: string, query: string): Promise<{ publicId: string; name: string; haremCount: number }[]> {
    return withBusinessSpan('labels search-users', { 'waifu.user.id': userIdAttr(ownerId) }, async (span) => {
      const q = query.trim();
      if (!q) return [];
      const users = await this.prisma.user.findMany({
        where: { name: { contains: q, mode: 'insensitive' } },
        select: {
          publicId: true,
          name: true,
          _count: { select: { harem: true } },
        },
        orderBy: { name: 'asc' },
        take: LABEL_LIMITS.maxSearchResults,
      });
      setAttrs({ 'waifu.labels.search_results': users.length }, span);
      setOutcome('ok', undefined, span);
      return users.map((u) => ({
        publicId: u.publicId,
        name: u.name,
        haremCount: u._count.harem,
      }));
    });
  }

  private normalizeName(raw: string): string {
    const name = String(raw ?? '').trim();
    if (!name) {
      throw new DomainError('LABEL_NAME_REQUIRED', 'A etiqueta precisa de um nome.');
    }
    if (name.length > LABEL_LIMITS.maxNameLength) {
      throw new DomainError('LABEL_NAME_TOO_LONG', `O nome da etiqueta pode ter no máximo ${LABEL_LIMITS.maxNameLength} caracteres.`);
    }
    return name;
  }

  private normalizeColor(raw: string): string {
    const color = String(raw ?? '').trim();
    if (!COLOR_RE.test(color)) {
      throw new DomainError('LABEL_COLOR_INVALID', 'Cor inválida. Use o formato hexadecimal, ex.: #22c55e.');
    }
    return color.toLowerCase();
  }
}