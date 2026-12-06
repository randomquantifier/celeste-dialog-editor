import type {Language} from '../core/dialogue.ts';
import type {DialogueDocument} from '../core/document.ts';
import {isDialogueMetadata, reportsMissingGlyph} from '../core/dialogue-syntax.ts';
import {visitDialogueGlyphs} from '../core/glyphs.ts';
import type {GlyphCoverage} from '../core/glyphs.ts';

export const fontScopes = {
  language: 'Current Language File (Recommended)',
  entry: 'Current Entry',
  manual: 'Enter Characters Manually',
} as const;
export type FontScope = keyof typeof fontScopes;
export const maxFontCharacters = 4096;
const maxPairs = 8192;

export async function scanFontCharacters({scope, document, language, id, manual, coverage, emoji, standalone, signal}: {
  scope: FontScope; document?: DialogueDocument; language?: Language; id: string; manual: string;
  coverage?: GlyphCoverage; emoji: GlyphCoverage['emoji']; standalone: boolean; signal: AbortSignal;
}) {
  const characters = new Set<string>();
  const covered = new Set<string>();
  const pairs = new Map<string, [string, string]>();
  let previous: {character: string; end: number; source: unknown; needsGlyph: boolean} | undefined;
  let limit = false;
  function add(character: string, offset: number, source: unknown) {
    if (limit) return;
    if (!reportsMissingGlyph(character) && !(standalone && (character === ' ' || character === '\u00a0'))
      && !(scope === 'manual' && character === '\\')) {
      previous = undefined;
      return;
    }
    const needsGlyph = standalone || !coverage?.glyphs.has(character.codePointAt(0)!);
    if (needsGlyph) {
      if (!characters.has(character) && characters.size === maxFontCharacters) {
        limit = true;
        return;
      }
      characters.add(character);
    }
    if (previous?.needsGlyph && previous.source === source && previous.end === offset && pairs.size < maxPairs) {
      pairs.set(previous.character + character, [previous.character, character]);
      if (!needsGlyph) covered.add(character);
    }
    previous = {character, end: offset + character.length, source, needsGlyph};
  }
  if (scope === 'manual') {
    let offset = 0;
    for (const character of manual) {
      add(character, offset, manual);
      offset += character.length;
      if (limit) break;
    }
  } else if (document && language) {
    const seen = new Set<string>();
    const visit = (key: string) => visitDialogueGlyphs(language, key, emoji, add, seen);
    if (scope === 'entry') {
      if (id && !isDialogueMetadata(id)) visit(id);
    } else {
      let deadline = performance.now() + 6;
      for (const [index, entry] of document.entries.entries()) {
        if (signal.aborted || limit) break;
        if (document.getEntry(entry.id) === entry && !isDialogueMetadata(entry.id)) visit(entry.id);
        if (index % 128 === 127 || performance.now() >= deadline) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          deadline = performance.now() + 6;
        }
      }
    }
  }
  return {characters: [...characters], covered: [...covered], kerningPairs: [...pairs.values()], limit};
}
