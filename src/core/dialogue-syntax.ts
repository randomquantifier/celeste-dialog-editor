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

// Expansion runs before general command parsing. The plus must touch the opening brace.
// Keep malformed inserts for the compiler's unresolved-reference diagnostics.
export const dialogueInsert = /\{\+\s*.*?\}/g;
export const dialogueId = /^[\p{L}\p{M}\p{Nd}\p{Pc}]+$/u;
export function referenceTarget(raw: string) {
  if (!raw.startsWith('{+') || !raw.endsWith('}')) return;
  // Celeste.Language.FromTxt consumes whitespace after '+' but looks up
  // the captured key verbatim, including any whitespace before '}'.
  return raw.slice(2, -1).replace(/^\p{White_Space}+/u, '');
}

export const portraitOptions = ['flip', 'upsidedown', 'pop'];
export const portraitArgument = (part: string) => part !== 'left' && part !== 'right' && !portraitOptions.includes(part);

export const decimalFloat = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

// Bits & Bolts uses invariant Single.TryParse and assigns the out parameter even on failure.
export function textScale(argument?: string, extent = 1688): {value: number; issue?: 'scale-number' | 'scale-range'} {
  if (argument === undefined) return {value: 1};
  const special = /^[+-]?(?:infinity|nan)$/i.test(argument);
  if (!special && !decimalFloat.test(argument)) return {value: 0, issue: 'scale-number'};
  const value = Math.fround(Number(argument));
  if (!Number.isSafeInteger(Math.trunc(value * extent))) return {value: 1, issue: 'scale-range'};
  return {value};
}

const numberParts = new Intl.NumberFormat().formatToParts(12345.6);
const decimalSeparator = numberParts.find(part => part.type === 'decimal')?.value ?? '.';
const groupSeparator = numberParts.find(part => part.type === 'group')?.value ?? ',';

// Accept portable decimals from the controls. For other input, Femto uses
// Single.TryParse's process-culture separators and permits grouped integers.
export function obfuscation(args: string[]) {
  const argument = args[0];
  let percent = 50;
  let invalid = false;
  if (argument !== undefined) {
    let token = argument;
    if (!decimalFloat.test(token) && !/^[+-]?(?:nan|infinity)$/i.test(token)) {
      const parts = token.split(decimalSeparator);
      if (parts.length <= 2 && /^[+-]?\d/.test(parts[0])) {
        const integer = parts[0].split(/(?=[eE])/);
        integer[0] = integer[0].replaceAll(groupSeparator, '');
        token = [integer.join(''), ...parts.slice(1)].join('.');
      }
    }
    if (decimalFloat.test(token)) percent = Math.fround(Number(token));
    else if (/^[+-]?nan$/i.test(token)) percent = NaN;
    else if (/^[+-]?infinity$/i.test(token)) percent = token.startsWith('-') ? -Infinity : Infinity;
    else invalid = true;
  }
  return {percent, invalid, full: args[1]?.toLowerCase() === 'full'};
}
