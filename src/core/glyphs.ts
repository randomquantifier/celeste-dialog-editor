import type {ReplacementIssue} from './text-substitution.ts';
import {splitOffsets} from './dialogue.ts';
import {referenceTarget, reportsMissingGlyph} from './dialogue-syntax.ts';
import type {Language} from './dialogue.ts';
import type {SourceSpan} from './document.ts';

export type GlyphCoverage = {
  glyphs: {has(codePoint: number): boolean};
  emoji: (name: string) => boolean;
  target?: BitmapFontTarget;
  replacements?: (language: Language, id: string) => Promise<ReplacementIssue[]>;
};
export type BitmapFontTarget = {virtualPath: string; face: string; logicalSize: number; baseline: number; lineHeight: number};
export type FontCoverageLookup = (language: Pick<Language, 'face' | 'size'>) => Promise<GlyphCoverage | undefined>;

export type GlyphOccurrence = {source: SourceSpan; anchor: SourceSpan};
export type MissingCharacter = {character: string; occurrences: GlyphOccurrence[]};

export function hasUncoveredText(text: string, coverage: GlyphCoverage) {
  for (const character of text) {
    if (reportsMissingGlyph(character) && !coverage.glyphs.has(character.codePointAt(0)!)) return true;
  }
  return false;
}

// Inspect authored renderable text. Runtime overrides and synthetic preview error labels are excluded.
export function missingCharacters(language: Language, id: string, coverage: GlyphCoverage) {
  const missing = new Map<string, MissingCharacter>();
  const references = visitDialogueGlyphs(language, id, coverage.emoji, (character, offset, origins, callSite) => {
    if (!reportsMissingGlyph(character) || coverage.glyphs.has(character.codePointAt(0)!)) return;
    const first = origins[offset].source;
    const last = origins[offset + character.length - 1].source;
    const source = {...first, to: last.to};
    let group = missing.get(character);
    if (!group) missing.set(character, group = {character, occurrences: []});
    group.occurrences.push({source, anchor: callSite ?? source});
  });
  return {missing: [...missing.values()], references};
}

type Origins = NonNullable<ReturnType<Language['mappedEntry']>>['origins'];

export function visitDialogueGlyphs(language: Language, id: string, emoji: GlyphCoverage['emoji'],
  glyph: (character: string, offset: number, origins: Origins, callSite?: SourceSpan) => void, seen?: Set<string>) {
  const references = new Set<string>();
  const path = new Set<string>();
  // Repeated nested visits at one authored call site expose the same source locations.
  const visited = new Map<number, Set<string>>();
  function visit(key: string, callSite?: SourceSpan) {
    if (path.has(key) || path.size >= 64 || seen?.has(key)) return;
    if (callSite) {
      let keys = visited.get(callSite.from);
      if (!keys) visited.set(callSite.from, keys = new Set());
      if (keys.has(key)) return;
      keys.add(key);
    }
    const entry = language.mappedEntry(key);
    if (!entry) return;
    seen?.add(key);
    path.add(key);
    // Mask known GUI emoji before splitting. Unknown :names: remain renderable text.
    const emojiRanges: {from: number; to: number}[] = [];
    const text = entry.text.replace(/\{[^}]*\}|:([^:\s{}]+):/g, (token, name, offset: number) => {
      if (!name || !emoji(name)) return token;
      emojiRanges.push({from: offset, to: offset + token.length});
      return ' '.repeat(token.length);
    });
    const parts = splitOffsets(text, language.split);
    let nextEmoji = 0;
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      if (part.text === '{') {
        let close = index + 1;
        while (close < parts.length && parts[close].text !== '}') close++;
        if (close === parts.length) break;
        const target = referenceTarget(text.slice(part.from, parts[close].to))?.toLowerCase();
        if (target) {
          references.add(target);
          const first = entry.origins[part.from].source;
          const last = entry.origins[parts[close].to - 1].source;
          visit(target, callSite ?? {...first, to: last.to});
        }
        index = close;
        continue;
      }
      let offset = part.from;
      for (const character of part.text) {
        while (emojiRanges[nextEmoji]?.to <= offset) nextEmoji++;
        if (!emojiRanges[nextEmoji] || offset < emojiRanges[nextEmoji].from) glyph(character, offset, entry.origins, callSite);
        offset += character.length;
      }
    }
    path.delete(key);
  }
  visit(id.toLowerCase());
  return references;
}
