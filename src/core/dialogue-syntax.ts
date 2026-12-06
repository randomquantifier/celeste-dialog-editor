import {sourceLines} from './document.ts';

export const languageHeaders = new Set(['language', 'font', 'split_regex', 'commas', 'periods', 'icon', 'order']);
export const isDialogueMetadata = (id: string) => languageHeaders.has(id.toLowerCase()) || id.toLowerCase() === 'begin';
export const portraitShorthand = /\[([^\[\\]*(?:\\.[^\]\\]*)*)\]/g;
export const newDialogueIdPattern = /^[A-Za-z_][A-Za-z_0-9]*$/;

export function* authoredDialogueLines(body: string) {
  for (const line of sourceLines(body)) {
    const text = line.text.trim();
    const continuation = line.from > 0;
    if (!text || (continuation && text.startsWith('#'))) continue;
    yield {text, continuation, from: line.from + line.text.length - line.text.trimStart().length};
  }
}
