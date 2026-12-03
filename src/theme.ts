export const colorLabels = {
  bg: 'Window', panel: 'Panel', card: 'Card and input', border: 'Border', fg: 'Text', muted: 'Secondary text',
  accent: 'Accent', hover: 'Hover', active: 'Active', selection: 'Text selection',
  warning: 'Warning', danger: 'Error', success: 'Success',
} as const;

export const sizing = {
  uiFont: {label: 'UI font size', min: 11, max: 18, default: 13},
  editorFont: {label: 'Editor font size', min: 12, max: 24, default: 14},
  pageRadius: {label: 'Card corner radius', min: 0, max: 24, default: 9},
  pageGap: {label: 'Page spacing', min: 10, max: 32, default: 14},
  pagePadding: {label: 'Page padding', min: 4, max: 24, default: 9},
  borderIntensity: {label: 'Border intensity', min: 0, max: 100, default: 100},
} as const;

export type ColorKey = keyof typeof colorLabels;
export type SizeKey = keyof typeof sizing;
export const colorKeys = Object.keys(colorLabels) as ColorKey[];
export const sizeKeys = Object.keys(sizing) as SizeKey[];
export type Theme = {
  name: string;
  scheme: 'dark' | 'light';
  colors: Record<ColorKey, string>;
  sizes: Record<SizeKey, number>;
};
type Preset = {id: string; theme: Theme};
export type Appearance = {selected: string; presets: Preset[]; draft?: Theme};

const defaultSizes = Object.fromEntries(sizeKeys.map(key => [key, sizing[key].default])) as Theme['sizes'];
export const builtinThemes: readonly Preset[] = [
  {id: 'dark', theme: {name: 'Xtra Dark', scheme: 'dark', sizes: defaultSizes, colors: {
    bg: '#121212', panel: '#18181b', card: '#272729', border: '#38383c', fg: '#ffffff', muted: '#98aabd',
    accent: '#428fd7', active: '#4167a4', hover: '#344055', selection: '#7f929f',
    warning: '#d0d256', danger: '#cc3333', success: '#33cc7d',
  }}},
  {id: 'light', theme: {name: 'Xtra Light', scheme: 'light', sizes: defaultSizes, colors: {
    bg: '#e7e7e7', panel: '#f2f2f4', card: '#ffffff', border: '#d0d0d5', fg: '#242426', muted: '#626f80',
    accent: '#216fb8', active: '#c4d7f0', hover: '#dfe6ef', selection: '#c8dceb',
    warning: '#806600', danger: '#c42d36', success: '#18794a',
  }}},
];

export const defaultAppearance: Appearance = {selected: 'dark', presets: []};
export const maxPresets = 50;
export const maxThemeBytes = 64 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function hexColor(value: unknown) {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;
}

export function themeName(value: unknown) {
  if (typeof value !== 'string') return;
  const name = value.trim();
  return name && name.length <= 80 ? name : undefined;
}

function bright(hex: string) {
  const rgb = hex.slice(1).match(/../g)!.map(channel => parseInt(channel, 16));
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722 > 150;
}

// Flat palettes are accepted alongside the versioned export format.
export function parseTheme(value: unknown): Theme {
  const data = record(value);
  const name = themeName(data?.name);
  const palette = record(data?.colors ?? data);
  const bg = hexColor(palette?.bg);
  if (!data || !name || !palette || !bg) throw new Error('A theme needs a name and a valid window color.');
  if (data.version !== undefined && data.version !== 1) throw new Error('Unsupported theme format version.');
  if (data.scheme !== undefined && data.scheme !== 'dark' && data.scheme !== 'light') throw new Error('Choose a light or dark color scheme.');
  const scheme = (data.scheme as Theme['scheme'] | undefined) ?? (bright(bg) ? 'light' : 'dark');
  const fallback = builtinThemes[scheme === 'light' ? 1 : 0].theme;
  const colors = {...fallback.colors};
  for (const key of colorKeys) {
    if (palette[key] === undefined) continue;
    const color = hexColor(palette[key]);
    if (!color) throw new Error(colorLabels[key] + ' must be a six-digit hex color.');
    colors[key] = color;
  }
  const sizes = {...defaultSizes};
  const values = record(data.sizes);
  if (data.sizes !== undefined && !values) throw new Error('Appearance sizes must be a JSON object.');
  for (const key of sizeKeys) {
    const value = values?.[key];
    if (value === undefined) continue;
    const {label, min, max} = sizing[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
      throw new Error(label + ' must be an integer from ' + min + ' to ' + max + '.');
    sizes[key] = value;
  }
  return {name, scheme, colors, sizes};
}

export function parseAppearance(value: unknown): Appearance {
  const data = record(value);
  const seen = new Set(builtinThemes.map(preset => preset.id));
  const presets: Preset[] = [];
  for (const entry of Array.isArray(data?.presets) ? data.presets.slice(0, maxPresets) : []) {
    const item = record(entry);
    if (typeof item?.id !== 'string' || !/^custom-[\da-f-]{36}$/.test(item.id) || seen.has(item.id)) continue;
    try {
      presets.push({id: item.id, theme: parseTheme(item.theme)});
      seen.add(item.id);
    } catch { /* Skip a malformed persisted preset while retaining the others. */ }
  }
  const selected = typeof data?.selected === 'string' && seen.has(data.selected) ? data.selected : defaultAppearance.selected;
  let draft: Theme | undefined;
  if (data?.draft && selected === data.selected) {
    try {draft = parseTheme(data.draft);} catch { /* Use the saved preset when its draft is invalid. */ }
  }
  return {selected, presets, draft};
}

export function selectedTheme(appearance: Appearance) {
  return [...builtinThemes, ...appearance.presets].find(preset => preset.id === appearance.selected)?.theme ?? builtinThemes[0].theme;
}

export function serializeTheme(theme: Theme) {
  return JSON.stringify({version: 1, ...theme}, null, 2) + '\n';
}
