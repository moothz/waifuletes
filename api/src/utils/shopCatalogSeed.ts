import { Prisma, PrismaClient, Rarity, ShopItemCategory } from '@prisma/client';

export type ShopBackgroundType = 'solid' | 'gradient' | 'textured' | 'animated';
export type ShopBorderStyle = 'solid' | 'dashed' | 'dotted' | 'double' | 'groove';
export type ShopBorderColorMode = 'solid' | 'gradient' | 'animated_gradient';
export type ShopBorderGlowMode = 'none' | 'static' | 'pulse';
export type ShopConsumableEffect = 'ADD_ROLLS' | 'RESET_CLAIM_COOLDOWNS' | 'UPGRADE_RARITY' | 'ADD_KEY';
export type ShopDonorTier = 1 | 2 | 3;
export type ShopBorderOrnament = 'none' | 'studs' | 'gems' | 'sparkles' | 'coins' | 'filigree';

export interface ShopBorderSides {
  top: ShopBorderStyle;
  right: ShopBorderStyle;
  bottom: ShopBorderStyle;
  left: ShopBorderStyle;
}

export interface ShopBackgroundConfig {
  bgType: ShopBackgroundType;
  cssClass: string;
  previewLight: string;
  previewDark: string;
  accentColor: string;
  /** Itens exclusivos de doação: não à venda, não negociáveis nos classificados. */
  donationOnly?: boolean;
  /** Nível de complexidade/enfeite (1 simples, 2 elaborada, 3 joia rara). */
  tier?: ShopDonorTier;
}

export interface ShopBorderConfig {
  palette: string;
  paletteLabel: string;
  borderStyle: ShopBorderStyle;
  colorMode: ShopBorderColorMode;
  borderColor: string;
  borderColor2: string;
  glowMode: ShopBorderGlowMode;
  glowColor: string;
  /** Itens exclusivos de doação: não à venda, não negociáveis nos classificados. */
  donationOnly?: boolean;
  tier?: ShopDonorTier;
  /** Quando true, cada lado pode ter estilo (e cor) próprios em vez de um estilo único. */
  perSide?: boolean;
  sides?: ShopBorderSides;
  sideColors?: Partial<Record<'top' | 'right' | 'bottom' | 'left', string>>;
  ornament?: ShopBorderOrnament;
}

export interface ShopConsumableConfig {
  effect: ShopConsumableEffect;
  rollsAmount?: number;
  fromRarity?: Rarity;
  toRarity?: Rarity;
  /** Dias de validade do estoque a partir do recebimento (null/ausente = não expira). */
  expiresInDays?: number;
  /** Oculto: não aparece na loja nem pode ser comprado (concessão externa/evento apenas). */
  hidden?: boolean;
}

export interface SeedShopItem {
  id: string;
  name: string;
  description: string;
  category: ShopItemCategory;
  price: number;
  weeklyLimit: number | null;
  maxOwned: number | null;
  cooldownSeconds: number | null;
  imageUrl: string | null;
  config: ShopBackgroundConfig | ShopBorderConfig | ShopConsumableConfig;
  sortOrder: number;
  isActive: boolean;
}

export const SHOP_BACKGROUND_PRICES: Record<ShopBackgroundType, number> = {
  solid: 100_000,
  gradient: 300_000,
  textured: 1_000_000,
  animated: 5_000_000,
};

export const SHOP_BORDER_STYLE_PRICES: Record<ShopBorderStyle, number> = {
  solid: 10_000,
  dashed: 25_000,
  dotted: 25_000,
  double: 25_000,
  groove: 25_000,
};

export const SHOP_BORDER_COLOR_PRICES: Record<ShopBorderColorMode, number> = {
  solid: 15_000,
  gradient: 25_000,
  animated_gradient: 50_000,
};

export const SHOP_BORDER_GLOW_PRICES: Record<ShopBorderGlowMode, number> = {
  none: 0,
  static: 10_000,
  pulse: 50_000,
};

/**
 * Preços de REFERÊNCIA dos itens de doação (nunca são cobrados — a compra é
 * bloqueada). Usados apenas para conversão de overflow em Zinthos ao conceder
 * um item de doação que o usuário já possui (grantItemExternal).
 */
export const SHOP_DONOR_REFERENCE_PRICES = {
  BACKGROUND_TIER1: 1_000_000,
  BACKGROUND_TIER2: 2_500_000,
  BACKGROUND_TIER3: 5_000_000,
  BORDER_TIER1: 250_000,
  BORDER_TIER2: 500_000,
  BORDER_TIER3: 1_000_000,
} as const;

export const DONOR_TIER_LABELS: Record<ShopDonorTier, string> = {
  1: 'Nv. 1 — Simples',
  2: 'Nv. 2 — Elaborada',
  3: 'Nv. 3 — Joia Rara',
};

