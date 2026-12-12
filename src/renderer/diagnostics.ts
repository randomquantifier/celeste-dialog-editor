import {useEffect, useRef, useState} from 'react';
import type {DialogueDocument, Entry} from '../core/document.ts';
import {isDialogueMetadata} from '../core/dialogue-syntax.ts';
import {entryFindings} from '../core/diagnostics.ts';
import type {DiagnosticSettings, Finding, ScanScope, Warning} from '../core/diagnostics.ts';
import type {ProjectInfo} from '../shared.ts';
import {LanguageSession, mapEntry} from './session.ts';
import {spacingWarnings} from '../core/ascii-spacing.ts';
import {punctuationWarnings} from '../core/punctuation.ts';
import {commandWarnings, duplicateFinding} from '../core/structural-diagnostics.ts';
import {hasUncoveredText, missingCharacters} from '../core/glyphs.ts';
import type {FontCoverageLookup, GlyphCoverage} from '../core/glyphs.ts';
import type {Language} from '../core/dialogue.ts';
import type {PunctuationWarning} from '../core/punctuation.ts';

const checksLanguage = (file: string) => file.toLowerCase() === 'english.txt';
const normalizeBody = (body: string) => body.replace(/\r\n?/g, '\n');
const debounce = 110;

export class EntryProblems {
  private entry?: {file: string; id: string; body: () => string; warnings: readonly PunctuationWarning[]};
  private readonly listeners = new Set<() => void>();
  snapshot = () => this.entry;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {this.listeners.delete(listener);};
  };

  update(file: string, id: string, body: () => string, warnings: readonly PunctuationWarning[]) {
    if (!warnings.length && !this.entry) return;
    this.entry = warnings.length ? {file, id, body, warnings} : undefined;
    for (const listener of this.listeners) listener();
  }
}

export type ScanRequest = {
  scope: Exclude<ScanScope, 'entry'>;
  files: string[];
  controller: AbortController;
  refresh: boolean;
};

type FileResult = {
  document: DialogueDocument;
  findings: Map<string, Finding[]>;
  duplicates: Finding[];
  references: Map<string, ReadonlySet<string>>;
  callers: Map<string, Set<string>>;
  fontUnavailable: boolean;
};
export type CoverageState = FontCoverageLookup | null | undefined;

type ScanResult = {
  request: ScanRequest;
  settings: DiagnosticSettings;
  coverage: CoverageState;
  findings: Finding[];
  failed: string[];
  fontUnavailable: string[];
  phase: 'scanning' | 'complete' | 'cancelled';
};

type EntryInput = {raw: string; from: number};
type FontInputs = {language: Language; coverage: GlyphCoverage};

function entryInput(document: DialogueDocument, entry: Entry, session?: LanguageSession): EntryInput {
  return session?.snapshot() === document ? session.entryBodyInfo(entry.id)! :
    {raw: document.text.slice(entry.body.from, entry.body.to), from: entry.body.from};
}

async function fontInputs(session: LanguageSession, document: DialogueDocument, lookup: FontCoverageLookup) {
  const language = session.language(document);
  const coverage = await lookup(language);
  return coverage ? {language, coverage} : undefined;
}

function analyzeEntry(file: string, id: string, input: EntryInput, settings: DiagnosticSettings, font?: FontInputs) {
  const body = normalizeBody(input.raw);
  const warnings: Warning[] = settings.fullWidth ? punctuationWarnings(file, id, body) : [];
  if (settings.spacing) warnings.push(...spacingWarnings(file, id, body));
  if (settings.commands) warnings.push(...commandWarnings(id, body));
  let references: ReadonlySet<string> | undefined;
  if (font && (body.includes('{+') || hasUncoveredText(body, font.coverage))) {
    const glyphs = missingCharacters(font.language, id, font.coverage);
    references = glyphs.references;
    if (glyphs.missing.length) {
      const projection = body !== input.raw ? mapEntry(input.raw) : undefined;
      const local = (offset: number) => projection?.editorOffset(offset - input.from) ?? offset - input.from;
      for (const {character, occurrences} of glyphs.missing) {
        const locations = occurrences.map(({source, anchor}) => ({from: local(anchor.from), to: local(anchor.to), source}))
          .filter(({from, to}) => from >= 0 && to <= body.length);
        if (locations.length) warnings.push({rule: 'missing-glyph', severity: 'warning', character,
          from: locations[0].from, to: locations[0].to, occurrences: locations});
      }
    }
  }
  warnings.sort((left, right) => left.from - right.from);
  return {findings: warnings.length ? entryFindings(file, id, body, warnings) : [], references};
}

