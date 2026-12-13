import {punctuationWarnings} from './punctuation.ts';
import type {PunctuationWarning} from './punctuation.ts';
import type {SpacingWarning} from './ascii-spacing.ts';
import type {SourceSpan} from './document.ts';

export const severities = ['error', 'warning', 'info'] as const;
export type Severity = typeof severities[number];
export type ScanScope = 'entry' | 'language' | 'mod';
export type TranslationSettings = {enabled: boolean; reference: string; targets: readonly string[]};
export const defaultTranslations: TranslationSettings = {enabled: false, reference: '', targets: []};
export type DiagnosticSettings = {fullWidth: boolean; spacing: boolean; glyphs: boolean; commands: boolean; duplicates: boolean};
export type MissingGlyphWarning = {
  rule: 'missing-glyph';
  severity: 'warning';
  character: string;
  from: number;
  to: number;
  fix?: never;
  replacement?: 'case' | 'pool';
  occurrences: readonly {from: number; to: number; source: SourceSpan}[];
};
export type CommandWarning = {
  rule: 'command-validation'; severity: 'warning'; from: number; to: number;
  command: string; issue: 'unclosed' | 'unexpected-arguments' | 'anchor' | 'space' | 'scale-number' | 'scale-range' | 'obfuscation-number' | 'missing-argument' | 'reference-padding'; fix?: never;
};
export type Warning = PunctuationWarning | SpacingWarning | MissingGlyphWarning | CommandWarning;

export type TextFinding = {
  language: string;
  id: string;
  body: string;
  line: number;
  column: number;
} & Warning;

export type DuplicateFinding = {
  rule: 'duplicate-dialogue-id'; severity: 'error'; language: string; id: string;
  indices: readonly number[]; fix?: never;
};
export type TranslationFinding = {
  rule: 'missing-translation'; severity: 'info'; language: string; id: string; reference: string; fix?: never;
};
export type Finding = TextFinding | DuplicateFinding | TranslationFinding;

export function ruleEnabled(rule: Finding['rule'], settings: DiagnosticSettings, translations?: TranslationSettings) {
  switch (rule) {
    case 'full-width-punctuation': return settings.fullWidth;
    case 'ascii-punctuation-spacing': return settings.spacing;
    case 'missing-glyph': return settings.glyphs;
    case 'command-validation': return settings.commands;
    case 'duplicate-dialogue-id': return settings.duplicates;
    case 'missing-translation': return translations?.enabled === true;
  }
}

// Body offsets match the CodeMirror projection, including on disk scans.
export function entryFindings(language: string, id: string, body: string,
  warnings: readonly Warning[] = punctuationWarnings(language, id, body)): TextFinding[] {
  let line = 1;
  let lineStart = 0;
  let nextBreak = body.indexOf('\n');
  return warnings.map(warning => {
    if (warning.from < lineStart) {
      line = 1;
      lineStart = 0;
      nextBreak = body.indexOf('\n');
    }
    while (nextBreak !== -1 && nextBreak < warning.from) {
      line++;
      lineStart = nextBreak + 1;
      nextBreak = body.indexOf('\n', lineStart);
    }
    return {...warning, language, id, body, line, column: warning.from - lineStart + 1};
  });
}

export function diagnosticCounts(findings: readonly {severity: Severity}[]) {
  const counts = {error: 0, warning: 0, info: 0};
  for (const {severity} of findings) counts[severity]++;
  return counts;
}

export function missingCharacterList(findings: readonly Finding[]) {
  return [...new Set(findings.flatMap(finding => finding.rule === 'missing-glyph' && !finding.replacement ? [finding.character] : []))]
    .sort((left, right) => left.codePointAt(0)! - right.codePointAt(0)!).join('');
}