/** Paletas exclusivas dos itens de doação (tema dinheiro/diamantes/joias). */
export const DONOR_BORDER_PALETTES = {
  don_gold: { label: 'Ouro Lingote', borderColor: '#f59e0b', borderColor2: '#fbbf24', glowColor: '#fde047' },
  don_diamond: { label: 'Diamante Gelo', borderColor: '#38bdf8', borderColor2: '#a5f3fc', glowColor: '#e0f2fe' },
  don_jewel: { label: 'Cofre de Joias', borderColor: '#e11d48', borderColor2: '#10b981', glowColor: '#fb7185' },
  don_money: { label: 'Verde Cédula', borderColor: '#16a34a', borderColor2: '#a3e635', glowColor: '#4ade80' },
} as const;

/** True quando o config do item marca-o como exclusivo de doação. */
export function isDonationOnlyConfig(config: unknown): boolean {
  return Boolean(
    config && typeof config === 'object' && (config as Record<string, unknown>).donationOnly === true
  );
}

/** True quando o config do item é `hidden` (oculto da loja; só concessão externa). */
export function isHiddenConfig(config: unknown): boolean {
  return Boolean(config && typeof config === 'object' && (config as Record<string, unknown>).hidden === true);
}

export const SHOP_CONSUMABLE_DEFAULTS = {
  DICE_PACK_PRICE: 100_000,
  DICE_PACK_WEEKLY_LIMIT: 10,
  DICE_PACK_MAX_OWNED: 50,
  DICE_PACK_ROLLS: 9,
  SANDS_OF_TIME_PRICE: 500_000,
  SANDS_OF_TIME_WEEKLY_LIMIT: 2,
  SANDS_OF_TIME_MAX_OWNED: 10,
  MEDAL_BRONZE_PRICE: 1_000_000,
  MEDAL_BRONZE_WEEKLY_LIMIT: 1,
  MEDAL_SILVER_PRICE: 3_000_000,
  MEDAL_SILVER_WEEKLY_LIMIT: 1,
  MEDAL_GOLD_PRICE: 10_000_000,
  MEDAL_GOLD_WEEKLY_LIMIT: 1,
  TROPHY_GOLD_PRICE: 30_000_000,
  TROPHY_GOLD_WEEKLY_LIMIT: 1,
  EXTERNAL_OVERFLOW_ZINTHOS_RATE: 0.5,
  EGIDE_DO_PARAISO_EXPIRES_IN_DAYS: 30,
} as const;

export const ALLOWED_BORDER_STYLES: readonly ShopBorderStyle[] = [
  'solid',
  'dashed',
  'dotted',
  'double',
  'groove',
];

const BORDER_PALETTES = [
  {
    key: 'gold',
    label: 'Ouro Solar',
    borderColor: '#eab308',
    borderColor2: '#f97316',
    glowColor: '#facc15',
  },
  {
    key: 'sakura',
    label: 'Rosa Sakura',
    borderColor: '#ec4899',
    borderColor2: '#f43f5e',
    glowColor: '#f472b6',
  },
  {
    key: 'amethyst',
    label: 'Ametista Arcana',
    borderColor: '#a855f7',
    borderColor2: '#6366f1',
    glowColor: '#c084fc',
  },
  {
    key: 'cyan',
    label: 'Ciano Astral',
    borderColor: '#06b6d4',
    borderColor2: '#2563eb',
    glowColor: '#22d3ee',
  },
  {
    key: 'crimson',
    label: 'Rubi Carmesim',
    borderColor: '#ef4444',
    borderColor2: '#b91c1c',
    glowColor: '#f87171',
  },
] as const;

const BORDER_STYLE_LABELS: Record<ShopBorderStyle, string> = {
  solid: 'Sólida',
  dashed: 'Tracejada',
  dotted: 'Pontilhada',
  double: 'Dupla',
  groove: 'Entalhada',
};

const BORDER_COLOR_LABELS: Record<ShopBorderColorMode, string> = {
  solid: 'Cor Única',
  gradient: 'Gradiente',
  animated_gradient: 'Gradiente Animado',
};

const BORDER_GLOW_LABELS: Record<ShopBorderGlowMode, string> = {
  none: 'Sem Brilho',
  static: 'Brilho Estático',
  pulse: 'Brilho Pulsante',
};