async function analyzeWithReplacements(file: string, id: string, input: EntryInput, settings: DiagnosticSettings, font?: FontInputs) {
  const result = analyzeEntry(file, id, input, settings, font);
  const check = font?.coverage.replacements;
  if (!font || !check || !settings.glyphs) return result;
  const opener = /\{\s*femto_(?:caseshift|obfuscated)(?=\s|})/;
  if (!opener.test(input.raw) && ![...(result.references ?? [])].some(key => opener.test(font.language.entries.get(key) ?? ''))) return result;
  const issues = await check(font.language, id);
  if (!issues.length) return result;
  const body = normalizeBody(input.raw);
  const projection = body === input.raw ? undefined : mapEntry(input.raw);
  const local = (offset: number) => projection?.editorOffset(offset - input.from) ?? offset - input.from;
  const seen = new Set<string>();
  const warnings: Warning[] = [];
  for (const {origin, character, cause} of issues) {
    const anchor = origin.via[0]?.source ?? origin.source;
    const from = local(anchor.from), to = local(anchor.to);
    const key = [from, to, character, cause].join('/');
    if (from < 0 || to > body.length || seen.has(key)) continue;
    seen.add(key);
    warnings.push({rule: 'missing-glyph', severity: 'warning', replacement: cause, character, from, to,
      occurrences: [{from, to, source: origin.source}]});
  }
  warnings.sort((left, right) => left.from - right.from);
  result.findings.push(...entryFindings(file, id, body, warnings));
  result.findings.sort((left, right) => left.from - right.from);
  return result;
}

function updateEntry(result: FileResult, key: string, analysis: ReturnType<typeof analyzeEntry>) {
  for (const reference of result.references.get(key) ?? []) {
    const callers = result.callers.get(reference);
    callers?.delete(key);
    if (!callers?.size) result.callers.delete(reference);
  }
  result.references.delete(key);
  result.findings.delete(key);
  if (analysis.findings.length) result.findings.set(key, analysis.findings);
  if (!analysis.references?.size) return;
  result.references.set(key, analysis.references);
  for (const reference of analysis.references) {
    let callers = result.callers.get(reference);
    if (!callers) result.callers.set(reference, callers = new Set());
    callers.add(key);
  }
}

export function useEntrySupplemental(file: string, id: string, session: LanguageSession | undefined,
  settings: DiagnosticSettings, coverage: CoverageState, active: boolean) {
  const [result, setResult] = useState<{session: LanguageSession; file: string; id: string;
    settings: DiagnosticSettings; coverage: CoverageState; findings: Finding[]; fontUnavailable: boolean}>();
  const spacing = settings.spacing && checksLanguage(file);
  const glyphs = settings.glyphs && coverage !== undefined;
  const {commands, duplicates} = settings;
  useEffect(() => {
    if (!active || !session || !session.document.getEntry(id) || (!spacing && !glyphs && !commands && !duplicates)) return;
    const target = session;
    const supplemental = {fullWidth: false, spacing, glyphs, commands, duplicates};
    let disposed = false;
    let published = false;
    let references: ReadonlySet<string> | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const publish = (findings: Finding[], fontUnavailable: boolean) => {
      const hasResult = Boolean(findings.length || fontUnavailable);
      if (published || hasResult) setResult(hasResult ?
        {session: target, file, id, settings, coverage, findings, fontUnavailable} : undefined);
      else setResult(previous => previous?.session === target && previous.file === file &&
        previous.id === id && previous.settings === settings && previous.coverage === coverage ? undefined : previous);
      published = hasResult;
    };
    async function analyze() {
      const document = target.snapshot();
      const entry = document.getEntry(id);
      if (!entry) return;
      const input = entryInput(document, entry, target);
      const text = analyzeEntry(file, entry.id, input, supplemental).findings;
      const indices = duplicates && document.duplicateIndices.get(id.toLowerCase());
      const group = indices ? duplicateFinding(file, document, indices) : undefined;
      const findings = group ? [group, ...text] : text;
      publish(findings, glyphs && !coverage);
      if (!glyphs || !coverage) return;
      let font: FontInputs | undefined;
      try {font = await fontInputs(target, document, coverage);}
      catch { /* An invalid language header leaves coverage unavailable. */ }
      if (disposed || target.snapshot() !== document) return;
      const analysis = await analyzeWithReplacements(file, entry.id, input, {fullWidth: false, spacing: false, glyphs, commands: false, duplicates: false}, font);
      if (disposed || target.snapshot() !== document) return;
      references = analysis.references;
      if (!font || analysis.findings.length) {
        const bodyFindings = [...text, ...analysis.findings].sort((a, b) => a.from - b.from);
        publish(group ? [group, ...bodyFindings] : bodyFindings, !font);
      }
    }
    timer = setTimeout(() => void analyze(), 0);
    const unsubscribe = target.subscribe(changed => {
      if (changed !== undefined && changed !== id.toLowerCase() && !references?.has(changed)) return;
      if (published) {
        setResult(undefined);
        published = false;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void analyze(), debounce);
    });
    return () => {disposed = true; clearTimeout(timer); unsubscribe();};
  }, [file, id, session, settings, coverage, active, spacing, glyphs, commands, duplicates]);
  return active && result?.session === session && result?.file === file && result.id === id &&
    result.settings === settings && result.coverage === coverage ? result : undefined;
}

