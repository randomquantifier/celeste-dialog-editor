export type Hsv = {h: number; s: number; v: number};
export type ColorFormat = 'HEX' | 'RGB' | 'HSL';

const normalizeHue = (h: number) => (h % 360 + 360) % 360;

function fromRgb(r: number, g: number, b: number, previousHue = 0): Hsv {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  const hue = !delta ? previousHue : 60 * (max === r ? (g - b) / delta
    : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4);
  return {h: normalizeHue(hue), s: max ? delta / max : 0, v: max};
}

function toRgb({h, s, v}: Hsv) {
  const sector = normalizeHue(h) / 60;
  const chroma = v * s;
  const intermediate = chroma * (1 - Math.abs(sector % 2 - 1));
  const channels = [[chroma, intermediate, 0], [intermediate, chroma, 0], [0, chroma, intermediate],
    [0, intermediate, chroma], [intermediate, 0, chroma], [chroma, 0, intermediate]];
  return channels[Math.floor(sector)].map(value => Math.round((value + v - chroma) * 255));
}

export function colorHex(color: Hsv) {
  return '#' + toRgb(color).map(value => value.toString(16).padStart(2, '0')).join('');
}

export function colorFields(format: ColorFormat, color: Hsv): string[] {
  if (format === 'HEX') return [colorHex(color)];
  if (format === 'RGB') return toRgb(color).map(String);
  const lightness = color.v * (1 - color.s / 2);
  const saturation = lightness === 0 || lightness === 1 ? 0
    : (color.v - lightness) / Math.min(lightness, 1 - lightness);
  return [color.h, saturation * 100, lightness * 100].map(value => String(Number(value.toFixed(2))));
}

export function parseColorFields(format: ColorFormat, fields: string[], previousHue = 0): Hsv | undefined {
  if (format === 'HEX') {
    const hex = fields[0]?.trim().replace(/^#/, '');
    if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return;
    const channels = [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
    return fromRgb(channels[0], channels[1], channels[2], previousHue);
  }
  if (fields.length !== 3) return;
  const values = fields.map((field, index) => {
    const input = field.trim();
    const pattern = format === 'RGB' ? /^\d+$/ : index === 0 ? /^(?:\d+|\d*\.\d+)$/ : /^(?:\d+|\d*\.\d+)%?$/;
    return pattern.test(input) ? Number(input.replace(/%$/, '')) : NaN;
  });
  const max = format === 'RGB' ? [255, 255, 255] : [360, 100, 100];
  if (values.some((value, index) => !Number.isFinite(value) || value > max[index])) return;
  const [a, b, c] = values;
  if (format === 'RGB') return fromRgb(a / 255, b / 255, c / 255, previousHue);
  const lightness = c / 100;
  const v = lightness + b / 100 * Math.min(lightness, 1 - lightness);
  return {h: normalizeHue(a), s: v ? 2 * (1 - lightness / v) : 0, v};
}