function buildBackgroundItems(): SeedShopItem[] {
  const defs: Array<{
    id: string;
    name: string;
    description: string;
    bgType: ShopBackgroundType;
    previewLight: string;
    previewDark: string;
    accentColor: string;
  }> = [
    // 5 Sólidos (100k)
    {
      id: 'bg_solid_sakura',
      name: 'Pétala de Sakura',
      description: 'Fundo sólido suave em tons de cerejeira (claro) e ameixa profundo (escuro).',
      bgType: 'solid',
      previewLight: '#fdf2f8',
      previewDark: '#2b1322',
      accentColor: '#ec4899',
    },
    {
      id: 'bg_solid_mint',
      name: 'Brisa de Jade',
      description: 'Fundo sólido refrescante em verde-menta (claro) e esmeralda noturno (escuro).',
      bgType: 'solid',
      previewLight: '#ecfdf5',
      previewDark: '#0f2922',
      accentColor: '#10b981',
    },
    {
      id: 'bg_solid_azure',
      name: 'Céu de Verão',
      description: 'Fundo sólido sereno em azul celeste (claro) e azul meia-noite (escuro).',
      bgType: 'solid',
      previewLight: '#eff6ff',
      previewDark: '#101d36',
      accentColor: '#3b82f6',
    },
    {
      id: 'bg_solid_amber',
      name: 'Pergaminho Real',
      description: 'Fundo sólido quente em marfim dourado (claro) e ônix âmbar (escuro).',
      bgType: 'solid',
      previewLight: '#fffbeb',
      previewDark: '#261d10',
      accentColor: '#f59e0b',
    },
    {
      id: 'bg_solid_lavender',
      name: 'Névoa de Glicínia',
      description: 'Fundo sólido místico em lavanda suave (claro) e violeta abissal (escuro).',
      bgType: 'solid',
      previewLight: '#f5f3ff',
      previewDark: '#1e1433',
      accentColor: '#8b5cf6',
    },

    // 5 Gradientes (300k)
    {
      id: 'bg_grad_kyoto',
      name: 'Crepúsculo de Kyoto',
      description: 'Gradiente poético pêssego-lavanda no modo claro e índigo-magenta no modo escuro.',
      bgType: 'gradient',
      previewLight: 'linear-gradient(135deg, #ffedd5 0%, #fce7f3 50%, #ede9fe 100%)',
      previewDark: 'linear-gradient(135deg, #2a1230 0%, #1e1b4b 55%, #3b0d2c 100%)',
      accentColor: '#ec4899',
    },
    {
      id: 'bg_grad_aurora',
      name: 'Aurora Boreal',
      description: 'Gradiente luminoso de água-marinha e céu polar adaptado para claro e escuro.',
      bgType: 'gradient',
      previewLight: 'linear-gradient(135deg, #cffafe 0%, #d1fae5 50%, #e0e7ff 100%)',
      previewDark: 'linear-gradient(135deg, #0b2434 0%, #0d332c 50%, #1b1e42 100%)',
      accentColor: '#06b6d4',
    },
    {
      id: 'bg_grad_solaris',
      name: 'Alvorada Dourada',
      description: 'Gradiente imperial de marfim solar e coral suave com variante noturna em vinho e ouro.',
      bgType: 'gradient',
      previewLight: 'linear-gradient(135deg, #fef9c3 0%, #ffedd5 55%, #fee2e2 100%)',
      previewDark: 'linear-gradient(135deg, #33220b 0%, #3b1712 55%, #24101f 100%)',
      accentColor: '#eab308',
    },
    {
      id: 'bg_grad_oceanic',
      name: 'Maré de Safira',
      description: 'Gradiente marítimo cristalino no tema claro e oceano profundo no tema escuro.',
      bgType: 'gradient',
      previewLight: 'linear-gradient(135deg, #e0f2fe 0%, #bae6fd 50%, #ccfbf1 100%)',
      previewDark: 'linear-gradient(135deg, #0c192c 0%, #0e2d42 50%, #0b2c2d 100%)',
      accentColor: '#0284c7',
    },
    {
      id: 'bg_grad_rosewood',
      name: 'Jardim de Rosas',
      description: 'Gradiente elegante quartzo-champanhe (claro) e carmesim-ameixa (escuro).',
      bgType: 'gradient',
      previewLight: 'linear-gradient(135deg, #ffe4e6 0%, #fdf2f8 50%, #fef3c7 100%)',
      previewDark: 'linear-gradient(135deg, #36101b 0%, #271226 50%, #2e1d10 100%)',
      accentColor: '#f43f5e',
    },

    // 5 Texturizados CSS (1M)
    {
      id: 'bg_tex_seigaiha',
      name: 'Ondas de Seigaiha',
      description: 'Padrão japonês clássico de arcos concêntricos em CSS puro (claro e escuro).',
      bgType: 'textured',
      previewLight: '#e0f2fe',
      previewDark: '#102033',
      accentColor: '#0284c7',
    },
    {
      id: 'bg_tex_dotmatrix',
      name: 'Grade Retrô Arcade',
      description: 'Textura pontilhada retrô estilo fliperama com contraste suave nos dois temas.',
      bgType: 'textured',
      previewLight: '#f3e8ff',
      previewDark: '#1c122e',
      accentColor: '#a855f7',
    },
    {
      id: 'bg_tex_damask',
      name: 'Losangos Imperiais',
      description: 'Trama geométrica real de losangos cruzados com acabamento dourado.',
      bgType: 'textured',
      previewLight: '#fef3c7',
      previewDark: '#231b0e',
      accentColor: '#d97706',
    },
    {
      id: 'bg_tex_tatami',
      name: 'Trama de Washi & Linho',
      description: 'Textura artesanal cruzada inspirada em papel washi tradicional.',
      bgType: 'textured',
      previewLight: '#f0fdf4',
      previewDark: '#11241a',
      accentColor: '#16a34a',
    },
    {
      id: 'bg_tex_starlight',
      name: 'Constelação Estática',
      description: 'Campo celeste pontilhado com grade astrolábio geométrica em CSS puro.',
      bgType: 'textured',
      previewLight: '#eef2ff',
      previewDark: '#0f1329',
      accentColor: '#6366f1',
    },

    // 5 Animados CSS (5M)
    {
      id: 'bg_anim_nebula',
      name: 'Nebulosa Astral',
      description: 'Fundo animado com fluxo cósmico multicolorido em movimento contínuo.',
      bgType: 'animated',
      previewLight: 'linear-gradient(125deg, #ede9fe, #fce7f3, #cffafe, #e0e7ff)',
      previewDark: 'linear-gradient(125deg, #1b0f36, #361030, #0d2b3a, #1d1545)',
      accentColor: '#a855f7',
    },
    {
      id: 'bg_anim_sakura_wind',
      name: 'Vento de Cerejeira',
      description: 'Brisa animada de brilho rosado e dourado deslizando suavemente pelo harém.',
      bgType: 'animated',
      previewLight: 'linear-gradient(120deg, #fce7f3, #fff1f2, #fef3c7, #fbcfe8)',
      previewDark: 'linear-gradient(120deg, #2d1124, #3d1220, #332210, #2a1026)',
      accentColor: '#ec4899',
    },
    {
      id: 'bg_anim_synthwave',
      name: 'Horizonte Synthwave',
      description: 'Grade retrô luminosa combinada com pulso suave de neon crepuscular.',
      bgType: 'animated',
      previewLight: 'linear-gradient(135deg, #fae8ff, #e0f2fe, #fce7f3)',
      previewDark: 'linear-gradient(135deg, #1f0a33, #0b1e3b, #360c2d)',
      accentColor: '#06b6d4',
    },
    {
      id: 'bg_anim_golden_aura',
      name: 'Santuário Dourado',
      description: 'Ondas de luz dourada imperial respirando continuamente no plano de fundo.',
      bgType: 'animated',
      previewLight: 'linear-gradient(135deg, #fef9c3, #ffedd5, #fef08a, #fffbeb)',
      previewDark: 'linear-gradient(135deg, #2b1e08, #3d240b, #291807, #1f1407)',
      accentColor: '#eab308',
    },
    {
      id: 'bg_anim_abyssal_aurora',
      name: 'Véu das Sombras',
      description: 'Cortina boreal mística animada em tons de esmeralda, ciano e violeta.',
      bgType: 'animated',
      previewLight: 'linear-gradient(125deg, #d1fae5, #cffafe, #ede9fe, #ccfbf1)',
      previewDark: 'linear-gradient(125deg, #092620, #0a2436, #1f1238, #0b2e26)',
      accentColor: '#10b981',
    },
  ];

  return defs.map((bg, idx) => ({
    id: bg.id,
    name: bg.name,
    description: bg.description,
    category: ShopItemCategory.BACKGROUND,
    price: SHOP_BACKGROUND_PRICES[bg.bgType],
    weeklyLimit: null,
    maxOwned: 1,
    cooldownSeconds: null,
    imageUrl: null,
    config: {
      bgType: bg.bgType,
      cssClass: `harem-${bg.id.replace(/_/g, '-')}`,
      previewLight: bg.previewLight,
      previewDark: bg.previewDark,
      accentColor: bg.accentColor,
    },
    sortOrder: 100 + idx,
    isActive: true,
  }));
}

