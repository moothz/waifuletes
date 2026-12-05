/**
 * Validação da frase de confirmação da transcendência (slot mítico → rank lendário).
 * A comparação é case-insensitive e ignora acentos: "mítico" e "miticio" são aceitos,
 * assim como qualquer variação de maiúsculas/minúsculas e espaços repetidos.
 */

/** Normaliza para comparação: minúsculas, sem acentos e com espaços colapsados. */
export function normalizeTranscendPhrase(s: string): string {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A frase que o usuário deve digitar exatamente (case-insensitive) para transcender. */
export function transcendRequiredPhrase(characterName: string): string {
  return `Cederei o slot mítico para que ${characterName} transcenda!`;
}

/**
 * A frase digitada corresponde à exigida para o personagem? Além da grafia correta
 * ("mítico"), aceita também "miticio" sem acento - a variante já circulou em comunicado.
 */
export function transcendConfirmationMatches(characterName: string, typed: string): boolean {
  const normalized = normalizeTranscendPhrase(typed);
  const canonical = normalizeTranscendPhrase(transcendRequiredPhrase(characterName));
  const withoutAccentVariant = canonical.replace('mitico', 'miticio');
  return normalized === canonical || normalized === withoutAccentVariant;
}