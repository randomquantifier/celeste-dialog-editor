import {splitOffsets} from './dialogue.ts';
import type {Language} from './dialogue.ts';
import type {SourceSpan} from './document.ts';

export type GlyphCoverage = {
  glyphs: {has(codePoint: number): boolean};
  emoji: (name: string) => boolean;
};
export type FontCoverageLookup = (language: Pick<Language, 'face' | 'size'>) => Promise<GlyphCoverage | undefined>;

export type GlyphOccurrence = {source: SourceSpan; anchor: SourceSpan};
export type MissingCharacter = {character: string; occurrences: GlyphOccurrence[]};

export function hasUncoveredText(text: string, coverage: GlyphCoverage) {
  for (const character of text) {
    if (renders(character) && !coverage.glyphs.has(character.codePointAt(0)!)) return true;
  }
  return false;
}

function renders(character: string) {
  const point = character.codePointAt(0)!;
  if (point < 128) return point > 32 && point !== 92 && point !== 127;
  return !(point >= 0xd800 && point <= 0xdfff) &&
    !(point >= 0xfe00 && point <= 0xfe0f) && !(point >= 0xe0100 && point <= 0xe01ef) &&
    !/^[\s\p{Cc}\p{Cf}]$/u.test(character);
}

// Inspect authored renderable text. Runtime overrides and synthetic preview error labels are excluded.
export function missingCharacters(language: Language, id: string, coverage: GlyphCoverage) {
  const missing = new Map<string, MissingCharacter>();
  const references = new Set<string>();
  const path = new Set<string>();
  // Repeated nested visits at one authored call site expose the same source locations.
  const visited = new Map<number, Set<string>>();
  function visit(key: string, callSite?: SourceSpan) {
    if (path.has(key) || path.size >= 64) return;
    if (callSite) {
      let keys = visited.get(callSite.from);
      if (!keys) visited.set(callSite.from, keys = new Set());
      if (keys.has(key)) return;
      keys.add(key);
    }
    const entry = language.mappedEntry(key);
    if (!entry) return;
    path.add(key);
    // Mask known GUI emoji before splitting. Unknown :names: remain renderable text.
    const text = entry.text.replace(/\{[^}]*\}|:([^:\s{}]+):/g, (token, name) =>
      name && coverage.emoji(name) ? ' '.repeat(token.length) : token);
    const parts = splitOffsets(text, language.split);
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      if (part.text === '{') {
        let close = index + 1;
        while (close < parts.length && parts[close].text !== '}') close++;
        if (close === parts.length) break;
        const target = /^\{\+\s*(.*?)\}$/.exec(text.slice(part.from, parts[close].to))?.[1]?.toLowerCase();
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
      for (const tokenCharacter of part.text) {
        // A legacy language split regex can put the two UTF-16 halves in separate tokens.
        const character = tokenCharacter.length === 1 && /^[\uD800-\uDBFF]$/.test(tokenCharacter)
          ? String.fromCodePoint(text.codePointAt(offset)!) : tokenCharacter;
        if (renders(character) && !coverage.glyphs.has(character.codePointAt(0)!)) {
          const first = entry.origins[offset].source;
          const last = entry.origins[offset + character.length - 1].source;
          const source = {...first, to: last.to};
          let group = missing.get(character);
          if (!group) missing.set(character, group = {character, occurrences: []});
          group.occurrences.push({source, anchor: callSite ?? source});
        }
        offset += tokenCharacter.length;
      }
    }
    path.delete(key);
  }
  visit(id.toLowerCase());
  return {missing: [...missing.values()], references};
}