function buildBorderItems(): SeedShopItem[] {
  const styles: ShopBorderStyle[] = ['solid', 'dashed', 'dotted', 'double', 'groove'];
  const colorModes: ShopBorderColorMode[] = ['solid', 'gradient', 'animated_gradient'];
  const glowModes: ShopBorderGlowMode[] = ['none', 'static', 'pulse'];

  const items: SeedShopItem[] = [];
  let sortIdx = 1000;

  for (const palette of BORDER_PALETTES) {
    for (const borderStyle of styles) {
      for (const colorMode of colorModes) {
        for (const glowMode of glowModes) {
          const price =
            SHOP_BORDER_STYLE_PRICES[borderStyle] +
            SHOP_BORDER_COLOR_PRICES[colorMode] +
            SHOP_BORDER_GLOW_PRICES[glowMode];

          const id = `border_${palette.key}_${borderStyle}_${colorMode}_${glowMode}`;
          const glowSuffix = glowMode === 'none' ? '' : ` • ${BORDER_GLOW_LABELS[glowMode]}`;
          const name = `Borda ${palette.label} (${BORDER_STYLE_LABELS[borderStyle]})`;
          const description = `${BORDER_STYLE_LABELS[borderStyle]} • ${BORDER_COLOR_LABELS[colorMode]}${glowSuffix}. Equipe em 1 personagem por unidade.`;

          items.push({
            id,
            name,
            description,
            category: ShopItemCategory.BORDER,
            price,
            weeklyLimit: null,
            maxOwned: null,
            cooldownSeconds: null,
            imageUrl: null,
            config: {
              palette: palette.key,
              paletteLabel: palette.label,
              borderStyle,
              colorMode,
              borderColor: palette.borderColor,
              borderColor2: palette.borderColor2,
              glowMode,
              glowColor: palette.glowColor,
            },
            sortOrder: sortIdx++,
            isActive: true,
          });
        }
      }
    }
  }

  return items;
}

