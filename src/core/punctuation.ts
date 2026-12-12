import type {TextEdit} from './document.ts';
import {authoredDialogueLines, isDialogueMetadata, portraitShorthand} from './dialogue-syntax.ts';

const asciiPunctuation: Readonly<Record<string, string>> = {
  '，': ',', '、': ',', '､': ',', '．': '.', '。': '.', '｡': '.',
  '！': '!', '？': '?', '：': ':', '；': ';',
  '（': '(', '）': ')',
  '［': '[', '］': ']', '【': '[', '】': ']', '〔': '[', '〕': ']',
  '　': ' ',
};
const hasPunctuation = new RegExp('[' + Object.keys(asciiPunctuation).join('') + ']');
const trailingPunctuation = /^[,.!?:;]$/;
const word = /^[\p{L}\p{N}]$/u;
const digit = /^\p{Nd}$/u;
const opensPhrase = /^[\p{L}\p{N}([“‘«]$/u;

type Spacing = {at: number; side: 'before' | 'after'};
type VisibleCharacter = {text: string; offset: number; spaceBefore: number};

export type PunctuationWarning = {
  rule: 'full-width-punctuation';
  severity: 'warning';
  from: number;
  to: number;
  character: string;
  replacement: string;
  fix?: TextEdit & {space?: Spacing};
};

function inlineFormatting(token: string) {
  if (!token.startsWith('{') || !token.endsWith('}')) return;
  const [name, arg] = token.slice(1, -1).trim().split(/\s+/, 2);
  if (name.startsWith('#')) return name === '#' && !arg ? 'close' : 'open';
  if (/^\/?(?:[~*!^]|big|>>|femto_caseshift|femto_obfuscated)$/.test(name)) {
    return name.startsWith('/') || (name === '>>' && !arg) ? 'close' : 'open';
  }
}

function appendWarnings(visible: VisibleCharacter[], firstOpen: number, lastClose: number, warnings: PunctuationWarning[]) {
  const character = (index: number) => {
    const text = visible[index]?.text ?? '';
    return asciiPunctuation[text] ?? text;
  };
  function warn(index: number, space?: Spacing) {
    const {text, offset} = visible[index];
    const replacement = asciiPunctuation[text];
    if (!replacement) return;
    // A bracket participating in a possible portrait pair cannot safely be changed here.
    const unsafe = (replacement === '[' && offset < lastClose) ||
      (replacement === ']' && firstOpen >= 0 && firstOpen < offset);
    warnings.push({rule: 'full-width-punctuation', severity: 'warning', from: offset, to: offset + 1,
      character: text, replacement, fix: unsafe ? undefined : {from: offset, to: offset + 1, text: replacement, space}});
  }
  for (let index = 0; index < visible.length;) {
    const current = character(index);
    const previous = character(index - 1);
    if (trailingPunctuation.test(current)) {
      let end = index;
      let lastWarning = -1;
      while (trailingPunctuation.test(character(end))) {
        if (asciiPunctuation[visible[end].text]) lastWarning = end;
        end++;
      }
      const following = character(end);
      const numeric = digit.test(following) && (digit.test(previous) ||
        (character(end - 1) === '.' && (end > index + 1 || !word.test(previous))));
      const initials = current === '.' && end === index + 1 && /^[A-Z]$/.test(previous) &&
        !word.test(character(index - 2)) && /^[A-Z]$/.test(following) && !word.test(character(end + 1));
      // The last diagnostic in a punctuation group owns its one space, even when ASCII marks follow it.
      for (let member = index; member < end; member++) {
        warn(member, member === lastWarning && !numeric && !initials && opensPhrase.test(following)
          ? {at: visible[end].spaceBefore, side: 'after'} : undefined);
      }
      index = end;
      continue;
    }
    const following = character(index + 1);
    let space: Spacing | undefined;
    if ((current === '(' || current === '[') && word.test(previous) && !digit.test(previous) && opensPhrase.test(following)) {
      space = {at: visible[index].spaceBefore, side: 'before'};
    } else if ((current === ')' || current === ']') && opensPhrase.test(following) && !(digit.test(previous) && digit.test(following))) {
      space = {at: visible[index + 1].spaceBefore, side: 'after'};
    }
    warn(index, space);
    index++;
  }
}

// Offsets are UTF-16 and relative to the editable entry body, with its original or projected line endings.
export function punctuationWarnings(file: string, id: string, body: string): PunctuationWarning[] {
  if (file.toLowerCase() !== 'english.txt' || isDialogueMetadata(id) || !hasPunctuation.test(body)) return [];
  const warnings: PunctuationWarning[] = [];
  for (const {visible, firstOpen, lastClose} of visibleDialogueLines(body)) {
    appendWarnings(visible, firstOpen, lastClose, warnings);
  }
  return warnings;
}

export function* visibleDialogueLines(body: string, portraitMask = ' ') {
  let inCommand = false;
  for (const {text, from} of authoredDialogueLines(body)) {
    // The game expands portrait shorthand before interpreting brace commands.
    // Mask it with equal-length text so match offsets still refer to the authored line.
    const line = text.replace(portraitShorthand, match => portraitMask.repeat(match.length));
    const firstOpen = text.search(/[\[［【〔]/);
    const lastClose = Math.max(text.lastIndexOf(']'), text.lastIndexOf('］'), text.lastIndexOf('】'), text.lastIndexOf('〕'));
    const visible: VisibleCharacter[] = [];
    let start = 0;
    let spaceBefore: number | undefined;
    if (inCommand) {
      start = line.indexOf('}') + 1;
      if (!start) continue;
      inCommand = false;
    }
    // Include unknown and unfinished commands. Neither their names nor arguments are display text.
    const syntax = /\{[^}]*(?:\}|$)|:([^:\s{}]+):/g;
    syntax.lastIndex = start;
    function append(end: number) {
      let offset = from + start;
      for (const text of line.slice(start, end)) {
        visible.push({text, offset, spaceBefore: spaceBefore ?? offset});
        offset += text.length;
        spaceBefore = undefined;
      }
    }
    for (let match; (match = syntax.exec(line));) {
      append(match.index);
      const formatting = inlineFormatting(match[0]);
      // Put added whitespace after closing tags and before opening tags wherever possible.
      if (formatting === 'close' && (spaceBefore === undefined || spaceBefore === from + match.index)) spaceBefore = from + syntax.lastIndex;
      if (formatting === 'open') spaceBefore ??= from + match.index;
      if (!formatting) {
        // Breaks, commands with unknown effects, and expansions stop spacing lookaround.
        visible.push({text: '', offset: from + match.index, spaceBefore: from + match.index});
        spaceBefore = undefined;
      }
      start = syntax.lastIndex;
      inCommand = match[0].startsWith('{') && !match[0].endsWith('}');
    }
    append(line.length);
    yield {visible, text, from, firstOpen: firstOpen < 0 ? -1 : from + firstOpen, lastClose: from + lastClose};
  }
}