const pause = () => new Promise<void>(resolve => setTimeout(resolve, 0));

async function scanFile(file: string, document: DialogueDocument, session: LanguageSession,
  settings: DiagnosticSettings, lookup: CoverageState, current: () => boolean) {
  let font: FontInputs | undefined;
  if (settings.glyphs && lookup) {
    try {font = await fontInputs(session, document, lookup);}
    catch { /* An invalid language header leaves coverage unavailable. */ }
  }
  if (!current()) return;
  const result: FileResult = {document, findings: new Map(), duplicates: [], references: new Map(), callers: new Map(),
    fontUnavailable: settings.glyphs && lookup !== undefined && !font};
  let deadline = performance.now() + 6;
  let batchSize = 0;
  for (const entry of document.entries) {
    if (document.getEntry(entry.id) === entry && !isDialogueMetadata(entry.id)) {
      const indices = settings.duplicates && document.duplicateIndices.get(entry.id.toLowerCase());
      if (indices) {
        const group = duplicateFinding(file, document, indices);
        if (group) result.duplicates.push(group);
      }
      const analysis = await analyzeWithReplacements(file, entry.id, entryInput(document, entry, session), settings, font);
      updateEntry(result, entry.id.toLowerCase(), analysis);
    }
    if (!current()) return;
    if (++batchSize >= 128 || performance.now() >= deadline) {
      await pause();
      if (!current()) return;
      deadline = performance.now() + 6;
      batchSize = 0;
    }
  }
  return result;
}