function buildConsumableItems(): SeedShopItem[] {
  return [
    {
      id: 'dice_pack',
      name: 'Jogo de Dados',
      description: 'Adiciona +9 rolls imediatos à sua conta para girar o Waifinder.',
      category: ShopItemCategory.CONSUMABLE,
      price: SHOP_CONSUMABLE_DEFAULTS.DICE_PACK_PRICE,
      weeklyLimit: SHOP_CONSUMABLE_DEFAULTS.DICE_PACK_WEEKLY_LIMIT,
      maxOwned: SHOP_CONSUMABLE_DEFAULTS.DICE_PACK_MAX_OWNED,
      cooldownSeconds: null,
      imageUrl: '/assets/shop/dice_pack.png',
      config: {
        effect: 'ADD_ROLLS',
        rollsAmount: SHOP_CONSUMABLE_DEFAULTS.DICE_PACK_ROLLS,
      },
      sortOrder: 10,
      isActive: true,
    },
    {
      id: 'sands_of_time',
      name: 'Areias do Tempo',
      description: 'Reseta instantaneamente todos os seus cooldowns ativos de casamento.',
      category: ShopItemCategory.CONSUMABLE,
      price: SHOP_CONSUMABLE_DEFAULTS.SANDS_OF_TIME_PRICE,
      weeklyLimit: SHOP_CONSUMABLE_DEFAULTS.SANDS_OF_TIME_WEEKLY_LIMIT,
      maxOwned: SHOP_CONSUMABLE_DEFAULTS.SANDS_OF_TIME_MAX_OWNED,
      cooldownSeconds: null,
      imageUrl: '/assets/shop/sands_of_time.png',
      config: {
        effect: 'RESET_CLAIM_COOLDOWNS',
      },
      sortOrder: 20,
      isActive: true,
    },
    {
      id: 'medal_bronze',
      name: 'Medalha de Bronze',
      description: 'Promove permanentemente 1 personagem COMUM do seu harém para INCOMUM.',
      category: ShopItemCategory.CONSUMABLE,
      price: SHOP_CONSUMABLE_DEFAULTS.MEDAL_BRONZE_PRICE,
      weeklyLimit: SHOP_CONSUMABLE_DEFAULTS.MEDAL_BRONZE_WEEKLY_LIMIT,
      maxOwned: null,
      cooldownSeconds: null,
      imageUrl: '/assets/shop/medal_bronze.png',
      config: {
        effect: 'UPGRADE_RARITY',
        fromRarity: Rarity.COMMON,
        toRarity: Rarity.UNCOMMON,
      },
      sortOrder: 30,
      isActive: true,
    },
    {
      id: 'medal_silver',
      name: 'Medalha de Prata',
      description: 'Promove permanentemente 1 personagem INCOMUM do seu harém para RARO.',
      category: ShopItemCategory.CONSUMABLE,
      price: SHOP_CONSUMABLE_DEFAULTS.MEDAL_SILVER_PRICE,
      weeklyLimit: SHOP_CONSUMABLE_DEFAULTS.MEDAL_SILVER_WEEKLY_LIMIT,
      maxOwned: null,
      cooldownSeconds: null,
      imageUrl: '/assets/shop/medal_silver.png',
      config: {
        effect: 'UPGRADE_RARITY',
        fromRarity: Rarity.UNCOMMON,
        toRarity: Rarity.RARE,
      },
      sortOrder: 40,
      isActive: true,
    },
    {
      id: 'medal_gold',
      name: 'Medalha de Ouro',
      description: 'Promove permanentemente 1 personagem RARO do seu harém para ÉPICO.',
      category: ShopItemCategory.CONSUMABLE,
      price: SHOP_CONSUMABLE_DEFAULTS.MEDAL_GOLD_PRICE,
      weeklyLimit: SHOP_CONSUMABLE_DEFAULTS.MEDAL_GOLD_WEEKLY_LIMIT,
      maxOwned: null,
      cooldownSeconds: null,
      imageUrl: '/assets/shop/medal_gold.png',
      config: {
        effect: 'UPGRADE_RARITY',
        fromRarity: Rarity.RARE,
        toRarity: Rarity.EPIC,
      },
      sortOrder: 50,
      isActive: true,
    },
    {
      id: 'trophy_gold',
      name: 'Troféu de Ouro',
      description: 'Promove permanentemente 1 personagem ÉPICO do seu harém para LENDÁRIO.',
      category: ShopItemCategory.CONSUMABLE,
      price: SHOP_CONSUMABLE_DEFAULTS.TROPHY_GOLD_PRICE,
      weeklyLimit: SHOP_CONSUMABLE_DEFAULTS.TROPHY_GOLD_WEEKLY_LIMIT,
      maxOwned: null,
      cooldownSeconds: null,
      imageUrl: '/assets/shop/trophy_gold.png',
      config: {
        effect: 'UPGRADE_RARITY',
        fromRarity: Rarity.EPIC,
        toRarity: Rarity.LEGENDARY,
      },
      sortOrder: 60,
      isActive: true,
    },
    // Item de evento (Natal): concedido externamente, nunca aparece na loja
    // (isActive: false). Cada unidade concede +1 chave a 1 personagem do
    // harém (não-soulmate, não-mítico) e o estoque expira 30 dias após
    // o recebimento.
    {
      id: 'egide_do_paraiso',
      name: 'Égide do Paraíso',
      description:
        'Concede instantaneamente +1 chave a 1 personagem do seu harém (exceto soulmates e míticos). Expira 30 dias após o recebimento.',
      category: ShopItemCategory.CONSUMABLE,
      price: 0,
      weeklyLimit: null,
      maxOwned: null,
      cooldownSeconds: null,
      imageUrl: '/assets/shop/egide_do_paraiso.png',
      config: {
        effect: 'ADD_KEY',
        expiresInDays: SHOP_CONSUMABLE_DEFAULTS.EGIDE_DO_PARAISO_EXPIRES_IN_DAYS,
        hidden: true,
      },
      sortOrder: 70,
      isActive: false,
    },
  ];
}

