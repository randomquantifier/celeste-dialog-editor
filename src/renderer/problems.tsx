import {useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import type {PointerEvent, ReactNode} from 'react';
import {diagnosticCounts, entryFindings, missingCharacterList, severities} from '../core/diagnostics.ts';
import type {CommandWarning, DiagnosticSettings, Finding, ScanScope, TranslationSettings} from '../core/diagnostics.ts';
import type {ProjectInfo} from '../shared.ts';
import {useEntrySupplemental, useWideProblems} from './diagnostics.ts';
import type {CoverageState, EntryProblems, ScanRequest} from './diagnostics.ts';
import {t} from './language.ts';
import {punctuationMessage} from './punctuation.ts';
import type {LanguageSession} from './session.ts';
import {useVirtualRows} from './virtual-rows.ts';
import {useTranslationProblems} from './translation-problems.ts';
import {newDialogueIdPattern} from '../core/dialogue-syntax.ts';

const scopeNames = {entry: 'Current Entry', language: 'Current Language', mod: 'Entire Mod'} as const;
const severityNames = {error: 'Error', warning: 'Warning', info: 'Info'} as const;
const fileLabel = (file: string) => file.replace(/\.txt$/i, '');
const noFindings: readonly Finding[] = [];
const ruleNames = {'full-width-punctuation': 'Full-width punctuation',
  'ascii-punctuation-spacing': 'ASCII punctuation spacing', 'missing-glyph': 'Missing glyphs',
  'command-validation': 'Command validation', 'duplicate-dialogue-id': 'Duplicate dialogue IDs',
  'missing-translation': 'Missing translations'} as const;
const commandMessages: Record<CommandWarning['issue'], string> = {
  unclosed: 'Unclosed command “{command}”.',
  'unexpected-arguments': '“{command}” does not take arguments.',
  anchor: '“{command}” expects Top, Middle, or Bottom.',
  'obfuscation-number': 'Invalid obfuscation value. Preview uses 50.',
  'scale-number': 'Invalid text scale. Preview uses 0.',
  'scale-range': 'Text scale exceeds preview precision. Preview uses 1.',
  space: '“{command}” expects an integer spacing value.',
  'reference-padding': 'Trailing whitespace is part of the reference ID and prevents lookup.',
  'missing-argument': '“{command}” requires an argument.',
};
const noSubscribe = () => () => {};
const noSnapshot = () => undefined;

type Props = {
  project?: ProjectInfo;
  sources: ReadonlyMap<string, LanguageSession>;
  primary: string;
  secondary: string;
  active: string;
  id: string;
  settings: DiagnosticSettings;
  translations: TranslationSettings;
  coverage: CoverageState;
  live: readonly [EntryProblems, EntryProblems];
  open: boolean;
  setOpen: (open: boolean) => void;
  busy: boolean;
  message: ReactNode;
  unsaved: ReactNode;
  navigate: (finding: Finding, fix: boolean, definition?: number) => void;
  openFontGenerator?: () => void;
};

export function ProblemsDock({project, sources, primary, secondary, active, id, settings, translations, coverage, live, open, setOpen, busy, message, unsaved, navigate, openFontGenerator}: Props) {
  const [height, setHeight] = useState(27);
  const [request, setRequest] = useState<ScanRequest>();
  const [rule, setRule] = useState('');
  const [language, setLanguage] = useState('');
  const [severity, setSeverity] = useState('');
  const [copy, setCopy] = useState<{text: string; manual: boolean; kind: 'report' | 'characters'}>();
  const footer = useRef<HTMLElement>(null);
  const report = useRef<HTMLTextAreaElement>(null);
  const resizeDrag = useRef<AbortController>(undefined);
  useEffect(() => () => resizeDrag.current?.abort(), []);
  useLayoutEffect(() => {
    if (!copy?.manual) return;
    report.current?.focus();
    report.current?.select();
  }, [copy]);
  const scope: ScanScope = request?.scope ?? 'entry';
  const textEnabled = settings.fullWidth || settings.spacing || settings.glyphs || settings.commands || settings.duplicates;
  const enabled = textEnabled || translations.enabled;
  const showEntry = settings.fullWidth && scope === 'entry';
  const first = useSyncExternalStore(showEntry ? live[0].subscribe : noSubscribe, showEntry ? live[0].snapshot : noSnapshot);
  const second = useSyncExternalStore(showEntry ? live[1].subscribe : noSubscribe, showEntry ? live[1].snapshot : noSnapshot);
  const entry = useMemo(() => [
    ...(first?.file === primary && first.id === id ? entryFindings(primary, id, first.body(), first.warnings) : noFindings),
    ...(second?.file === secondary && second.id === id ? entryFindings(secondary, id, second.body(), second.warnings) : noFindings),
  ], [first, second, primary, secondary, id]);
  const primaryMore = useEntrySupplemental(primary, id, sources.get(primary), settings, coverage, scope === 'entry');
  const secondaryMore = useEntrySupplemental(secondary, id, sources.get(secondary), settings, coverage, scope === 'entry');
  const current = useMemo(() => [...entry, ...(primaryMore?.findings ?? []), ...(secondaryMore?.findings ?? [])],
    [entry, primaryMore, secondaryMore]);
  const scan = useWideProblems(project, request, sources, settings, coverage);
  const translated = useTranslationProblems(project, sources, translations, request, id);
  const textFindings = scope === 'entry' ? current : scan?.findings ?? noFindings;
  const findings = useMemo(() => translated?.findings.length ? [...textFindings, ...translated.findings] : textFindings,
    [textFindings, translated]);
  const unavailable = scope === 'entry'
    ? [primaryMore, secondaryMore].flatMap(item => item?.fontUnavailable ? [item.file] : [])
    : scan?.fontUnavailable ?? [];
  const counts = useMemo(() => diagnosticCounts(findings), [findings]);
  const visible = useMemo(() => findings.filter(row => (!rule || row.rule === rule) &&
    (!language || row.language === language) && (!severity || row.severity === severity)), [findings, rule, language, severity]);
  const status = t('{errors} errors, {warnings} warnings, {info} info', {
    errors: counts.error, warnings: counts.warning, info: counts.info,
  });
  const scanning = (!!request && textEnabled && (!scan || scan.phase === 'scanning')) || translated?.phase === 'scanning';
  const failed = [...new Set([...(scan?.failed ?? []), ...(translated?.failed ?? [])])];
  const scanState = !enabled ? t('All diagnostic rules are disabled.')
    : scanning ? t('Scanning dialogue…')
    : scan?.phase === 'cancelled' || translated?.phase === 'cancelled' ? t('Scan cancelled. Showing available results.')
    : failed.length ? t('Could not scan {languages}. Showing available results.', {languages: failed.map(fileLabel).join(', ')})
    : '';

  function selectScope(next: ScanScope, refresh = false) {
    request?.controller.abort();
    setCopy(undefined);
    if (next === 'entry' || !project) {
      setRequest(undefined);
      return;
    }
    setRequest({scope: next, files: next === 'mod' ? [...project.languages] : active ? [active] : [],
      controller: new AbortController(), refresh});
  }

  function resize(value: number) {
    setHeight(Math.round(Math.max(16, Math.min(58, value))));
  }

  function startResize(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const viewport = event.currentTarget.closest('.app-shell')?.getBoundingClientRect().height;
    if (!viewport) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const {pointerId, clientY} = event;
    resizeDrag.current?.abort();
    const controller = new AbortController();
    resizeDrag.current = controller;
    const options = {signal: controller.signal};
    window.addEventListener('pointermove', move => {
      if (move.pointerId === pointerId) resize(height + 100 * (clientY - move.clientY) / viewport);
    }, options);
    function stop(end: globalThis.PointerEvent) {
      if (end.pointerId === pointerId) controller.abort();
    }
    window.addEventListener('pointerup', stop, options);
    window.addEventListener('pointercancel', stop, options);
    window.addEventListener('blur', () => controller.abort(), options);
  }

  const characters = useMemo(() => missingCharacterList(visible), [visible]);
  const fontState = unavailable.length ? t('Bitmap font coverage unavailable for {languages}.',
    {languages: unavailable.map(fileLabel).join(', ')}) : '';

  async function copyText(text: string, kind: 'report' | 'characters') {
    try {
      await navigator.clipboard.writeText(text);
      setCopy({text, manual: false, kind});
    } catch {
      setCopy({text, manual: true, kind});
    }
  }

  function copyReport() {
    const scopeLabel = t(scopeNames[scope]) + (scope === 'language' && request?.files[0] ? ' · ' + fileLabel(request.files[0]) : '');
    const text = [t('Problems') + ' · ' + scopeLabel, scanState, fontState, ...visible.map(row =>
      `${t(severityNames[row.severity])} · ${fileLabel(row.language)} · ${row.id} · ${location(row)} · ${findingMessage(row)}` +
      (row.rule === 'missing-glyph' ? row.occurrences.slice(1).map(item => ' · ' + occurrenceLocation(row.body, item.from)).join('') : ''))]
      .filter(Boolean).join('\n');
    void copyText(text, 'report');
  }

  return <div className="problems-dock">
    {open && <>
      <div className="separator split-y problems-resize" role="separator" aria-label={t('Resize Problems panel')}
        aria-controls="problems-panel" aria-orientation="horizontal" aria-valuemin={16} aria-valuemax={58} aria-valuenow={height}
        tabIndex={0} onPointerDown={startResize} onDoubleClick={() => resize(27)} onKeyDown={event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          resize(height + (event.key === 'ArrowUp' ? 3 : -3));
        }} />
      <section id="problems-panel" className="panel problems-panel" aria-label={t('Problems')} style={{height: height + 'dvh'}}>
        <div className="panel-heading problems-heading">
          <h2>{t('Problems')}</h2>
          <button type="button" className="button small" onClick={copyReport} disabled={!visible.length}>{t('Copy Problems report')}</button>
          {settings.glyphs && <button type="button" className="button small" onClick={() => void copyText(characters, 'characters')}
            disabled={!characters}>{t('Copy missing characters')}</button>}
          {openFontGenerator && <button type="button" className="button small" disabled={busy} onClick={openFontGenerator}>{t('Font Generator')}</button>}
          <button type="button" className="button small" aria-label={t('Close Problems panel')} onClick={() => {
            resizeDrag.current?.abort();
            setOpen(false);
            footer.current?.querySelector('button')?.focus();
          }}>×</button>
        </div>
        <div className="problems-filters">
          <select aria-label={t('Scan scope')} value={scope} onChange={event => selectScope(event.target.value as ScanScope)}>
            {Object.entries(scopeNames).map(([key, name]) => <option key={key} value={key} disabled={key !== 'entry' && !project}>{t(name)}</option>)}
          </select>
          {scope === 'language' && <span>{fileLabel(request?.files[0] ?? '')}</span>}
          {scope !== 'entry' && (scanning
            ? <button type="button" className="button small" onClick={() => request?.controller.abort()}>{t('Cancel scan')}</button>
            : <button type="button" className="button small" disabled={!enabled || !project}
              onClick={() => selectScope(scope, true)}>{t('Scan again')}</button>)}
          <select aria-label={t('Filter by diagnostic rule')} value={rule} onChange={event => {setRule(event.target.value); setCopy(undefined);}}>
            <option value="">{t('All rules')}</option>
            {Object.entries(ruleNames).map(([key, name]) => <option key={key} value={key}>{t(name)}</option>)}
          </select>
          <select aria-label={t('Filter by problem language')} value={language} onChange={event => {setLanguage(event.target.value); setCopy(undefined);}}>
            <option value="">{t('All languages')}</option>
            {project?.languages.map(file => <option key={file} value={file}>{fileLabel(file)}</option>)}
          </select>
          <select aria-label={t('Filter by severity')} value={severity} onChange={event => {setSeverity(event.target.value); setCopy(undefined);}}>
            <option value="">{t('All severities')}</option>
            {severities.map(level => <option key={level} value={level}>{t(severityNames[level])}</option>)}
          </select>
        </div>
        {scanState && <div className="problems-note" role="status">{scanState}</div>}
        {fontState && <div className="problems-note" role="status">{fontState}</div>}
        {visible.length < findings.length && <div className="problems-note">
          <span>{t('{count} findings hidden by filters.', {count: findings.length - visible.length})} </span>
          <button type="button" className="button small" onClick={() => {
            setRule(''); setLanguage(''); setSeverity(''); setCopy(undefined);
          }}>{t('Clear filters')}</button>
        </div>}
        {copy && <div className="problems-note" role="status">{t(copy.kind === 'characters' ? (copy.manual ? 'Use Cmd/Ctrl+C to copy the selected characters.' : 'Missing characters copied.')
          : (copy.manual ? 'Use Cmd/Ctrl+C to copy the selected report.' : 'Diagnostic report copied.'))}
          {copy.manual && <textarea ref={report} aria-label={t(copy.kind === 'characters' ? 'Missing characters' : 'Problems report')} rows={2} readOnly value={copy.text} />}
        </div>}
        <ProblemRows findings={visible} busy={busy} navigate={navigate} scanning={!!scanning} />
      </section>
    </>}
    <footer ref={footer} className="statusbar">
      {message}
      <button type="button" className="button small problems-toggle" aria-expanded={open} aria-controls="problems-panel"
        aria-label={t('Problems') + ' · ' + status} onClick={() => {setOpen(!open); setCopy(undefined);}}>
        <span>{t('Problems')}</span>
        <span title={t('Error')} aria-hidden="true">⊗ {counts.error}</span>
        <span title={t('Warning')} aria-hidden="true">⚠ {counts.warning}</span>
        <span title={t('Info')} aria-hidden="true">ⓘ {counts.info}</span>
      </button>
      {unsaved}
    </footer>
  </div>;
}

