import { describe, it, expect } from 'vitest';
import {
  normalizeTranscendPhrase,
  transcendRequiredPhrase,
  transcendConfirmationMatches,
} from '../src/utils/transcendPhrase.js';

describe('👑 Validação da frase de confirmação da transcendência', () => {
  const name = 'Épica Transcendente';

  it('monta a frase exigida com o nome do personagem', () => {
    expect(transcendRequiredPhrase(name)).toBe(
      'Cederei o slot mítico para que Épica Transcendente transcenda!'
    );
  });

  it('aceita a frase exata', () => {
    expect(
      transcendConfirmationMatches(name, 'Cederei o slot mítico para que Épica Transcendente transcenda!')
    ).toBe(true);
  });

  it('aceita caixa diferente (case-insensitive)', () => {
    expect(
      transcendConfirmationMatches(name, 'cederei o slot mítico para que épica transcendente transcenda!')
    ).toBe(true);
  });

  it('aceita "miticio" sem acento', () => {
    expect(
      transcendConfirmationMatches(name, 'Cederei o slot miticio para que Épica Transcendente transcenda!')
    ).toBe(true);
  });

  it('tolera espaços repetidos e nas pontas', () => {
    expect(
      transcendConfirmationMatches(
        name,
        '  Cederei  o slot   mítico para que Épica Transcendente transcenda! '
      )
    ).toBe(true);
  });

  it('rejeita frase errada', () => {
    expect(transcendConfirmationMatches(name, 'cederei o slot para a épica')).toBe(false);
  });

  it('rejeita frase de outro personagem', () => {
    expect(
      transcendConfirmationMatches(name, 'Cederei o slot mítico para que Outra Personagem transcenda!')
    ).toBe(false);
  });

  it('rejeita frase com nome parcial parecido', () => {
    expect(transcendConfirmationMatches(name, 'Cederei o slot mítico para que Épica transcenda!')).toBe(false);
  });

  it('normaliza sem acentos e colapsa espaços', () => {
    expect(normalizeTranscendPhrase('  ÁÉÍ  óúç  ')).toBe('aei ouc');
  });

  it('não quebra com entrada vazia ou nula', () => {
    expect(normalizeTranscendPhrase('')).toBe('');
    expect(normalizeTranscendPhrase(undefined as unknown as string)).toBe('');
    expect(transcendConfirmationMatches(name, '')).toBe(false);
  });
});