// ==================== ITENS EXCLUSIVOS DE DOAÇÃO ====================
// Concedidos apenas por admin ou via endpoint externo (Ravena-AI ao chegar
// nova doação). Aparecem na Lojinha com botão desabilitado "Recompensa Doação"
// e NÃO podem ser ofertados como moeda de troca nos classificados.

function buildDonationBackgroundItems(): SeedShopItem[] {
  const defs: Array<{
    id: string;
    name: string;
    description: string;
    tier: ShopDonorTier;
    previewLight: string;
    previewDark: string;
    accentColor: string;
  }> = [
    // --- Nível 1: textura simples ---
    {
      id: 'bg_don_banknote',
      name: 'Cédula Imperial',
      description: 'Textura de cédula gravada em linhas finas cruzadas, verde-bilhete e dourado. Nv. 1.',
      tier: 1,
      previewLight: '#f0fdf0',
      previewDark: '#0c1f14',
      accentColor: '#16a34a',
    },
    {
      id: 'bg_don_coinweave',
      name: 'Trama de Moedas',
      description: 'Moedas douradas entrelaçadas em tecitura de briques, bronze e champanhe. Nv. 1.',
      tier: 1,
      previewLight: '#fef3c7',
      previewDark: '#221604',
      accentColor: '#d97706',
    },
    // --- Nível 2: textura + padrão + brilho ---
    {
      id: 'bg_don_diamondquilt',
      name: 'Açoada de Diamante',
      description: 'Açoada diagonal de diamantes com poeira cintilante, gelo azul e branco. Nv. 2.',
      tier: 2,
      previewLight: '#f0f9ff',
      previewDark: '#0c1a2a',
      accentColor: '#38bdf8',
    },
    {
      id: 'bg_don_vaultdoor',
      name: 'Cofre de Tesouro',
      description: 'Anéis concêntricos de cofre com rebites dourados, aço fumê e ouro. Nv. 2.',
      tier: 2,
      previewLight: '#e2e8f0',
      previewDark: '#1a212c',
      accentColor: '#f59e0b',
    },
    {
      id: 'bg_don_jewelvelvet',
      name: 'Veludo das Joias',
      description: 'Veludo escarlate e ameixa com gemas incrustadas cintilando, rubi e esmeralda. Nv. 2.',
      tier: 2,
      previewLight: '#fdf2f8',
      previewDark: '#1c0a14',
      accentColor: '#e11d48',
    },
    // --- Nível 3: textura rica + animação + enfeite ---
    {
      id: 'bg_don_goldrush',
      name: 'Febre do Ouro',
      description: 'Ondas fluidas de ouro derretido com poeira de moedas dançando sobre o fundo. Nv. 3.',
      tier: 3,
      previewLight: '#fef9c3',
      previewDark: '#2a1c05',
      accentColor: '#eab308',
    },
    {
      id: 'bg_don_diamondfire',
      name: 'Fogo de Diamante',
      description: 'Campo prismático de diamantes com reflexos de arco-íris em movimento contínuo. Nv. 3.',
      tier: 3,
      previewLight: '#f0f9ff',
      previewDark: '#0a1526',
      accentColor: '#7dd3fc',
    },
    {
      id: 'bg_don_treasuretide',
      name: 'Maré de Tesouros',
      description: 'Gradiente joia profundo com ondas douradas e gemas cintilantes em maré viva. Nv. 3.',
      tier: 3,
      previewLight: '#d1fae5',
      previewDark: '#071f1a',
      accentColor: '#10b981',
    },
  ];

  return defs.map((bg, idx) => ({
    id: bg.id,
    name: bg.name,
    description: bg.description,
    category: ShopItemCategory.BACKGROUND,
    price:
      bg.tier === 1
        ? SHOP_DONOR_REFERENCE_PRICES.BACKGROUND_TIER1
        : bg.tier === 2
          ? SHOP_DONOR_REFERENCE_PRICES.BACKGROUND_TIER2
          : SHOP_DONOR_REFERENCE_PRICES.BACKGROUND_TIER3,
    weeklyLimit: null,
    maxOwned: 1,
    cooldownSeconds: null,
    imageUrl: null,
    config: {
      bgType: 'textured',
      cssClass: `harem-${bg.id.replace(/_/g, '-')}`,
      previewLight: bg.previewLight,
      previewDark: bg.previewDark,
      accentColor: bg.accentColor,
      donationOnly: true,
      tier: bg.tier,
    },
    sortOrder: 300 + idx,
    isActive: true,
  }));
}

