import {analyze, effects, valueAt} from './format.ts';
import type {Effect} from './format.ts';
import type {Span} from './widgets.ts';

export type TextRun = Span & {attributes: Partial<Record<Effect, string | true>>};

// Derived from effective values. A gap made solely of hidden formatting tags
// does not separate equal runs, but a visible command or reference does.
export function textRuns(source: string, {tokens, text} = analyze(source)): TextRun[] {
  const runs: TextRun[] = [];
  let tokenIndex = 0;
  let previousKey = '';
  for (const {from, to, style} of text) {
    while (tokens[tokenIndex]?.to <= from) tokenIndex++;
    if (tokens[tokenIndex]?.from === from) continue; // References expand in preview, but are widgets here.
    const attributes: TextRun['attributes'] = {};
    for (const effect of effects) {
      const value = valueAt(style, effect);
      if (value) attributes[effect] = value;
    }
    const key = JSON.stringify(attributes);
    const previous = runs.at(-1);
    if (previous && previousKey === key) {
      let start = from;
      for (let i = tokenIndex - 1; start > previous.to && tokens[i]?.format && tokens[i].to === start; i--) {
        start = tokens[i].from;
      }
      if (start === previous.to) {previous.to = to; continue;}
    }
    runs.push({from, to, attributes});
    previousKey = key;
  }
  return runs;
}
