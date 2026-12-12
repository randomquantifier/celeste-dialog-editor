import type {Font, Glyph, Metric, Origin, Page} from './dialogue.ts';
import {fontAtSize} from './dialogue.ts';

export type Substitution = {kind: 'case'} | {kind: 'obfuscate'; allowOriginal: number; full: boolean};
export type ReplacementIssue = {origin: Origin; character: string; cause: 'case' | 'pool'};
export type DisplayMetric = Metric & {emoji?: string; textureWidth?: number};

// Femto casts the scalar to System.Char before casing and measuring. JS full
// case mapping can expand into several characters, which a Char cannot hold.
function caseId(id: number, lower: boolean) {
  const character = String.fromCharCode(id);
  const mapped = lower ? character.toLocaleLowerCase() : character.toLocaleUpperCase();
  if (mapped.length === 1) return mapped.charCodeAt(0);
  if (lower && character === 'İ') return 105;
  // Unicode simple uppercase pairs for Greek letters with a prosgegrammeni.
  const unit = character.charCodeAt(0);
  if (!lower && ((unit >= 0x1f80 && unit <= 0x1f87) || (unit >= 0x1f90 && unit <= 0x1f97) ||
      (unit >= 0x1fa0 && unit <= 0x1fa7))) return unit + 8;
  if (!lower && (unit === 0x1fb3 || unit === 0x1fc3 || unit === 0x1ff3)) return unit + 9;
  return character.charCodeAt(0);
}

type PoolEntry = {group: DisplayMetric[]; index: number; fullIndex: number};
export class SubstitutionBucket {
  readonly font: Font;
  readonly emojis: ReadonlyMap<string, DisplayMetric>;
  private readonly metrics: Map<number, DisplayMetric>;
  private readonly cases = new Map<number, {lower?: DisplayMetric; upper?: DisplayMetric}>();
  private pools?: Map<number, PoolEntry>;
  private readonly full: DisplayMetric[] = [];

  constructor(font: Font, emojis: ReadonlyMap<string, DisplayMetric>) {
    this.font = font;
    this.emojis = emojis;
    this.metrics = emojis.size ? new Map(font.glyphs) : font.glyphs;
    for (const metric of emojis.values()) this.metrics.set(metric.id, metric);
  }

  original(glyph: Glyph) {
    return glyph.emoji ? this.emojis.get(glyph.emoji) : this.metrics.get(glyph.metric.id);
  }

  private indexPools() {
    if (this.pools) return this.pools;
    const groups = new Map<number, DisplayMetric[]>();
    const pools = new Map<number, PoolEntry>();
    for (const metric of this.metrics.values()) {
      const width = metric.textureWidth ?? metric.width;
      let group = groups.get(width);
      if (!group) groups.set(width, group = []);
      const fullIndex = metric.id < 0xe000 ? this.full.push(metric) - 1 : -1;
      pools.set(metric.id, {group, index: group.push(metric) - 1, fullIndex});
    }
    return this.pools = pools;
  }

  choose(glyph: Glyph, random: () => number): DisplayMetric | undefined {
    const effect = glyph.substitution;
    if (effect?.kind !== 'obfuscate') return;
    const original = this.original(glyph);
    const entry = this.indexPools().get(original?.id ?? glyph.metric.id);
    const choices = effect.full ? this.full : entry?.group;
    const index = effect.full ? entry?.fullIndex : entry?.index;
    const skip = random() < Math.fround(1 - effect.allowOriginal) && index !== undefined && index >= 0;
    const count = (choices?.length ?? 0) - Number(skip);
    if (count <= 0 || !choices) return;
    const pick = Math.floor(random() * count);
    return choices[skip && pick >= index ? pick + 1 : pick];
  }

  changeCase(glyph: Glyph, lower: boolean) {
    const id = this.original(glyph)?.id ?? glyph.metric.id;
    let pair = this.cases.get(id);
    if (!pair) {
      pair = {lower: this.metrics.get(caseId(id, true)), upper: this.metrics.get(caseId(id, false))};
      this.cases.set(id, pair);
    }
    return lower ? pair.lower : pair.upper;
  }

  advanceDifference(glyph: Glyph, replacement: Metric) {
    const original = this.original(glyph)?.id ?? glyph.metric.id;
    return (this.metrics.get(replacement.id & 0xffff)?.advance ?? 0) - (this.metrics.get(original & 0xffff)?.advance ?? 0);
  }

  missing(glyph: Glyph): ReplacementIssue['cause'] | undefined {
    const effect = glyph.substitution;
    if (effect?.kind === 'case') return this.changeCase(glyph, true) && this.changeCase(glyph, false) ? undefined : 'case';
    if (effect?.kind !== 'obfuscate') return;
    const original = this.original(glyph);
    const entry = this.indexPools().get(original?.id ?? glyph.metric.id);
    const choices = effect.full ? this.full : entry?.group;
    const index = effect.full ? entry?.fullIndex : entry?.index;
    if (!choices?.length || (choices.length === 1 && index === 0 && effect.allowOriginal < 1)) return 'pool';
  }
}

// Check every draw bucket reachable during reveal once, before animation begins.
export function replacementIssues(pages: Page[], fonts: Font[], requested: number, bucket: (font: Font) => SubstitutionBucket) {
  const issues: ReplacementIssue[] = [];
  for (const page of pages) {
    const pageScale = page.lines >= 4 ? 0.75 : 1;
    for (const glyph of page.glyphs) {
      if (!glyph.substitution || glyph.scale === 0) continue;
      const base = glyph.scale * pageScale * requested;
      const first = fontAtSize(fonts, Math.fround(base));
      const last = glyph.impact ? fontAtSize(fonts, Math.fround(base * 2)) : first;
      const from = fonts.indexOf(first), to = fonts.indexOf(last);
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
        const cause = bucket(fonts[i]).missing(glyph);
        if (!cause) continue;
        issues.push({origin: glyph.origin, character: glyph.emoji ? ':' + glyph.emoji + ':' : glyph.character, cause});
        break;
      }
    }
  }
  return issues;
}
