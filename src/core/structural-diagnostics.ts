import {authoredDialogueLines, isDialogueMetadata, referenceTarget, portraitShorthand, obfuscation, textScale} from './dialogue-syntax.ts';
import type {DialogueDocument, Entry} from './document.ts';
import type {CommandWarning, DuplicateFinding, TranslationFinding} from './diagnostics.ts';

const noArguments = new Set(['n', 'break', '~', '/~', '*', '/*', '!', '/!', 'big', '/big', '/>>', 'left', 'right']);
const recognized = new Set([...noArguments, 'anchor', 's', 'savedata', '^', '/^',
  'femto_obfuscated', '/femto_obfuscated', 'femto_caseshift', '/femto_caseshift']);

export function commandWarnings(id: string, body: string): CommandWarning[] {
  if (!body.includes('{') || isDialogueMetadata(id)) return [];
  const warnings: CommandWarning[] = [];
  let from = 0;
  let command = '';
  let depth = 0;
  let nested = false;
  function validate(to: number, unclosed = false) {
    if (nested) return;
    if (command.startsWith('+')) {
      const target = referenceTarget('{' + command + '}')!;
      const issue = unclosed ? 'unclosed' : !target ? 'missing-argument'
        : /\p{White_Space}$/u.test(target) ? 'reference-padding' : undefined;
      if (issue) warnings.push({rule: 'command-validation', severity: 'warning', command: '+', from, to, issue});
      return;
    }
    const [name, ...args] = command.trim().split(/\s+/);
    if (!recognized.has(name)) return;
    const issue = unclosed ? 'unclosed'
      : name === 'femto_obfuscated' && obfuscation(args).invalid ? 'obfuscation-number'
      : name === '^' ? textScale(args[0]).issue
      : noArguments.has(name) && args.length ? 'unexpected-arguments'
      : name === 'anchor' && (!args[0] || !/^(?:top|middle|bottom|[+-]?\d+)$/i.test(args[0])) ? 'anchor'
      : name === 's' && args[0] && !/^[+-]?\d+$/.test(args[0]) ? 'space'
      : name === 'savedata' && !args[0] ? 'missing-argument'
      : undefined;
    if (issue) warnings.push({rule: 'command-validation', severity: 'warning', command: name, from, to, issue});
  }
  for (const line of authoredDialogueLines(body)) {
    const text = line.text.replace(portraitShorthand, match => ' '.repeat(match.length));
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '{' && text[i - 1] !== '\\') {
        if (!depth) {from = line.from + i; command = ''; nested = false;}
        else nested = true;
        depth++;
      } else if (depth && char === '}') {
        if (--depth === 0) validate(line.from + i + 1);
      } else if (depth && !nested) command += char;
    }
    if (depth && !nested) command += ' ';
  }
  if (depth) validate(body.trimEnd().length, true);
  return warnings;
}

export function duplicateFinding(file: string, document: DialogueDocument, indices: readonly number[]): DuplicateFinding | undefined {
  if (isDialogueMetadata(document.entries[indices.at(-1)!].id)) return;
  return {rule: 'duplicate-dialogue-id', severity: 'error', language: file,
    id: document.entries[indices.at(-1)!].id, indices};
}

export function missingTranslation(reference: string, entry: Entry, language: string, target: DialogueDocument): TranslationFinding | undefined {
  if (isDialogueMetadata(entry.id) || target.getEntry(entry.id)) return;
  return {rule: 'missing-translation', severity: 'info', id: entry.id, reference, language};
}