export function useWideProblems(project: ProjectInfo | undefined, request: ScanRequest | undefined,
  sessions: ReadonlyMap<string, LanguageSession>, settings: DiagnosticSettings, coverage: CoverageState) {
  const enabled = settings.fullWidth || settings.spacing || settings.glyphs || settings.commands || settings.duplicates;
  const cache = useRef(new Map<string, FileResult>());
  const inputs = useRef<{settings: DiagnosticSettings; coverage: CoverageState}>(undefined);
  const lastRequest = useRef<ScanRequest>(undefined);
  const [result, setResult] = useState<ScanResult>();
  useEffect(() => {
    if (inputs.current?.settings !== settings || inputs.current?.coverage !== coverage) {
      cache.current.clear();
      inputs.current = {settings, coverage};
    }
    if (!project || !request || !enabled) return;
    const {controller: {signal}} = request;
    if (request.refresh && lastRequest.current !== request) {
      for (const file of request.files) cache.current.delete(file);
    }
    lastRequest.current = request;
    const allLanguages = settings.commands || settings.duplicates || (settings.glyphs && coverage !== undefined);
    const files = allLanguages ? request.files : request.files.filter(checksLanguage);
    const visible = new Map<string, FileResult>();
    const failed = new Set<string>();
    const pending = new Map<string, Set<string>>();
    const rebuild = new Set<string>();
    const unsubscribes: (() => void)[] = [];
    let disposed = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout>;
    const current = () => !disposed && !signal.aborted;
    const publish = (phase: ScanResult['phase']) => {
      if (disposed) return;
      const findings: Finding[] = [];
      for (const file of files) {
        const result = visible.get(file);
        if (!result) continue;
        for (const duplicate of result.duplicates) findings.push(duplicate);
        for (const group of result.findings.values()) findings.push(...group);
      }
      const fontUnavailable = files.filter(file => visible.get(file)?.fontUnavailable);
      setResult({request, settings, coverage, findings, failed: [...failed], fontUnavailable, phase});
    };

    for (const file of files) {
      const session = sessions.get(file);
      const cached = cache.current.get(file);
      if (cached && (!session || cached.document === session.snapshot())) visible.set(file, cached);
      else rebuild.add(file);
      if (!session) continue;
      unsubscribes.push(session.subscribe(id => {
        const previous = visible.get(file);
        if (id === undefined) {
          rebuild.add(file);
          visible.delete(file);
          pending.delete(file);
          if (previous) publish(signal.aborted ? 'cancelled' : 'scanning');
        } else {
          const ids = pending.get(file) ?? new Set<string>();
          pending.set(file, ids);
          ids.add(id);
          const affected = [id, ...(previous?.callers.get(id) ?? [])];
          for (const caller of affected) ids.add(caller);
          let removed = false;
          for (const caller of affected) if (previous?.findings.delete(caller)) removed = true;
          if (removed) publish(signal.aborted ? 'cancelled' : 'scanning');
        }
        cache.current.delete(file);
        clearTimeout(timer);
        if (current()) timer = setTimeout(() => void scan(), debounce);
      }));
    }

    async function scan() {
      if (running || !current()) return;
      running = true;
      if (rebuild.size || pending.size) publish('scanning');
      while (current() && (rebuild.size || pending.size)) {
        const file = (rebuild.values().next().value ?? pending.keys().next().value)!;
        const session = sessions.get(file);
        const full = rebuild.delete(file);
        const edits = pending.get(file);
        pending.delete(file);
        try {
          const snapshot = session?.snapshot();
          let next = visible.get(file);
          if (full || !next) {
            const source = session ?? new LanguageSession(await window.editor.readLanguage(project!.id, file));
            if (!current()) break;
            next = await scanFile(file, snapshot ?? source.document, source, settings, coverage, current);
            if (!next || !current()) break;
            if (rebuild.has(file)) continue;
            // Mutations during the scan invalidate the edited entry and any discovered callers.
            const dirty = pending.get(file);
            for (const id of [...(dirty ?? [])]) {
              for (const caller of next.callers.get(id) ?? []) dirty!.add(caller);
            }
            for (const id of dirty ?? []) next.findings.delete(id);
          } else if (edits && session && snapshot) {
            let font: FontInputs | undefined;
            if (settings.glyphs && coverage) {
              try {font = await fontInputs(session, snapshot, coverage);}
              catch { /* An invalid language header leaves coverage unavailable. */ }
            }
            if (!current()) break;
            if (rebuild.has(file)) continue;
            if (session.snapshot() !== snapshot) {
              const dirty = pending.get(file) ?? new Set<string>();
              for (const id of edits) dirty.add(id);
              pending.set(file, dirty);
              continue;
            }
            for (const id of edits) {
              const entry = snapshot.getEntry(id);
              const analysis = entry && !isDialogueMetadata(entry.id)
                ? await analyzeWithReplacements(file, entry.id, entryInput(snapshot, entry, session), settings, font) : {findings: [], references: undefined};
              if (!current()) return;
              if (session.snapshot() !== snapshot) {
                const dirty = pending.get(file) ?? new Set<string>();
                for (const edited of edits) dirty.add(edited);
                pending.set(file, dirty);
                break;
              }
              updateEntry(next, id, analysis);
            }
            if (session.snapshot() !== snapshot) continue;
            next = {...next, document: snapshot, fontUnavailable: settings.glyphs && coverage !== undefined && !font};
          }
          if (!next) continue;
          visible.set(file, next);
          if (!pending.has(file)) cache.current.set(file, next);
          failed.delete(file);
        } catch {
          if (!current()) break;
          visible.delete(file);
          cache.current.delete(file);
          failed.add(file);
        }
      }
      running = false;
      if (current()) publish('complete');
    }

    const cancel = () => {clearTimeout(timer); publish('cancelled');};
    signal.addEventListener('abort', cancel, {once: true});
    if (signal.aborted) cancel();
    else timer = setTimeout(() => void scan(), 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [project, request, sessions, enabled, settings, coverage]);
  return enabled && result && result.request === request && result.settings === settings && result.coverage === coverage ? result : undefined;
}