function location(row: Finding) {
  if (row.rule === 'duplicate-dialogue-id') return t('Dialogue header');
  if (row.rule === 'missing-translation') return t('Reference: {language}', {language: fileLabel(row.reference)});
  return t('Entry line {line}, column {column}', {line: row.line, column: row.column});
}

function occurrenceLocation(body: string, offset: number) {
  const before = body.slice(0, offset);
  return t('Entry line {line}, column {column}', {
    line: before.split('\n').length, column: offset - before.lastIndexOf('\n'),
  });
}

function findingMessage(row: Finding) {
  switch (row.rule) {
    case 'full-width-punctuation': return punctuationMessage(row);
    case 'ascii-punctuation-spacing': return t(row.kind === 'before'
      ? 'Unnecessary space before “{character}”.' : 'Missing space after “{character}”.', {character: row.character});
    case 'missing-glyph':
      if (row.replacement) return t(row.replacement === 'case' ? 'Case glyph unavailable for “{character}”. Showing the authored glyph.'
        : 'Obfuscation pool can be empty for “{character}”. Showing the authored glyph when empty.', {character: row.character});
      return t(row.occurrences.length === 1
      ? 'Missing glyph “{character}” ({code})' : 'Missing glyph “{character}” ({code}) · {count} occurrences', {
      character: row.character, code: 'U+' + row.character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0'),
      count: row.occurrences.length,
    });
    case 'command-validation': return t(commandMessages[row.issue], {command: row.command});
    case 'duplicate-dialogue-id': return t('Duplicate dialogue ID · {count} definitions', {count: row.indices.length});
    case 'missing-translation': return t('Missing authored translation in {language}.', {language: fileLabel(row.language)});
  }
}

