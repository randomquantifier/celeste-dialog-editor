import {isDialogueMetadata} from './dialogue-syntax.ts';
import type {TextEdit} from './document.ts';
import {visibleDialogueLines} from './punctuation.ts';

export type SpacingWarning = {
  rule: 'ascii-punctuation-spacing';
  severity: 'warning';
  from: number;
  to: number;
  character: string;
  kind: 'before' | 'after';
  fix?: TextEdit;
};

const punctuation = /^[,.!?:;]$/;
const anyPunctuation = /^[,.!?:;。．｡，、､！？：；]$/;
const letter = /^\p{L}$/u;
const digit = /^\p{Nd}$/u;
const horizontal = /^[ \t]$/;
const abbreviation = /^(?:mr|mrs|ms|dr|prof|st|jr|sr|mt|etc|vs|fig|no|approx|inc|ltd|dept|rev|est|min|max)$/i;

// Periods before a lowercase word can belong to a host name or a filename.
const protectedToken = /(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:)[^\s{}<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:[a-z]\.){2,}|\b[\w-]+\.(?:com|org|net|edu|gov|io|dev|app|txt|zip|exe|png)\b/gi;

export function spacingWarnings(file: string, id: string, body: string): SpacingWarning[] {
  if (file.toLowerCase() !== 'english.txt' || isDialogueMetadata(id) || !/[,.!?:;]/.test(body)) return [];
  const warnings: SpacingWarning[] = [];
  for (const {visible, text, from} of visibleDialogueLines(body, '\0')) {
    const protectedRanges = [...text.matchAll(protectedToken)].map(match => [from + match.index, from + match.index + match[0].length]);
    const char = (index: number) => visible[index]?.text ?? '';
    let protection = 0;
    for (let index = 0; index < visible.length;) {
      if (!anyPunctuation.test(char(index))) {index++; continue;}
      const start = index++;
      while (anyPunctuation.test(char(index))) index++;
      const end = index;
      const offset = visible[start].offset;
      while (protectedRanges[protection]?.[1] <= offset) protection++;
      const group = visible.slice(start, end);
      if (protectedRanges[protection]?.[0] <= group.at(-1)!.offset || group.some(item => !punctuation.test(item.text))) continue;

      let firstSpace = start;
      while (horizontal.test(char(firstSpace - 1))) firstSpace--;
      const before = char(firstSpace - 1);
      const after = char(end);
      const numeric = digit.test(before) || digit.test(after);
      if (firstSpace < start && !numeric && (letter.test(before) || /^[)”’"]$/.test(before))) {
        const from = visible[firstSpace].offset;
        const to = visible[start - 1].offset + 1;
        warnings.push({rule: 'ascii-punctuation-spacing', severity: 'warning', from, to, character: char(start), kind: 'before',
          fix: to - from === start - firstSpace ? {from, to, text: ''} : undefined});
      }
      if (numeric || !letter.test(before) || !/^[\p{L}(“‘"]$/u.test(after)) continue;
      const marks = group.map(item => item.text).join('');
      if (marks.includes('.')) {
        if (marks !== '.' || !/^\p{Lu}$/u.test(after)) continue;
        let wordStart = firstSpace;
        while (letter.test(char(wordStart - 1))) wordStart--;
        const precedingWord = visible.slice(wordStart, firstSpace).map(item => item.text).join('');
        if (precedingWord.length < 2 || abbreviation.test(precedingWord) ||
            /^\p{Lu}{2,}$/u.test(precedingWord) || char(wordStart - 1) === '.') continue;
      }
      const last = visible[end - 1];
      const at = visible[end].spaceBefore;
      warnings.push({rule: 'ascii-punctuation-spacing', severity: 'warning', from: last.offset, to: last.offset + 1,
        character: last.text, kind: 'after', fix: {from: at, to: at, text: ' '}});
    }
  }
  return warnings;
}
