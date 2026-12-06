import {sourceLines} from './document.ts';

export const languageHeaders = new Set(['language', 'font', 'split_regex', 'commas', 'periods', 'icon', 'order']);
export const isDialogueMetadata = (id: string) => languageHeaders.has(id.toLowerCase()) || id.toLowerCase() === 'begin';
export const portraitShorthand = /\[([^\[\\]*(?:\\.[^\]\\]*)*)\]/g;
export const newDialogueIdPattern = /^[A-Za-z_0-9]+$/;

export function reportsMissingGlyph(character: string) {
  const point = character.codePointAt(0)!;
  if (point < 128) return point > 32 && point !== 92 && point !== 127;
  return !(point >= 0xd800 && point <= 0xdfff) &&
    !(point >= 0xfe00 && point <= 0xfe0f) && !(point >= 0xe0100 && point <= 0xe01ef) &&
    !/^[\s\p{Cc}\p{Cf}]$/u.test(character);
}

export function* authoredDialogueLines(body: string) {
  for (const line of sourceLines(body)) {
    const text = line.text.trim();
    const continuation = line.from > 0;
    if (!text || (continuation && text.startsWith('#'))) continue;
    yield {text, continuation, from: line.from + line.text.length - line.text.trimStart().length};
  }
}
