/**
 * Chamada de Outrora — buff pós-reset da Season 0 para a Season 1.
 *
 * Nos primeiros `fullDays` dias após o início, o pico vale inteiro
 * (default +1500% = 16x de peso). Nos `decayDays` seguintes, o bônus
 * decai linearmente até 0%. Sem data de início válida, o buff está
 * desligado — a Season 1 ainda não começou e o snapshot da Season 0
 * (que alimenta a lista de personagens elegíveis) é gravado na virada.
 */
export interface ChamadaOutroraOptions {
  /** ISO 8601 do início da janela (ex.: data da virada de temporada). Vazio = desligado. */
  startIso: string;
  /** Pico em % sobre o peso base (1500 = +1500% = 16x). */
  peakPercent: number;
  /** Dias com o pico cheio. */
  fullDays: number;
  /** Dias de decaimento linear após o pico até 0%. */
  decayDays: number;
  now?: number;
}

export interface ChamadaOutroraState {
  active: boolean;
  /** % atual sobre o peso base (0 quando inativo). */
  percent: number;
  /** Multiplicador de peso: 1 + percent/100 (1.0 quando inativo). */
  multiplier: number;
  /** Dias decorridos desde o início (0 quando inativo/sem início). */
  elapsedDays: number;
  /** Dias restantes até zerar (0 quando inativo). */
  daysRemaining: number;
  /** Timestamp ms de expiração, ou null quando desligado. */
  endsAt: number | null;
}

const DAY_MS = 86_400_000;

export function getChamadaOutroraState(options: ChamadaOutroraOptions): ChamadaOutroraState {
  const inactive: ChamadaOutroraState = {
    active: false,
    percent: 0,
    multiplier: 1,
    elapsedDays: 0,
    daysRemaining: 0,
    endsAt: null,
  };

  const start = options.startIso ? Date.parse(options.startIso) : NaN;
  if (!Number.isFinite(start) || start <= 0) return inactive;

  const peakPercent = Math.max(0, options.peakPercent || 0);
  const fullDays = Math.max(0, options.fullDays || 0);
  const decayDays = Math.max(0, options.decayDays || 0);
  if (peakPercent <= 0 || fullDays + decayDays <= 0) return inactive;

  const now = options.now ?? Date.now();
  if (now < start) return inactive;

  const elapsedDays = (now - start) / DAY_MS;
  const totalDays = fullDays + decayDays;
  if (elapsedDays >= totalDays) return inactive;

  let percent: number;
  if (elapsedDays < fullDays) {
    percent = peakPercent;
  } else if (decayDays > 0) {
    const intoDecay = elapsedDays - fullDays;
    percent = peakPercent * (1 - intoDecay / decayDays);
  } else {
    percent = 0;
  }
  percent = Math.max(0, Math.round(percent * 100) / 100);

  return {
    active: percent > 0,
    percent,
    multiplier: 1 + percent / 100,
    elapsedDays: Math.floor(elapsedDays),
    daysRemaining: Math.max(0, Math.ceil(totalDays - elapsedDays)),
    endsAt: start + totalDays * DAY_MS,
  };
}

/** Aplica o buff a um peso base; sem buff ativo, devolve o peso intacto. */
export function applyChamadaOutroraWeight(baseWeight: number, state: ChamadaOutroraState): number {
  if (!state.active || state.multiplier <= 1) return baseWeight;
  return Math.max(1, Math.round(baseWeight * state.multiplier));
}