function buildDonationBorderItems(): SeedShopItem[] {
  const defs: Array<{
    id: string;
    name: string;
    description: string;
    tier: ShopDonorTier;
    palette: keyof typeof DONOR_BORDER_PALETTES;
    sides: ShopBorderSides;
    colorMode: ShopBorderColorMode;
    ornament: ShopBorderOrnament;
    glowMode: ShopBorderGlowMode;
    sideColors?: Partial<Record<'top' | 'right' | 'bottom' | 'left', string>>;
  }> = [
    // --- Nível 1: lados uniformes, enfeite leve, sem brilho ---
    {
      id: 'border_don_gold_studs',
      name: 'Rebites de Ouro',
      description: 'Borda sólida em lingote com rebites dourados nos cantos. Nv. 1.',
      tier: 1,
      palette: 'don_gold',
      sides: { top: 'solid', right: 'solid', bottom: 'solid', left: 'solid' },
      colorMode: 'solid',
      ornament: 'studs',
      glowMode: 'none',
    },
    {
      id: 'border_don_diamond_dots',
      name: 'Pontos de Diamante',
      description: 'Borda pontilhada em diamante gelo com faíscas nos cantos. Nv. 1.',
      tier: 1,
      palette: 'don_diamond',
      sides: { top: 'dotted', right: 'dotted', bottom: 'dotted', left: 'dotted' },
      colorMode: 'solid',
      ornament: 'sparkles',
      glowMode: 'none',
    },
    {
      id: 'border_don_money_coins',
      name: 'Fileira de Moedas',
      description: 'Borda sólida verde-cédula com moedas ao longo das bordas. Nv. 1.',
      tier: 1,
      palette: 'don_money',
      sides: { top: 'solid', right: 'solid', bottom: 'solid', left: 'solid' },
      colorMode: 'solid',
      ornament: 'coins',
      glowMode: 'none',
    },
    {
      id: 'border_don_jewel_groove',
      name: 'Entalhe de Joias',
      description: 'Borda entalhada rubi-esmeralda com gemas nos cantos. Nv. 1.',
      tier: 1,
      palette: 'don_jewel',
      sides: { top: 'groove', right: 'groove', bottom: 'groove', left: 'groove' },
      colorMode: 'solid',
      ornament: 'gems',
      glowMode: 'none',
    },
    // --- Nível 2: lados mistos, enfeite médio, brilho estático ---
    {
      id: 'border_don_vault_mix',
      name: 'Mistura de Cofre',
      description: 'Cofre forjado: topo dupla, lados sólidos alternando ouro e lingote, base entalhada. Nv. 2.',
      tier: 2,
      palette: 'don_gold',
      sides: { top: 'double', right: 'solid', bottom: 'groove', left: 'solid' },
      colorMode: 'solid',
      ornament: 'studs',
      glowMode: 'static',
      sideColors: { top: '#f59e0b', right: '#fbbf24', bottom: '#f59e0b', left: '#fbbf24' },
    },
    {
      id: 'border_don_gemframe',
      name: 'Moldura Gemada',
      description: 'Moldura de joalheria: sólido e pontilhado alternando rubi e esmeralda. Nv. 2.',
      tier: 2,
      palette: 'don_jewel',
      sides: { top: 'solid', right: 'dotted', bottom: 'solid', left: 'dotted' },
      colorMode: 'solid',
      ornament: 'gems',
      glowMode: 'static',
      sideColors: { top: '#e11d48', right: '#10b981', bottom: '#e11d48', left: '#10b981' },
    },
    {
      id: 'border_don_cashline',
      name: 'Linha de Caixa-Forte',
      description: 'Tracejado e sólido verde-cédula com moedas correndo pelas bordas. Nv. 2.',
      tier: 2,
      palette: 'don_money',
      sides: { top: 'dashed', right: 'solid', bottom: 'dashed', left: 'solid' },
      colorMode: 'solid',
      ornament: 'coins',
      glowMode: 'static',
      sideColors: { top: '#16a34a', right: '#a3e635', bottom: '#16a34a', left: '#a3e635' },
    },
    {
      id: 'border_don_icequilt',
      name: 'Açoada Gélida',
      description: 'Açoada de diamante: sólido e dupla alternando gelo, com anel cintilante animado. Nv. 2.',
      tier: 2,
      palette: 'don_diamond',
      sides: { top: 'solid', right: 'double', bottom: 'solid', left: 'double' },
      colorMode: 'animated_gradient',
      ornament: 'sparkles',
      glowMode: 'static',
    },
    // --- Nível 3: todos os lados diferentes, enfeite rico, brilho pulsante ---
    {
      id: 'border_don_crown',
      name: 'Coroa do Tesouro',
      description: 'Coroa imperial: dupla de ouro, sólido de diamante, base entalhada e anel animado com gemas. Nv. 3.',
      tier: 3,
      palette: 'don_gold',
      sides: { top: 'double', right: 'solid', bottom: 'groove', left: 'solid' },
      colorMode: 'animated_gradient',
      ornament: 'gems',
      glowMode: 'pulse',
      sideColors: { top: '#f59e0b', right: '#38bdf8', bottom: '#f59e0b', left: '#38bdf8' },
    },
    {
      id: 'border_don_midas',
      name: 'Toque de Midas',
      description: 'Ouro puro em quatro estilos diferentes — entalhe, tracejado, dupla e pontos — com anel gradiente. Nv. 3.',
      tier: 3,
      palette: 'don_gold',
      sides: { top: 'groove', right: 'dashed', bottom: 'double', left: 'dotted' },
      colorMode: 'gradient',
      ornament: 'coins',
      glowMode: 'pulse',
    },
    {
      id: 'border_don_prism',
      name: 'Prisma Real',
      description: 'Prisma de diamante: sólido e entalhe alternando gelo, com anel arco-íris animado e faíscas. Nv. 3.',
      tier: 3,
      palette: 'don_diamond',
      sides: { top: 'solid', right: 'groove', bottom: 'solid', left: 'groove' },
      colorMode: 'animated_gradient',
      ornament: 'sparkles',
      glowMode: 'pulse',
    },
    {
      id: 'border_don_sovereign',
      name: 'Cetro Soberano',
      description: 'Máxima joalheria: dupla e pontilhado rubi-ouro-esmeralda com filigrana nos cantos e anel gradiente. Nv. 3.',
      tier: 3,
      palette: 'don_jewel',
      sides: { top: 'double', right: 'dotted', bottom: 'double', left: 'dotted' },
      colorMode: 'gradient',
      ornament: 'filigree',
      glowMode: 'pulse',
      sideColors: { top: '#e11d48', right: '#f59e0b', bottom: '#10b981', left: '#f59e0b' },
    },
  ];

  return defs.map((bd, idx) => {
    const palette = DONOR_BORDER_PALETTES[bd.palette];
    return {
      id: bd.id,
      name: bd.name,
      description: bd.description,
      category: ShopItemCategory.BORDER,
      price:
        bd.tier === 1
          ? SHOP_DONOR_REFERENCE_PRICES.BORDER_TIER1
          : bd.tier === 2
            ? SHOP_DONOR_REFERENCE_PRICES.BORDER_TIER2
            : SHOP_DONOR_REFERENCE_PRICES.BORDER_TIER3,
      weeklyLimit: null,
      maxOwned: null,
      cooldownSeconds: null,
      imageUrl: null,
      config: {
        palette: bd.palette,
        paletteLabel: palette.label,
        borderStyle: bd.sides.top,
        colorMode: bd.colorMode,
        borderColor: palette.borderColor,
        borderColor2: palette.borderColor2,
        glowMode: bd.glowMode,
        glowColor: palette.glowColor,
        donationOnly: true,
        tier: bd.tier,
        perSide: true,
        sides: bd.sides,
        ...(bd.sideColors ? { sideColors: bd.sideColors } : {}),
        ornament: bd.ornament,
      },
      sortOrder: 2000 + idx,
      isActive: true,
    };
  });
}

export const DEFAULT_SHOP_ITEMS: SeedShopItem[] = [
  ...buildConsumableItems(),
  ...buildBackgroundItems(),
  ...buildDonationBackgroundItems(),
  ...buildBorderItems(),
  ...buildDonationBorderItems(),
];

/**
 * Garante que todos os itens padrão da Loja existam no banco sem sobrescrever
 * ajustes de preço, limite ou status feitos pelo administrador.
 */
export async function ensureDefaultShopItems(prisma: PrismaClient): Promise<number> {
  const result = await prisma.shopItem.createMany({
    data: DEFAULT_SHOP_ITEMS.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
      category: item.category,
      price: item.price,
      weeklyLimit: item.weeklyLimit,
      maxOwned: item.maxOwned,
      cooldownSeconds: item.cooldownSeconds,
      imageUrl: item.imageUrl,
      config: item.config as unknown as Prisma.InputJsonValue,
      sortOrder: item.sortOrder,
      isActive: item.isActive,
    })),
    skipDuplicates: true,
  });
  return result.count;
}
