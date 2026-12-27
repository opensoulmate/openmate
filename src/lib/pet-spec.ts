// 桌面宠物形象参数化真源（Hermes 借鉴清单第 8 件）
//
// 内置多款 + AI 生成共用同一套参数词表：生成链产出的是同一 PetSpec 形状，
// 渲染唯一实现=components/pet/pet-sprite.tsx（超椭圆设计语言，openface n=3）。
// 词表是封闭枚举（AI 只准在词表内选），颜色收口十六进制——生成结果全量校验，
// 不合法显式报错，禁默认值兜底编造（生成类功能红线）。

export type PetKind = 'blob' | 'cat' | 'robot' | 'sprout' | 'ghost' | 'bunny';
export type PetEars = 'none' | 'round' | 'pointy' | 'leaf' | 'antenna' | 'long';
export type PetEyes = 'dot' | 'round' | 'happy' | 'sleepy' | 'star';
export type PetMouth = 'smile' | 'o' | 'cat' | 'flat';
export type PetAccessory = 'none' | 'bow' | 'scarf' | 'glasses' | 'cap' | 'bell';

export interface PetColors {
  body: string;
  belly: string;
  accent: string;
}

export interface PetSpec {
  kind: PetKind;
  ears: PetEars;
  eyes: PetEyes;
  mouth: PetMouth;
  accessory: PetAccessory;
  colors: PetColors;
}

/** 选择列表条目（内置款 + 用户生成款同一形状；custom 来自 AI 生成持久化）。 */
export interface PetEntry {
  id: string;
  name: string;
  spec: PetSpec;
  custom?: boolean;
  /**
   * 渲染层：'svg'=2D 参数化精灵（默认）；'robot3d'=3D 引擎（pet3d：three.js +
   * 机器人骨架 + 动作组合语法 + 自学习动作库，2026-12-27 用户令）。
   * 3D 款的 spec 仅作选择列表头像（2D 图），不参与 3D 造型。
   */
  render?: 'svg' | 'robot3d';
}

export const PET_KINDS: PetKind[] = ['blob', 'cat', 'robot', 'sprout', 'ghost', 'bunny'];
export const PET_EARS: PetEars[] = ['none', 'round', 'pointy', 'leaf', 'antenna', 'long'];
export const PET_EYES: PetEyes[] = ['dot', 'round', 'happy', 'sleepy', 'star'];
export const PET_MOUTHS: PetMouth[] = ['smile', 'o', 'cat', 'flat'];
export const PET_ACCESSORIES: PetAccessory[] = ['none', 'bow', 'scarf', 'glasses', 'cap', 'bell'];

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * 校验 AI 返回的宠物参数（严格：枚举字段必须命中词表、颜色必须 #rrggbb、
 * 名字 1~12 字）。任何一项不合法返回 null——由调用方显式报「生成失败」，
 * 禁静默换默认值（换默认值=把失败伪装成结果）。
 */
export function validatePetSpec(raw: unknown): { name: string; spec: PetSpec } | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name || name.length > 12) return null;
  const colors = o.colors as Record<string, unknown> | undefined;
  if (!colors || typeof colors !== 'object') return null;
  const body = typeof colors.body === 'string' ? colors.body.trim() : '';
  const belly = typeof colors.belly === 'string' ? colors.belly.trim() : '';
  const accent = typeof colors.accent === 'string' ? colors.accent.trim() : '';
  if (![body, belly, accent].every((c) => HEX_RE.test(c))) return null;
  const spec: PetSpec = {
    kind: o.kind as PetKind,
    ears: o.ears as PetEars,
    eyes: o.eyes as PetEyes,
    mouth: o.mouth as PetMouth,
    accessory: o.accessory as PetAccessory,
    colors: { body, belly, accent },
  };
  if (!PET_KINDS.includes(spec.kind)) return null;
  if (!PET_EARS.includes(spec.ears)) return null;
  if (!PET_EYES.includes(spec.eyes)) return null;
  if (!PET_MOUTHS.includes(spec.mouth)) return null;
  if (!PET_ACCESSORIES.includes(spec.accessory)) return null;
  return { name, spec };
}

/** 内置多款（可选可换）——同一词表的不同取值，全部走唯一渲染实现。 */
export const BUILTIN_PETS: PetEntry[] = [
  {
    id: 'robot3d',
    name: '小灵机器人',
    render: 'robot3d',
    spec: {
      kind: 'robot',
      ears: 'antenna',
      eyes: 'round',
      mouth: 'smile',
      accessory: 'none',
      colors: { body: '#a6b1c7', belly: '#d3dbe6', accent: '#bd93f9' },
    },
  },
  {
    id: 'xiaoling',
    name: '小灵',
    spec: {
      kind: 'blob',
      ears: 'antenna',
      eyes: 'round',
      mouth: 'smile',
      accessory: 'bell',
      colors: { body: '#bd93f9', belly: '#d9c2f5', accent: '#ff79c6' },
    },
  },
  {
    id: 'juzi',
    name: '橘子',
    spec: {
      kind: 'cat',
      ears: 'pointy',
      eyes: 'happy',
      mouth: 'cat',
      accessory: 'scarf',
      colors: { body: '#ffb86c', belly: '#ffe3c2', accent: '#ff5555' },
    },
  },
  {
    id: 'yaya',
    name: '芽芽',
    spec: {
      kind: 'sprout',
      ears: 'leaf',
      eyes: 'dot',
      mouth: 'smile',
      accessory: 'none',
      colors: { body: '#50fa7b', belly: '#c8f7c5', accent: '#28a745' },
    },
  },
  {
    id: 'xueqiu',
    name: '雪球',
    spec: {
      kind: 'bunny',
      ears: 'long',
      eyes: 'sleepy',
      mouth: 'o',
      accessory: 'bow',
      colors: { body: '#f1f4f8', belly: '#ffffff', accent: '#8be9fd' },
    },
  },
  {
    id: 'xingtong',
    name: '星瞳',
    spec: {
      kind: 'ghost',
      ears: 'none',
      eyes: 'star',
      mouth: 'o',
      accessory: 'none',
      colors: { body: '#6272a4', belly: '#8895c4', accent: '#f1fa8c' },
    },
  },
  {
    id: 'atie',
    name: '阿铁',
    spec: {
      kind: 'robot',
      ears: 'antenna',
      eyes: 'round',
      mouth: 'flat',
      accessory: 'glasses',
      colors: { body: '#9aa5ce', belly: '#c5cde8', accent: '#ff79c6' },
    },
  },
];

export const DEFAULT_PET_ID = BUILTIN_PETS[0].id;

/** 全部可选宠物=内置 + 用户生成（生成款持久化在桌面壳 pet-config.json）。 */
export function allPets(custom: PetEntry[]): PetEntry[] {
  return [...BUILTIN_PETS, ...custom];
}

export function findPet(custom: PetEntry[], id: string): PetEntry | undefined {
  return allPets(custom).find((p) => p.id === id);
}