function ProblemRows({findings, busy, navigate, scanning}: {
  findings: readonly Finding[];
  busy: boolean;
  navigate: Props['navigate'];
  scanning: boolean;
}) {
  const rows = useVirtualRows(findings.length);
  return <div className="problems-list" aria-label={t('Diagnostic results')} ref={rows.ref} onScroll={rows.onScroll}>
    {findings.length === 0 && !scanning && <div className="problems-note">{t('No problems match the current filters.')}</div>}
    <div style={{paddingTop: rows.before, paddingBottom: rows.after}}>
      {findings.slice(rows.first, rows.last).map(row => {
        const text = findingMessage(row);
        const address = `${fileLabel(row.language)} · ${row.id} · ${location(row)}`;
        return <div className="problem-row" key={JSON.stringify([row.language, row.id, row.rule,
          'from' in row ? row.from : undefined, 'character' in row ? row.character : undefined, 'replacement' in row ? row.replacement : undefined])}>
          <button type="button" className="problem-location" title={address + ' · ' + text} disabled={busy}
            onClick={() => navigate(row, false)}>
            <span className={'problem-severity ' + row.severity}>{t(severityNames[row.severity])}</span>
            <span className="problem-message">{text}</span>
            <span className="problem-address">{address}</span>
          </button>
          {row.rule === 'missing-glyph' && row.occurrences.length > 1 && <select
            aria-label={t('Glyph occurrences')} disabled={busy} value="" onChange={event => {
              const occurrence = row.occurrences[Number(event.target.value)];
              if (occurrence) navigate({...row, from: occurrence.from, to: occurrence.to}, false);
            }}>
            <option value="" disabled>{t('Go to occurrence')}</option>
            {row.occurrences.map((item, index) => <option key={index} value={index}>{occurrenceLocation(row.body, item.from)}</option>)}
          </select>}
          {row.rule === 'duplicate-dialogue-id' && <select aria-label={t('Conflicting definitions')} disabled={busy} value=""
            onChange={event => navigate(row, false, Number(event.target.value))}>
            <option value="" disabled>{t('Go to definition')}</option>
            {row.indices.map((_, index) => <option key={index} value={index}>{t(index === row.indices.length - 1
              ? 'Definition {number} · active' : 'Definition {number} · read-only', {number: index + 1})}</option>)}
          </select>}
          {row.rule === 'missing-translation' && newDialogueIdPattern.test(row.id) && <button type="button" className="button small" disabled={busy}
            onClick={() => navigate(row, true)}>{t('Create entry')}</button>}
          {row.fix && <button type="button" className="button small" disabled={busy}
            onClick={() => navigate(row, true)}>{t(row.rule === 'ascii-punctuation-spacing' ? 'Fix spacing' : 'Replace punctuation')}</button>}
        </div>;
      })}
    </div>
  </div>;
}
