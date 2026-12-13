import {buildRename, planRename} from './rename.ts';
import type {RenameChange, RenameIds} from './rename.ts';
import {DeleteEntries, EntryMenu, RenameEntry} from './rename-entry.tsx';
import type {RenameReview} from './rename-entry.tsx';
import {diagnostic, setInterfaceLanguage, t} from './language.ts';
import {defaultAppearance, selectedTheme} from '../theme.ts';
import type {Appearance} from '../theme.ts';
import {applyTheme} from './appearance.tsx';
import {Profiler, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {uiLanguage} from '../i18n.ts';
import {defaultUiScale, parseUiScale, stepUiScale} from '../ui-scale.ts';
import type {UiScale} from '../ui-scale.ts';
import type {UiLanguage} from '../i18n.ts';
import type {CSSProperties} from 'react';
import {createRoot} from 'react-dom/client';
import type {SelectionRange} from '@codemirror/state';
import type {EditorView} from '@codemirror/view';
import type {Origin, PreviewContext, Score} from '../core/dialogue.ts';
import type {EditorBridge, Preferences, ProjectInfo, ProjectPaths} from '../shared.ts';
import {applyEditorRename, detachEntryHistories, EditorPane, rememberEditor, restoreEntryHistories} from './editor.tsx';
import type {FormatChoices} from './editor.tsx';
import {AuthorToolbar} from './authoring.tsx';
import type {ReferenceLibrary} from './reference-picker.tsx';
import type {PortraitLibrary} from './authoring.tsx';
import {validatedShortcuts} from './format.ts';
import type {Shortcuts} from './format.ts';
import {preferredId} from './localization.ts';
import {positionAtSource} from '../core/dialogue.ts';
import {pageHeaders, visualPageAtSelection} from './widgets.ts';
import {WidgetEditor} from './widget-editor.tsx';
import type {WidgetSelection} from './widget-editor.tsx';
import type {PreviewLayout} from './preview.tsx';
import {PreviewPane} from './preview.tsx';
import {IdTemplatePicker} from './id-template-picker.tsx';
import {LanguageSession, validateNewId} from './session.ts';
import {cleanError, Icon, ProjectSettings, ReadOnlyDefinition, Separator} from './ui.tsx';
import {rowTop, useVirtualRows} from './virtual-rows.ts';
import {recordTiming} from '../core/performance.ts';
import {useVisualDiagnostics} from './visual-diagnostics.tsx';
import {ProblemsDock} from './problems.tsx';
import {FontGenerator} from './font-generator.tsx';
import {applyPunctuationFix, applySpacingFix} from './punctuation.ts';
import {spacingWarnings} from '../core/ascii-spacing.ts';
import {defaultTranslations, ruleEnabled} from '../core/diagnostics.ts';
import type {DiagnosticSettings, Finding, TextFinding, TranslationSettings} from '../core/diagnostics.ts';
import {DialogueDocument} from '../core/document.ts';
import {commandWarnings, missingTranslation} from '../core/structural-diagnostics.ts';
import type {FontCoverageLookup} from '../core/glyphs.ts';
import {punctuationWarnings} from '../core/punctuation.ts';
import {EntryProblems} from './diagnostics.ts';
import {version} from '../../package.json';
import './styles.css';

declare global { interface Window {editor: EditorBridge; hasUnsavedChanges?: () => boolean} }

type Slot = 0 | 1;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const mac = /mac/i.test(navigator.platform);
const label = (file: string) => file.replace(/\.txt$/i, '');

const diagnosticKeys: Record<keyof DiagnosticSettings, string> = {
  fullWidth: 'check-full-width-punctuation',
  spacing: 'check-ascii-punctuation-spacing',
  glyphs: 'check-missing-glyphs',
  commands: 'validate-commands',
  duplicates: 'check-duplicate-ids',
};

function readDiagnosticSettings(): DiagnosticSettings {
  function enabled(rule: keyof DiagnosticSettings, byDefault = true) {
    try {
      const value = localStorage.getItem(diagnosticKeys[rule]);
      return byDefault ? value !== 'off' : value === 'on';
    } catch {return byDefault;}
  }
  return {
    fullWidth: enabled('fullWidth'), spacing: enabled('spacing', false), glyphs: enabled('glyphs'),
    commands: enabled('commands'), duplicates: enabled('duplicates'),
  };
}

// Extra layers affect resources, but the authored files still belong to the same project.
function projectChange(current: ProjectPaths | undefined, next: ProjectPaths) {
  if (current?.content !== next.content || current.mod !== next.mod) return 'replace';
  const layers = current.extras ?? [];
  const proposed = next.extras ?? [];
  return layers.length === proposed.length && layers.every((path, index) => path === proposed[index])
    ? 'unchanged' : 'refresh';
}

type RenameDraft = {
  id: string; file: string; name: string; all: boolean; update: boolean; error: string;
  review?: RenameReview; scanned?: ReadonlyMap<string, LanguageSession>;
};
type RenameAction = {kind: 'rename'; ids: RenameIds; changes: RenameChange[]};
type ReorderAction = {kind: 'reorder'; session: LanguageSession; before: string[]; after: string[]};
type DeleteAction = {kind: 'delete'; session: LanguageSession; ids: string[]; prior: string; next: string;
  history: ReturnType<typeof detachEntryHistories>} & ReturnType<LanguageSession['planDeletion']>;
type ExplorerAction = RenameAction | ReorderAction | DeleteAction;

function App() {
  const [language, setLanguage] = useState<UiLanguage>('en');
  const [languageError, setLanguageError] = useState('');
  const [diagnosticSettings, setDiagnosticSettings] = useState(readDiagnosticSettings);
  const [fontCoverage, setFontCoverage] = useState<{projectId: string; lookup: FontCoverageLookup | null}>();
  const onFontCoverage = useCallback((projectId: string, lookup: FontCoverageLookup | null) => {
    setFontCoverage({projectId, lookup});
  }, []);
  const [project, setProject] = useState<ProjectInfo>();
  const translationKey = project && 'translation-diagnostics:' + project.paths.mod;
  const [translationChange, setTranslationChange] = useState<{key: string; settings: TranslationSettings}>();
  const translations = useMemo<TranslationSettings>(() => {
    if (!translationKey) return defaultTranslations;
    if (translationChange?.key === translationKey) return translationChange.settings;
    try {
      const value = JSON.parse(localStorage.getItem(translationKey) ?? 'null');
      if (typeof value?.reference === 'string' && Array.isArray(value.targets)) return {
        enabled: value.enabled === true, reference: value.reference,
        targets: [...new Set<string>(value.targets.filter((file: unknown) => typeof file === 'string'))],
      };
    } catch { /* An unavailable preference leaves translation checks off. */ }
    return defaultTranslations;
  }, [translationKey, translationChange]);
  const [preferences, setPreferences] = useState<Preferences>({recent: [], context: {}});
  const [appearance, setAppearance] = useState(defaultAppearance);
  const appearanceRequest = useRef(0);
  const [appearanceError, setAppearanceError] = useState('');
  const [uiScale, setUiScale] = useState<UiScale>(defaultUiScale);
  const pendingScale = useRef<UiScale>(defaultUiScale);
  const scaleWrites = useRef(Promise.resolve());
  const [scaleError, setScaleError] = useState('');
  const opening = useRef(false);
  const [context, setContext] = useState<PreviewContext>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [languages, setLanguages] = useState<[string, string]>(['', '']);
  const [active, setActive] = useState<Slot>(0);
  const [entryId, setEntryId] = useState('');
  const [filter, setFilter] = useState('');
  const [focusRequest, focusEntry] = useState('');
  const [adding, setAdding] = useState(false);
  const newIdInput = useRef<HTMLInputElement>(null);
  const newIdButton = useRef<HTMLButtonElement>(null);
  const [newId, setNewId] = useState('');
  const [renameDraft, setRenameDraft] = useState<RenameDraft>();
  const [entryMenu, setEntryMenu] = useState<{id: string; ids: string[]; x: number; y: number}>();
  const [selection, setSelection] = useState<{ids: ReadonlySet<string>; anchor: string}>();
  const [deletion, setDeletion] = useState<{ids: string[]; file: string; session: LanguageSession;
    skipped: number; inherited: number; anchor: string}>();
  const renameRequest = useRef(0);
  const explorerHistory = useRef<{undo: ExplorerAction[]; redo: ExplorerAction[]}>({undo: [], redo: []});
  const [draggedId, setDraggedId] = useState<string>();
  const [drop, setDrop] = useState<{id: string; after: boolean}>();
  const [notice, setNotice] = useState<{message: string; error: boolean}>();
  const [leftWidth, setLeftWidth] = useState(0.37);
  const [previewHeight, setPreviewHeight] = useState(0.48);
  const [mode, setMode] = useState<'source' | 'visual'>('source');
  const [choices, setChoices] = useState<FormatChoices>({color: '#f94a4a', speed: '2'});
  const [layouts, setLayouts] = useState<PreviewLayout[]>([]);
  const [shownPage, setShownPage] = useState(0);
  const [pageRequest, setPageRequest] = useState<{session: LanguageSession; id: string; page: number}>();
  const [widgetEdit, setWidgetEdit] = useState<WidgetSelection>();
  const dismissWidget = useCallback(() => setWidgetEdit(undefined), []);
  const rememberLayout = useCallback((layout: PreviewLayout) => setLayouts(previous =>
    previous.some(item => item.session === layout.session && item.snapshot === layout.snapshot &&
      item.id === layout.id && item.context === layout.context)
      ? previous : [...previous.filter(item => item.session !== layout.session).slice(-7), layout]), []);
  const [portraits, setPortraits] = useState<PortraitLibrary>();
  const [, refresh] = useState(0);
  const toolbarUpdates = useMemo(() => new EventTarget(), []);
  const dirtySent = useRef(false);
  const firstView = useRef<EditorView>(null);
  const secondView = useRef<EditorView>(null);
  const theme = appearance.draft ?? selectedTheme(appearance);
  useLayoutEffect(() => {
    applyTheme(theme);
    firstView.current?.requestMeasure();
    secondView.current?.requestMeasure();
  }, [theme]);
  const views = [firstView, secondView] as const;
  const visualDiagnostics = useVisualDiagnostics(views, mode, {uiScale, activePane: active + 1,
    previewPage: shownPage + 1, requestedPage: pageRequest && pageRequest.page + 1});
  const sessionMap = useRef(new Map<string, LanguageSession>());
  const languageRequest = useRef([0, 0]);
  const problemsRequest = useRef(0);
  const liveProblems = useMemo(() => [new EntryProblems(), new EntryProblems()] as const, []);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [fontGeneratorOpen, setFontGeneratorOpen] = useState(false);
  const [problemTarget, setProblemTarget] = useState<{
    finding: TextFinding; fix: boolean; slot: Slot; session: LanguageSession; projectId: string;
  }>();
  const [definitionView, setDefinitionView] = useState<{file: string; id: string; line: number; text: string}>();
  const pendingSelection = useRef<{view: EditorView; slot: Slot; selection: SelectionRange}>(undefined);
  const activeProject = useRef<string | undefined>(undefined);
  const fileMenu = useRef<HTMLDetailsElement>(null);
  const shortcuts = useMemo(() => preferences.shortcuts ?? {}, [preferences.shortcuts]);
  const previewContext = useMemo(() => ({
    ...context, playerName: context.playerName || 'Madeline',
    theoSisterDefaultName: 'Alex', theoSisterAlternateName: context.theoSisterAlternateName || 'Maddy',
  }), [context]);

  const sessions = languages.map(name => sessionMap.current.get(name));
  const session = sessions[active];
  const otherSlot = active === 0 ? 1 : 0;
  const other = sessions[otherSlot];
  const filename = languages[active];
  const loadedSources = sessionMap.current;
  const problemSources = useMemo(() => new Map(loadedSources),
    [loadedSources, loadedSources.size, sessions[0], sessions[1]]);
  const dirtyCount = [...sessionMap.current.values()].filter(item => item.dirty).length;
  const primaryIds = sessions[0]?.entryIds();
  const secondaryIds = sessions[1]?.entryIds();
  const entries = useMemo(() => {
    const combined = new Map((primaryIds ?? []).map(id => [id.toLowerCase(), id]));
    for (const id of secondaryIds ?? []) if (!combined.has(id.toLowerCase())) combined.set(id.toLowerCase(), id);
    return combined;
  }, [primaryIds, secondaryIds]);
  const visible = useMemo(() => [...entries.values()].filter(id => id.toLowerCase().includes(filter.trim().toLowerCase())),
    [entries, filter]);
  useLayoutEffect(() => {
    setSelection(undefined);
    setEntryMenu(undefined);
  }, [filter, languages[0], languages[1], filename, project?.id]);
  const renameIndex = renameDraft ? visible.findIndex(id => id.toLowerCase() === renameDraft.id.toLowerCase()) : -1;
  const explorer = useVirtualRows(visible.length, renameIndex);
  const mounted = visible.slice(explorer.first, explorer.last);
  // Keep the native drag source attached when scrolling beyond the mounted window.
  const dragged = draggedId ? entries.get(draggedId) : undefined;
  const draggedIndex = dragged ? visible.indexOf(dragged) : -1;
  const pinned = draggedIndex >= 0 && (draggedIndex < explorer.first || draggedIndex >= explorer.last) ? dragged : undefined;
  if (pinned) {
    if (draggedIndex < explorer.first) mounted.unshift(pinned);
    else mounted.push(pinned);
  }
  const references = useMemo<ReferenceLibrary | undefined>(() => {
    if (!session || !project) return;
    const mod = project.manifest.layers?.at(-1)?.label ?? project.paths.mod.split(/[\\/]/).at(-1) ?? '';
    return {project, context: previewContext, load() {
      const language = session.language();
      return {language, entries: session.references(language, mod)};
    }};
  }, [project, session, previewContext]);
  const canReorder = Boolean(session && !languages[1] && !filter.trim() && !busy && !saving && !renameDraft);
  const sortableIds = canReorder ? session?.reorderableIds() : undefined;
  const reorderable = useMemo(() => new Set(sortableIds), [sortableIds]);

  // A session can advance between a render and a selection event. Check the
  // live document each time instead of caching a match for the entire render.
  function layoutFor(session?: LanguageSession) {
    return layouts.find(layout => layout.session === session && layout.snapshot === session?.document &&
      layout.id === entryId && layout.context === previewContext);
  }

  const headers = useMemo(() => sessions.map(item => {
    const layout = layoutFor(item);
    if (!item || !layout || !item.document.getEntry(entryId)) return undefined;
    const span = item.projection(entryId);
    return pageHeaders(layout.score, item.document.sourceId, span, span.text);
  }), [layouts, entryId, previewContext, sessions[0], sessions[0]?.document, sessions[1], sessions[1]?.document]);

  function goToPage(slot: Slot, page: number) {
    pendingSelection.current = undefined;
    const target = sessions[slot];
    if (!target) return;
    const view = views[slot].current;
    if (visualDiagnostics.enabled && view) visualDiagnostics.note(view, {kind: 'pageRequest', page: page + 1});
    setActive(slot);
    setPageRequest({session: target, id: entryId, page});
  }

  // Page headers and the caret compete for the same preview. Keep only the
  // latest intent while waiting for a layout of the edited document.
  function deferSelection(slot: Slot, view: EditorView) {
    setPageRequest(undefined);
    pendingSelection.current = {slot, view, selection: view.state.selection.main};
  }

  function editorSelection(slot: Slot, editor?: EditorView, mounted = false) {
    if (slot === active) toolbarUpdates.dispatchEvent(new Event('editor-update'));
    if (mounted) redraw();
    if (pendingSelection.current?.slot === slot) pendingSelection.current = undefined;
    const target = sessions[slot];
    if (mode !== 'visual' || !editor?.hasFocus || !target?.document.getEntry(entryId) ||
        editor.compositionStarted || editor.composing) return;
    const layout = layoutFor(target);
    if (!layout) return deferSelection(slot, editor);
    const projection = target.projection(entryId);
    const selection = editor.state.selection.main;
    const {head, assoc} = selection;
    const offset = projection.from + projection.offsets[head];
    const position = positionAtSource(layout.score, target.document.sourceId, offset);
    const selectedPage = position && visualPageAtSelection(layout.score, headers[slot], position, selection);
    const willRequestPage = selectedPage !== undefined && (slot !== active || selectedPage !== shownPage);
    if (visualDiagnostics.enabled) {
      const boundary = position && layout.score.pages[position.page]?.boundary;
      visualDiagnostics.note(editor, {kind: 'sourceMapping', head, assoc,
        mappedPage: position ? position.page + 1 : null, selectedPage: selectedPage === undefined ? null : selectedPage + 1, willRequestPage,
        mappedGlyph: position?.glyph !== undefined,
        mappedBoundary: boundary && boundary.origin === position?.origin ? boundary.kind : undefined,
        insideSourceSpan: !!position && [position.origin.source, ...position.origin.via.map(step => step.source)]
          .some(span => span.sourceId === target.document.sourceId && span.from <= offset && offset < span.to)});
    }
    if (willRequestPage) goToPage(slot, selectedPage);
  }

  function redraw() {refresh(count => count + 1);}
  function status(message: string, error = false) {
    setNotice(message ? {message, error} : undefined);
  }
  // Tauri asks at exit. Read the documents directly, including inactive languages.
  useLayoutEffect(() => {
    window.hasUnsavedChanges = () => [...sessionMap.current.values()].some(item => item.dirty)
      || !!firstView.current?.compositionStarted || !!secondView.current?.compositionStarted;
    return () => {delete window.hasUnsavedChanges;};
  }, []);

  // Electron's development bridge still uses change notifications.
  function syncDirty() {
    if (!window.editor.setDirty) return;
    const dirty = [...sessionMap.current.values()].some(item => item.dirty);
    if (dirty === dirtySent.current) return;
    window.editor.setDirty(dirty);
    dirtySent.current = dirty;
  }

  function changed(dirtyChanged = true) {
    if (dirtyChanged) {
      redraw();
      syncDirty();
    }
    if (notice && !saving) status('');
  }

  function cancelRename() {
    renameRequest.current++;
    setRenameDraft(undefined);
  }

  useLayoutEffect(() => {
    if (!focusRequest) return;
    const index = visible.indexOf(focusRequest);
    if (index < 0) {focusEntry(''); return;}
    explorer.scrollTo(index);
    const row = explorer.ref.current?.querySelector<HTMLButtonElement>('.entry[data-entry-id="' + CSS.escape(focusRequest) + '"]');
    if (!row) return;
    row.focus({preventScroll: true});
    focusEntry('');
  }, [focusRequest, visible, explorer.first, explorer.last]);

  useLayoutEffect(() => {
    const index = visible.indexOf(entries.get(entryId.toLowerCase()) ?? '');
    if (index >= 0) explorer.scrollTo(index);
  }, [entryId, primaryIds, secondaryIds]);

  async function chooseLanguage(next: ProjectInfo, file: string, slot: Slot, reloadSnapshot?: DialogueDocument) {
    cancelRename();
    const request = ++languageRequest.current[slot];
    if (!file && slot === 1) {
      setLanguages(([primary]) => [primary, '']);
      setActive(0);
      const primary = sessionMap.current.get(languages[0]);
      setEntryId(current => preferredId(primary?.entryIds() ?? [], current));
      return;
    }
    let selected = reloadSnapshot ? undefined : sessionMap.current.get(file);
    if (!selected) {
      try {
        status('Opening ' + file + '…');
        const files = await window.editor.readLanguage(next.id, file);
        if (request !== languageRequest.current[slot] || activeProject.current !== next.id) return;
        const current = sessionMap.current.get(file);
        // The other pane may have loaded this file and started editing it during the read.
        if (!reloadSnapshot && current) return;
        if (reloadSnapshot && (current?.document !== reloadSnapshot || views[slot].current?.compositionStarted)) {
          status('Reload cancelled because editing continued. Your edits are still open.');
          return;
        }
        selected = new LanguageSession(files);
        sessionMap.current.set(file, selected);
        if (reloadSnapshot) explorerHistory.current = {undo: [], redo: []};
      } catch (error) {
        if (request === languageRequest.current[slot]) status(cleanError(error), true);
        return;
      }
    }
    const ids = selected.entryIds();
    setLanguages(previous => slot === 0 ? [file, previous[1] === file ? '' : previous[1]]
      : previous[0] === file ? previous : [previous[0], file]);
    const single = !languages[1] && slot === 0;
    setEntryId(current => single || !current ? preferredId(ids, current) : current);
    if (!reloadSnapshot) setActive(slot);
    setFilter('');
    setAdding(false);
    syncDirty();
    status('');
    return selected;
  }

  async function activate(paths: ProjectPaths, nextContext: PreviewContext, keepDrafts = false, success = '') {
    // Consent covers only the drafts present when the discard prompt was shown.
    const discard = new Set<DialogueDocument>();
    if (project && !keepDrafts) {
      for (const item of sessionMap.current.values()) if (item.dirty) discard.add(item.document);
      if (discard.size && !(await window.editor.confirmDiscard())) return false;
    }
    cancelRename();
    const before = performance.now();
    const next = await window.editor.openProject(paths, nextContext);
    recordTiming('project IPC', performance.now() - before);
    dirtySent.current = false; // Electron resets its mirror on every successful open.
    if (project && !keepDrafts && ([...sessionMap.current.values()].some(item => item.dirty && !discard.has(item.document)) ||
        views.some(view => view.current?.compositionStarted))) {
      // The backend already switched. Reopen the original project with its drafts before allowing saves.
      syncDirty();
      try {
        await activate(project.paths, context, true, 'Project switch cancelled because editing continued.');
      } catch (error) {
        status('Your drafts are still open. Refresh resources before saving. · ' + cleanError(error), true);
      }
      return false;
    }
    clearDrag();
    focusEntry('');
    activeProject.current = next.id;
    languageRequest.current = languageRequest.current.map(request => request + 1);
    let partial = false;
    if (keepDrafts) {
      syncDirty();
      const refreshed = await Promise.allSettled([...sessionMap.current].map(async ([file, session]) => {
        const resources = await window.editor.readLanguage(next.id, file);
        if (activeProject.current === next.id) session.replaceResources(resources);
      }));
      if (activeProject.current !== next.id) return false;
      partial = refreshed.some(result => result.status === 'rejected');
    } else {
      sessionMap.current = new Map();
      explorerHistory.current = {undo: [], redo: []};
      setLanguages(['', '']);
      setActive(0);
      setEntryId('');
      setFilter('');
      status('');
    }
    setProject(next);
    setLayouts([]);
    setPageRequest(undefined);
    dismissWidget();
    setContext(nextContext);
    setPreferences(await window.editor.preferences());
    if (keepDrafts) {
      status(partial ? [success, 'Some dialogue resources could not be refreshed.'].filter(Boolean).join(' · ') : success, partial);
      return true;
    }
    const file = next.languages.find(name => name.toLowerCase() === 'english.txt') ?? next.languages[0];
    if (file) await chooseLanguage(next, file, 0);
    return true;
  }

  useEffect(() => {
    void (async () => {
      try {
        setBusy(true);
        const stored = await window.editor.preferences();
        setPreferences(stored);
        const nextLanguage = uiLanguage(stored.uiLanguage);
        setInterfaceLanguage(nextLanguage);
        setLanguage(nextLanguage);
        setAppearance(stored.appearance ?? defaultAppearance);
        pendingScale.current = parseUiScale(stored.uiScale);
        setUiScale(pendingScale.current);
        setContext(stored.context);
        if (stored.recent[0]) await activate(stored.recent[0], stored.context);
        else setSettingsOpen(true);
      } catch (error) {
        setSettingsError(cleanError(error));
        setSettingsOpen(true);
      } finally {setBusy(false);}
    })();
    function outside(event: PointerEvent) {
      if (fileMenu.current && !fileMenu.current.contains(event.target as Node)) fileMenu.current.open = false;
    }
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, []);

  async function openMod(recent?: ProjectPaths) {
    if (busy || saving || opening.current) return;
    opening.current = true;
    setBusy(true);
    try {
      let paths = recent;
      if (!paths) {
        const mod = await window.editor.pickDirectory('mod');
        if (!mod) return;
        const content = project?.paths.content ?? preferences.contentPath ?? preferences.recent[0]?.content
          ?? await window.editor.pickDirectory('content');
        if (!content) return;
        paths = {mod, content};
        if (project?.paths.mod === mod) paths.extras = project.paths.extras;
      }
      const change = projectChange(project?.paths, paths);
      if (change === 'unchanged') return;
      if (await activate(paths, context, change === 'refresh')) setSettingsOpen(false);
    } catch (error) {status(cleanError(error), true);}
    finally {
      opening.current = false;
      setBusy(false);
    }
  }

  function changeUiScale(scale: UiScale) {
    pendingScale.current = scale;
    setUiScale(scale);
    setScaleError('');
    scaleWrites.current = scaleWrites.current.then(async () => {
      if (pendingScale.current !== scale) return;
      try {await window.editor.setUiScale(scale);}
      catch (error) {
        if (pendingScale.current === scale) setScaleError(cleanError(error));
      }
    });
  }

  async function refreshResources(fontAdded = false) {
    if (!project || busy || saving) return;
    setBusy(true);
    try {await activate(project.paths, context, true, fontAdded ? 'Font resources added to the current mod.' : '');}
    catch (error) {status(fontAdded ? 'Font resources were added. Use Refresh Resources to reload them. · ' + cleanError(error) : cleanError(error), true);}
    finally {setBusy(false);}
  }

  async function apply(paths: ProjectPaths, nextContext: PreviewContext, proposed: Shortcuts) {
    setSettingsError('');
    setBusy(true);
    try {
      const keys = validatedShortcuts(proposed);
      const change = projectChange(project?.paths, paths);
      if (paths.mod && change !== 'unchanged') {
        const opened = await activate(paths, nextContext, change === 'refresh');
        if (!opened) return;
      }
      await window.editor.setContext(nextContext, keys, paths.content || undefined);
      setContext(nextContext);
      setPreferences(await window.editor.preferences());
      setSettingsOpen(false);
    } catch (error) {setSettingsError(cleanError(error));}
    finally {setBusy(false);}
  }

  function changeAppearance(next: Appearance) {
    setAppearance(next);
    setAppearanceError('');
    const request = ++appearanceRequest.current;
    void window.editor.setAppearance(next).catch(error => {
      if (request === appearanceRequest.current) setAppearanceError(cleanError(error));
    });
  }

  function changeLanguage(next: UiLanguage) {
    setInterfaceLanguage(next);
    setLanguage(next);
    setLanguageError('');
    void window.editor.setUiLanguage(next).catch(() => setLanguageError('Could not save the interface language.'));
  }

  function changeDiagnostic(rule: keyof DiagnosticSettings, enabled: boolean) {
    setDiagnosticSettings(previous => ({...previous, [rule]: enabled}));
    try {localStorage.setItem(diagnosticKeys[rule], enabled ? 'on' : 'off');}
    catch {
      setSettingsError(rule === 'fullWidth' ? t('Could not save the punctuation setting.') : t('Could not save the diagnostics setting.'));
    }
  }

  function openSettings() {
    if (busy || saving) return;
    dismissWidget();
    setSettingsError('');
    setSettingsOpen(true);
  }

  async function reload() {
    if (!project || !session || saving || busy) return;
    setBusy(true);
    try {
      const snapshot = session.document;
      if (session.dirty && !(await window.editor.confirmDiscard('file'))) return;
      await chooseLanguage(project, filename, active, snapshot);
    } catch (error) {status(cleanError(error), true);}
    finally {setBusy(false);}
  }

  async function save(all = false) {
    if (!project || saving || busy) return;
    const files = (all ? [...sessionMap.current] : session ? [[filename, session] as const] : [])
      .filter(([, item]) => item.dirty).map(([name, item]) => ({name, item, snapshot: item.document}));
    if (!files.length) return;
    setSaving(true);
    const errors: string[] = [];
    const saved: string[] = [];
    try {
      for (const {name, item, snapshot} of files) {
        try {
          const {revision} = await window.editor.saveLanguage(project.id, name, item.revision, snapshot.toBytes());
          item.markSaved(snapshot, revision);
          saved.push(name);
        } catch (error) {errors.push((all ? name + ' · ' : '') + cleanError(error));}
      }
      changed();
      const summary = saved.length ? 'Saved ' + saved.join(', ') : '';
      status([summary, ...errors, files.some(({item, name}) => item.dirty && saved.includes(name))
        ? 'Newer edits remain unsaved.' : ''].filter(Boolean).join(' · '), Boolean(errors.length));
    } finally {setSaving(false);}
  }

  function beginRename(id: string) {
    if (!project || busy || saving) return;
    const file = [filename, ...languages].find(file => sessionMap.current.get(file)?.entries()
      .some(entry => entry.id.toLowerCase() === id.toLowerCase()));
    if (!file) return;
    renameRequest.current++;
    dismissWidget();
    setEntryMenu(undefined);
    setSelection(undefined);
    setEntryId(id);
    setRenameDraft({id, file, name: id, all: Boolean(languages[1]), update: false, error: ''});
  }

  function applyRename(action: RenameAction, reverse: boolean) {
    setSelection(undefined);
    for (const [slot, ref] of views.entries()) {
      const mounted = sessions[slot];
      if (ref.current && mounted?.document.getEntry(entryId)) rememberEditor(mounted, entryId, ref.current);
    }
    for (const change of action.changes) {
      const ids = reverse ? {from: change.ids.to, to: change.ids.from} : change.ids;
      applyEditorRename(change.session, reverse ? change.before : change.after,
        reverse ? change.backward : change.forward, ids);
    }
    const id = reverse ? action.ids.from : action.ids.to;
    // Clear a filter that would hide the renamed entry.
    if (!id.toLowerCase().includes(filter.trim().toLowerCase())) setFilter('');
    setEntryId(id);
    dismissWidget();
    changed();
    focusEntry(id);
  }

  function pickEntry(id: string, toggle = false, range = false) {
    if (busy || saving) return;
    const key = id.toLowerCase();
    if (!toggle && !range) {
      cancelRename();
      setSelection(undefined);
      setEntryId(id);
      return;
    }
    const anchor = selection?.anchor ?? entryId.toLowerCase();
    const start = visible.findIndex(item => item.toLowerCase() === anchor);
    if (range && start >= 0) {
      const end = visible.indexOf(id);
      const members = visible.slice(Math.min(start, end), Math.max(start, end) + 1).map(item => item.toLowerCase());
      setSelection({ids: new Set(members), anchor});
    } else {
      const ids = new Set(selection?.ids ?? (start >= 0 ? [anchor] : []));
      if (toggle && ids.has(key)) ids.delete(key);
      else ids.add(key);
      setSelection({ids, anchor: key});
    }
  }

  function requestDeletion(menu: NonNullable<typeof entryMenu>) {
    setEntryMenu(undefined);
    if (!session || busy || saving) return;
    const ids = menu.ids.filter(id => session.document.getEntry(id));
    if (!ids.length) {status('No selected IDs are authored in the active language.', true); focusEntry(menu.id); return;}
    if (ids.some(id => session.document.duplicateIndices.has(id))) {
      status('Resolve duplicate definitions before deleting these IDs.', true);
      focusEntry(menu.id);
      return;
    }
    const inherited = ids.filter(id => session.vanilla?.getEntry(id) || session.dependencies.some(layer => layer.getEntry(id))).length;
    setDeletion({ids, file: filename, session, skipped: menu.ids.length - ids.length, inherited, anchor: menu.id});
  }

  function applyDeletion(action: DeleteAction, reverse: boolean) {
    for (const [slot, ref] of views.entries()) {
      if (sessions[slot] === action.session && ref.current && action.session.document.getEntry(entryId)) {
        rememberEditor(action.session, entryId, ref.current);
      }
    }
    if (reverse) restoreEntryHistories(action.session, action.history);
    else action.history = detachEntryHistories(action.session, action.ids);
    action.session.applyStructure(reverse ? action.before : action.after, reverse ? action.backward : action.forward,
      undefined, reverse ? action.ranges : undefined);
    setSelection(undefined);
    dismissWidget();
    const currentDeleted = !reverse && action.ids.includes(entryId.toLowerCase());
    if (session === action.session && (reverse || currentDeleted)) {
      const id = reverse ? action.prior : action.next;
      setEntryId(id);
      if (id) {
        if (!id.toLowerCase().includes(filter.trim().toLowerCase())) setFilter('');
        focusEntry(id);
      } else requestAnimationFrame(() => newIdButton.current?.focus());
    }
    changed();
  }

  function confirmDeletion() {
    if (!deletion || deletion.session !== session || deletion.file !== filename || busy || saving) return;
    if (views.some(({current}) => current?.composing || current?.compositionStarted)) return;
    setDeletion(undefined);
    try {
      const plan = session.planDeletion(deletion.ids);
      const order = [...entries.values()];
      const at = order.findIndex(id => id.toLowerCase() === entryId.toLowerCase());
      const remaining = (id: string) => !deletion.ids.includes(id.toLowerCase());
      const next = order.slice(at + 1).find(remaining) ?? order.slice(0, Math.max(at, 0)).findLast(remaining)
        ?? (other?.document.getEntry(entryId) ? entryId : other?.entryIds()[0] ?? '');
      const action: DeleteAction = {kind: 'delete', session, ids: deletion.ids, prior: entryId, next, history: new Map(), ...plan};
      applyDeletion(action, false);
      recordExplorerAction(action);
      if (entryId && !deletion.ids.includes(entryId.toLowerCase())) focusEntry(entryId);
    } catch (error) {status(cleanError(error), true);}
  }

  function recordExplorerAction(action: ExplorerAction) {
    const history = explorerHistory.current;
    history.undo.push(action);
    if (history.undo.length > 40) history.undo.shift();
    history.redo = [];
  }

  function explorerAction(direction: 'undo' | 'redo') {
    const action = explorerHistory.current[direction].at(-1);
    if (!action || busy || saving || renameDraft) return;
    const current = direction === 'undo' ? 'after' : 'before';
    if (action.kind === 'rename') {
      if (action.changes.every(change => change.session.document.text === change[current].text)) return action;
    } else if (action.kind === 'delete') {
      if (action.session.document.text === action[current].text) return action;
    } else {
      const ids = action[current];
      const members = new Set(ids);
      const visible = action.session.reorderableIds().filter(id => members.has(id));
      if (visible.length === ids.length && visible.every((id, index) => id === ids[index])) return action;
    }
  }

  function undoExplorer(direction: 'undo' | 'redo') {
    const action = explorerAction(direction);
    if (!action) return false;
    if (action.kind === 'rename') applyRename(action, direction === 'undo');
    else if (action.kind === 'delete') applyDeletion(action, direction === 'undo');
    else {
      action.session.reorder(direction === 'undo' ? action.before : action.after);
      changed();
      if (entryId && session === action.session && !filter.trim()) focusEntry(entryId);
    }
    const history = explorerHistory.current;
    history[direction].pop();
    history[direction === 'undo' ? 'redo' : 'undo'].push(action);
    return true;
  }

  function clearDrag() {
    setDraggedId(undefined);
    setDrop(undefined);
  }

  function reorderEntry(target: string, afterTarget: boolean) {
    const id = draggedId;
    clearDrag();
    if (!session || !id || !canReorder || !reorderable.has(id) || !reorderable.has(target) || id === target) return;
    const before = [...reorderable];
    const after = before.filter(key => key !== id);
    after.splice(after.indexOf(target) + Number(afterTarget), 0, id);
    if (before.every((key, index) => key === after[index])) return;
    try {
      session.reorder(after);
      recordExplorerAction({kind: 'reorder', session, before, after});
      changed();
    } catch (error) {status(cleanError(error), true);}
  }

  async function submitRename(draft: RenameDraft) {
    if (!project || busy || saving) return;
    const next = draft.name.trim();
    const original = sessionMap.current.get(draft.file)?.document.getEntry(draft.id);
    if (!original) return;
    if (next === original.id && !draft.all) {cancelRename(); focusEntry(draft.id); return;}
    const ids = {from: original.id, to: next};
    const request = ++renameRequest.current;
    const current = () => request === renameRequest.current && activeProject.current === project.id;
    try {
      validateNewId(next);
      let scanned = draft.scanned;
      if (!scanned) {
        setBusy(true);
        const files = await Promise.all(project.languages.map(async file =>
          [file, sessionMap.current.get(file) ?? new LanguageSession(await window.editor.readLanguage(project.id, file))] as const));
        if (!current()) return;
        scanned = new Map(files);
      }
      if ([...views].some(view => view.current?.compositionStarted || view.current?.composing)) return;
      const loaded = new Map([...scanned].map(([file, item]) => [file, sessionMap.current.get(file) ?? item]));
      const targets = new Set(draft.all ? project.languages : [draft.file]);
      const plan = planRename(loaded, targets, ids);
      const review = plan.reduce((counts, item) => {
        counts[item.key ? 'eligible' : 'elsewhere'] += item.references.length;
        return counts;
      }, {eligible: 0, elsewhere: 0});
      if ((review.eligible || review.elsewhere) &&
        (draft.review?.eligible !== review.eligible || draft.review.elsewhere !== review.elsewhere)) {
        setRenameDraft({...draft, scanned, review, update: false, error: ''});
        return;
      }
      const changes = buildRename(plan, draft.update);
      if (!changes.length) {
        cancelRename();
        focusEntry(draft.id);
        return;
      }
      for (const [file, item] of loaded) {
        if (changes.some(change => change.session === item)) sessionMap.current.set(file, item);
      }
      const action = {kind: 'rename', ids, changes} as const;
      recordExplorerAction(action);
      setRenameDraft(undefined);
      const slot = languages.indexOf(draft.file);
      if (slot === 0 || slot === 1) setActive(slot);
      applyRename(action, false);
    } catch (error) {
      if (current()) setRenameDraft({...draft, error: cleanError(error)});
    } finally {
      if (!draft.scanned) setBusy(false);
    }
  }

  // One pair of listeners for the window lifetime, using the latest committed
  // menu actions and modal state even when an editor is being replaced.
  const keyboard = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === 'Escape' && fileMenu.current?.open) fileMenu.current.open = false;
    if (event.isComposing || definitionView || deletion) return;
    const mod = mac ? event.metaKey : event.ctrlKey;
    const key = event.key.toLowerCase();
    // AppKit can consume a key equivalent before WKWebView receives it. A key
    // that does reach the window needs a renderer action or native fallthrough.
    if (mod && !(mac ? event.ctrlKey : event.metaKey) && !event.altKey) {
      const zoom = key === '+' || key === '=' ? 1 : key === '-' ? -1 : key === '0' && !event.shiftKey ? 0 : undefined;
      const open = key === 'o' && !event.shiftKey;
      if (open || zoom !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          if (open) runFileAction('open');
          else if (zoom !== undefined) {
            const next = stepUiScale(pendingScale.current, zoom);
            if (next !== pendingScale.current || scaleError) changeUiScale(next);
          }
        }
        return;
      }
    }
    if (settingsOpen || fontGeneratorOpen || widgetEdit || document.querySelector('.command-picker[open]')) return;
    if (adding && !entryMenu && key === 'escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelNewId();
      return;
    }
    if (mod && key === 't' && !event.altKey && !event.shiftKey && !(mac ? event.ctrlKey : event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !views.some(({current}) => current?.composing || current?.compositionStarted)) runFileAction('new-id');
      return;
    }
    const undoDirection = mod && key === 'z' ? (event.shiftKey ? 'redo' : 'undo')
      : (!mac && mod && key === 'y' ? 'redo' : undefined);
    if (undoDirection && !event.altKey && event.target instanceof Element) {
      const action = explorerAction(undoDirection);
      const id = action?.kind === 'rename' ? action.ids[undoDirection === 'undo' ? 'to' : 'from'] : undefined;
      if (action && (event.target.closest('.entry-list, .explorer-actions') ||
          (event.target.closest('.cm-content') && entryId === id))) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) undoExplorer(undoDirection);
        return;
      }
    }
    const fileModifier = mod && (!mac || (!event.ctrlKey && !event.altKey));
    const settings = fileModifier && key === ',' && (!mac || !event.shiftKey);
    const reload = key === 'f5' && (!mac || !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey));
    if (!(fileModifier && key === 's') && !reload && !settings) return;
    event.preventDefault();
    if (mac) event.stopPropagation();
    if (!event.repeat) runFileAction(settings ? 'settings' : reload ? 'reload' : event.shiftKey ? 'save-all' : 'save');
  });
  const nativeAction = useEffectEvent((event: Event) => runFileAction((event as CustomEvent<string>).detail));

  useEffect(() => {
    window.addEventListener('keydown', keyboard, true);
    window.addEventListener('editor-file-action', nativeAction);
    return () => {
      window.removeEventListener('keydown', keyboard, true);
      window.removeEventListener('editor-file-action', nativeAction);
    };
  }, []);

  function create(id: string, slot: Slot, target = sessions[slot]) {
    if (!target) return;
    try {
      target.add(id, entryId);
      setSelection(undefined);
      setActive(slot);
      setAdding(false);
      setNewId('');
      setFilter('');
      setEntryId(id);
      changed();
    } catch (error) {status(cleanError(error), true);}
  }

  function openNewId() {
    if (views.some(({current}) => current?.composing || current?.compositionStarted)) return;
    cancelRename();
    if (adding) newIdInput.current?.focus();
    else {
      setNewId('');
      setAdding(true);
    }
  }

  function cancelNewId() {
    setAdding(false);
    setNewId('');
    newIdButton.current?.focus();
  }

  function cursor(score: Score) {
    const view = views[active].current;
    if (!session?.document.getEntry(entryId) || !view) return undefined;
    const span = session.projection(entryId);
    const selection = view.state.selection.main;
    const position = positionAtSource(score, session.document.sourceId, span.from + span.offsets[selection.head]);
    if (mode !== 'visual' || !position) return position;
    const page = visualPageAtSelection(score, headers[active], position, selection);
    // A backward caret at a shared boundary is at the end of the preceding
    // page. Its raw playback timestamp belongs to the next page.
    return page === position.page ? position : {page, time: score.pages[page].end + 0.125};
  }

  function navigate(origin: Origin) {
    const view = views[active].current;
    if (!session?.document.getEntry(entryId) || !view) return;
    const span = session.projection(entryId);
    const owner = origin.via.map(step => step.source).concat(origin.source).find(source =>
      source.sourceId === session.document.sourceId && source.from >= span.from && source.from <= span.to);
    if (!owner) {status('This glyph comes from a different dialogue file.'); return;}
    const anchor = span.editorOffset(owner.from - span.from);
    const head = span.editorOffset(Math.min(span.to, owner.to) - span.from);
    view.dispatch({selection: {anchor, head}, scrollIntoView: true});
    view.focus();
  }

  async function openProblem(finding: Finding, fix: boolean, definition = 0) {
    if (!project || !ruleEnabled(finding.rule, diagnosticSettings, translations) || busy || saving) return;
    if (views.some(({current}) => current?.composing || current?.compositionStarted)) return;
    const request = ++problemsRequest.current;
    pendingSelection.current = undefined;
    const current = () => request === problemsRequest.current && activeProject.current === project.id;
    const stale = () => status('This problem has changed. Select an updated result.', true);
    async function authored(file: string) {
      const loaded = sessionMap.current.get(file);
      if (loaded) return loaded.snapshot();
      const {sourceId, bytes} = await window.editor.readLanguage(project!.id, file);
      return sessionMap.current.get(file)?.snapshot() ?? DialogueDocument.fromBytes(sourceId, bytes);
    }
    let file = finding.language;
    try {
      if (finding.rule === 'duplicate-dialogue-id') {
        const document = await authored(file);
        if (!current()) return;
        const indices = document.duplicateIndices.get(finding.id.toLowerCase());
        if (!indices || indices.length !== finding.indices.length || indices.some((index, i) => index !== finding.indices[i])) return stale();
        const entry = document.entries[indices[definition]];
        if (!entry) return stale();
        if (definition !== indices.length - 1) {
          const start = Math.max(document.text.lastIndexOf('\n', entry.key.from - 1), document.text.lastIndexOf('\r', entry.key.from - 1)) + 1;
          setDefinitionView({file, id: entry.id, line: document.text.slice(0, start).split(/\r\n|\r|\n/).length,
            text: document.text.slice(start, entry.body.to)});
          return;
        }
      } else if (finding.rule === 'missing-translation') {
        if (finding.reference !== translations.reference || !translations.targets.includes(file)) return stale();
        const [reference, translated] = await Promise.all([authored(finding.reference), authored(file)]);
        if (!current()) return;
        const entry = reference.getEntry(finding.id);
        if (!entry || !missingTranslation(finding.reference, entry, file, translated)) return stale();
        if (!fix) file = finding.reference;
      }
    } catch (error) {
      if (current()) status(cleanError(error), true);
      return;
    }
    const shown = languages.indexOf(file);
    const slot: Slot = shown === 0 || shown === 1 ? shown : active;
    const target = shown >= 0 ? sessionMap.current.get(file) : await chooseLanguage(project, file, slot);
    if (!target || !current()) return;
    if (finding.rule === 'duplicate-dialogue-id' || finding.rule === 'missing-translation') {
      if (finding.rule === 'missing-translation' && fix) {
        if (target.document.getEntry(finding.id)) return stale();
        create(finding.id, slot, target);
      } else {
        const entry = target.document.getEntry(finding.id);
        if (!entry) return stale();
        cancelRename();
        dismissWidget();
        setActive(slot);
        setFilter('');
        setEntryId(entry.id);
      }
      return;
    }
    if (!target.document.getEntry(finding.id) || target.projection(finding.id).text !== finding.body) {
      return stale();
    }
    cancelRename();
    dismissWidget();
    setActive(slot);
    setEntryId(finding.id);
    setProblemTarget({finding, fix, slot, session: target, projectId: project.id});
  }

  useLayoutEffect(() => {
    if (!problemTarget) return;
    const {finding, fix, slot, session: target, projectId} = problemTarget;
    setProblemTarget(undefined);
    const view = views[slot].current;
    if (!ruleEnabled(finding.rule, diagnosticSettings) || activeProject.current !== projectId || target !== sessions[slot] ||
        entryId !== finding.id || !view || view.composing || view.compositionStarted) return;
    const body = view.state.doc.toString();
    if (body !== finding.body) return;
    const candidates = finding.rule === 'full-width-punctuation' ? punctuationWarnings(finding.language, finding.id, body)
      : finding.rule === 'ascii-punctuation-spacing' ? spacingWarnings(finding.language, finding.id, body)
      : finding.rule === 'command-validation' ? commandWarnings(finding.id, body) : [finding];
    const warning = candidates.find(item => item.from === finding.from && item.to === finding.to);
    if (!warning) return;
    view.focus();
    view.dispatch({selection: {anchor: warning.from, head: warning.to}, scrollIntoView: true});
    if (fix && warning.rule === 'full-width-punctuation') applyPunctuationFix(view, [warning]);
    if (fix && warning.rule === 'ascii-punctuation-spacing') applySpacingFix(view, warning);
    if (mode === 'visual' && !layoutFor(target)) deferSelection(slot, view);
  }, [problemTarget]);

  useEffect(() => {
    const pending = pendingSelection.current;
    if (!pending) return;
    const {view, slot, selection} = pending;
    if (mode !== 'visual' || slot !== active || views[slot].current !== view ||
        !view.hasFocus || view.state.selection.main !== selection) {
      pendingSelection.current = undefined;
      return;
    }
    if (layoutFor(sessions[slot])) editorSelection(slot, view);
  }, [layouts, active, mode]);

  function closeMenu(action: () => void) {
    if (fileMenu.current) {
      fileMenu.current.open = false;
      const recent = fileMenu.current.querySelector<HTMLDetailsElement>('.recent-projects');
      if (recent) recent.open = false;
    }
    action();
  }

  const available = !busy && !saving && !fontGeneratorOpen;
  const canEditFromMenu = available && !settingsOpen && !widgetEdit && !deletion && !definitionView;
  const storedRecents = useMemo(() => preferences.recent.map(paths => ({
    paths, id: 'recent-' + crypto.randomUUID(),
  })), [preferences.recent]);
  const recentActions = storedRecents.map(({paths, id}) => ({
    id, label: paths.mod.split(/[\\/]/).at(-1) || paths.mod, path: paths.mod, enabled: available, run: () => void openMod(paths),
  }));
  const fileActions: {id: string; label: string; enabled: boolean; hint?: string; run?: () => void}[] = [
    {id: 'open', label: t('Open…'), enabled: available, run: () => void openMod(), hint: mac ? '⌘O' : 'Ctrl+O'},
    {id: 'recent', label: t('Open Recent'), enabled: available && recentActions.length > 0},
    {id: 'new-id', label: t('New ID'), enabled: canEditFromMenu && !!session, run: openNewId, hint: mac ? '⌘T' : 'Ctrl+T'},
    {id: 'refresh', label: t('Refresh resources'), enabled: canEditFromMenu && !!project, run: () => void refreshResources()},
    {id: 'save', label: t(saving ? 'Saving…' : 'Save'), enabled: canEditFromMenu && !!session?.dirty, run: () => void save(), hint: mac ? '⌘S' : 'Ctrl+S'},
    {id: 'save-all', label: t('Save All'), enabled: canEditFromMenu && !!dirtyCount, run: () => void save(true), hint: mac ? '⇧⌘S' : 'Ctrl+Shift+S'},
    ...(['undo', 'redo'] as const).flatMap(direction => {
      const action = explorerHistory.current[direction].at(-1);
      if (!action) return [];
      const label = action.kind === 'rename' ? (direction === 'undo' ? 'Undo rename' : 'Redo rename')
        : action.kind === 'delete' ? (direction === 'undo' ? 'Undo delete' : 'Redo delete')
        : (direction === 'undo' ? 'Undo reorder' : 'Redo reorder');
      return [{id: direction, label: t(label), enabled: canEditFromMenu && !!explorerAction(direction), run: () => undoExplorer(direction)}];
    }),
    {id: 'reload', label: t('Reload'), enabled: canEditFromMenu && !!session, run: () => void reload(), hint: 'F5'},
    {id: 'settings', label: t('Settings'), enabled: canEditFromMenu, run: openSettings, hint: mac ? '⌘,' : 'Ctrl+,'},
    ...(!mac && '__TAURI_INTERNALS__' in window ? [{
      id: 'about', label: t('About'), enabled: available, run: () => window.alert(t('Celeste Dialogue Editor') + ' ' + version),
    }] : []),
  ];

  function runFileAction(id: string) {
    if (definitionView || deletion) return;
    if (id !== 'open' && !id.startsWith('recent-') && document.querySelector('.command-picker[open]')) return;
    const action = fileActions.find(item => item.id === id) ?? recentActions.find(item => item.id === id);
    if (action?.enabled && action.run) closeMenu(action.run);
  }

  const serializedMenu = JSON.stringify({title: t('File'),
    items: fileActions.map(({id, label, enabled}) => ({id, label, enabled})),
    recent: recentActions.map(({id, label, path, enabled}) => ({
      id, label: recentActions.some(item => item.id !== id && item.label === label) ? path : label, enabled,
    })),
  });
  const menuSync = useRef(Promise.resolve());
  useEffect(() => {
    const sync = window.editor.syncFileMenu;
    if (!sync) return;
    menuSync.current = menuSync.current.then(() => sync(JSON.parse(serializedMenu))).catch(error => console.error(error));
  }, [serializedMenu]);

  const message = diagnostic(notice?.message ?? '');
  return <div className="app-shell">
    <header className="toolbar">
      <details className="file-menu" ref={fileMenu}>
        <summary>{t("File")} <span aria-hidden="true">⌄</span></summary>
        <div className="file-dropdown">
          {fileActions.map(({id, label, enabled, hint}) => id === 'recent' && recentActions.length ? <details className="recent-projects" key={id}>
            <summary>{label} <span aria-hidden="true">⌄</span></summary>
            {recentActions.map(item => <button key={item.id} title={item.path} disabled={!item.enabled} onClick={() => runFileAction(item.id)}>
              <span>{item.label}</span>
            </button>)}
          </details> : <button key={id} disabled={!enabled} className={id === 'save' ? 'save-button' : undefined}
            onClick={() => runFileAction(id)} aria-keyshortcuts={id === 'open' ? (mac ? 'Meta+O' : 'Control+O') : undefined}>
            <span>{label}</span>{hint && <kbd>{hint}</kbd>}
          </button>)}
        </div>
      </details>
      <div className="toolbar-actions">
        {([0, 1] as const).map(slot => <label className="language-label" key={slot}>
          {t(slot === 0 ? 'Language' : 'Second language')}
          <select aria-label={t(slot === 0 ? 'Dialogue language' : 'Second language')} value={languages[slot]}
            disabled={!project?.languages.length || busy || (slot === 1 && project.languages.length < 2)}
            onChange={event => {if (project) void chooseLanguage(project, event.target.value, slot);}}>
            {(slot === 1 || !languages[slot]) && <option value="">{t(slot === 0 ? 'Select a file' : 'None')}</option>}
            {project?.languages.filter(file => file !== languages[slot === 0 ? 1 : 0]).map(file => <option key={file} value={file}>
              {label(file)}{sessionMap.current.get(file)?.dirty ? ' •' : ''}
            </option>)}
          </select>
        </label>)}
      </div>
    </header>
    <main className={'workspace' + (problemsOpen ? ' with-problems' : '')} style={{'--left': leftWidth + 'fr', '--right': (1 - leftWidth) + 'fr'} as CSSProperties}>
      <div className="left-workspace" style={{'--top': previewHeight + 'fr', '--bottom': (1 - previewHeight) + 'fr'} as CSSProperties}>
        <PreviewPane project={project} session={session}
          id={session?.document.getEntry(entryId) ? entryId : ''} context={previewContext} cursor={cursor} navigate={navigate}
          language={filename} onPortraits={setPortraits} onFontCoverage={onFontCoverage} onLayout={rememberLayout} onPage={setShownPage} requestedPage={pageRequest} other={other && {session: other, label: label(languages[otherSlot])}} />
        <Separator axis="y" value={previewHeight} onChange={value => setPreviewHeight(clamp(value, 0.31, 0.73))} />
        <section className="explorer panel" aria-label={t("Dialogue ID explorer")}>
          <div className="panel-heading"><h2>{t("Dialogue IDs")}</h2>
            <div className="explorer-actions">
              <button type="button" className="button small" aria-label={t('Locate Current Dialogue')} title={t('Locate Current Dialogue')}
                disabled={!entryId || !entries.has(entryId.toLowerCase())} onClick={() => {
                  if (!visible.some(id => id.toLowerCase() === entryId.toLowerCase())) setFilter('');
                  cancelRename();
                  focusEntry(entries.get(entryId.toLowerCase())!);
                }}><Icon name="locate" /></button>
              <IdTemplatePicker key={project?.paths.mod ?? ''} t={t} suggestions={project?.idTemplateSuggestions}
                onUse={session && canEditFromMenu ? id => {
                  openNewId();
                  setNewId(id);
                  requestAnimationFrame(() => newIdInput.current?.focus());
                } : undefined} />
              <button ref={newIdButton} type="button" className="button small" disabled={!session || !canEditFromMenu}
                aria-keyshortcuts={mac ? 'Meta+T' : 'Control+T'} title={t('New ID ({shortcut})', {shortcut: mac ? '⌘T' : 'Ctrl+T'})}
                onClick={() => runFileAction('new-id')}><Icon name="add" /> {t("New ID")}</button>
            </div>
          </div>
          <div className="search-field"><Icon name="search" />
            <input type="search" aria-label={t("Search dialogue IDs")} placeholder={t("Search IDs…")} value={filter}
              disabled={!session} onChange={event => setFilter(event.target.value)} />
          </div>
          {adding && <form className="new-entry" onSubmit={event => {event.preventDefault(); if (!busy && !saving) create(newId.trim(), active);}}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing && event.key === 'Enter') event.preventDefault();
            }}>
            <input ref={newIdInput} autoFocus required value={newId} aria-label={t("New dialogue ID")} placeholder="NEW_DIALOGUE_ID" onChange={event => setNewId(event.target.value)} />
            <button className="button primary" type="submit">{t("Add")}</button>
            <button className="button small" type="button" onClick={cancelNewId}>{t('Cancel')}</button>
          </form>}
          <div className="entry-list" ref={explorer.ref} onScroll={explorer.onScroll}
            onDragOver={event => {
              if (!draggedId || !canReorder) return;
              const list = event.currentTarget;
              const rect = list.getBoundingClientRect();
              if (event.clientY < rect.top + 22) list.scrollTop -= 12;
              else if (event.clientY > rect.bottom - 22) list.scrollTop += 12;
            }}
            onKeyDown={event => {
              if (!(event.target instanceof HTMLButtonElement) || !event.target.dataset.entryId) return;
              const index = visible.indexOf(event.target.dataset.entryId);
              const next = ({ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: visible.length - 1} as Record<string, number>)[event.key];
              if (next === undefined) return;
              event.preventDefault();
              const id = visible[Math.max(0, Math.min(visible.length - 1, next))];
              if (id) focusEntry(id);
            }}>
            <div style={{position: 'relative', paddingTop: explorer.before, paddingBottom: explorer.after}}>
            {mounted.map(id => {
              if (renameDraft?.id.toLowerCase() === id.toLowerCase()) {
                const update = (patch: Partial<RenameDraft>) => setRenameDraft({...renameDraft, ...patch});
                return <div key={id} ref={explorer.expandedRef}><RenameEntry name={renameDraft.name} localization={!!languages[1]} allLanguages={renameDraft.all}
                  review={renameDraft.review} updateReferences={renameDraft.update} busy={busy} error={diagnostic(renameDraft.error)}
                  setName={name => update({name, error: '', review: undefined, update: false})}
                  setAllLanguages={all => update({all, error: '', review: undefined, update: false})}
                  setUpdateReferences={next => update({update: next})}
                  save={() => void submitRename(renameDraft)} cancel={() => {cancelRename(); focusEntry(id);}} /></div>;
              }
              const missing = languages[1] && languages.filter((_, index) => !sessions[index]?.document.getEntry(id)).map(label).join(', ');
              const key = id.toLowerCase();
              const picked = selection?.ids.has(key) ?? entryId.toLowerCase() === key;
              return <button key={id} type="button" data-entry-id={id} draggable={reorderable.has(key)}
                style={id === pinned ? {position: 'absolute', top: rowTop(draggedIndex, -1, 0), pointerEvents: 'none'} : undefined}
                tabIndex={id === pinned ? -1 : undefined}
                className={'entry ' + (entryId.toLowerCase() === key ? 'selected' : '')}
                aria-pressed={picked} data-multi-selected={picked && selection !== undefined ? 'true' : undefined}
                data-drop={drop?.id === key ? (drop.after ? 'after' : 'before') : undefined}
                onDragStart={event => {
                  if (!reorderable.has(key)) {event.preventDefault(); return;}
                  setDraggedId(key);
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', id);
                }}
                onDragEnd={clearDrag}
                onDragOver={event => {
                  if (!draggedId || !reorderable.has(key) || draggedId === key) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  const bounds = event.currentTarget.getBoundingClientRect();
                  const after = event.clientY > bounds.top + bounds.height / 2;
                  if (drop?.id !== key || drop.after !== after) setDrop({id: key, after});
                }}
                onDragLeave={event => {
                  if (drop?.id === key && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDrop(undefined);
                }}
                onDrop={event => {
                  if (!draggedId || !reorderable.has(key)) return;
                  event.preventDefault();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  reorderEntry(key, event.clientY > bounds.top + bounds.height / 2);
                }}
                aria-current={entryId.toLowerCase() === key ? 'true' : undefined}
                onClick={event => pickEntry(id, mac ? event.metaKey : event.ctrlKey, event.shiftKey)}
                onDoubleClick={event => {if (!event.shiftKey && !event.metaKey && !event.ctrlKey) beginRename(id);}}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    if (!selection || selection.ids.size <= 1) beginRename(id);
                  }
                }}
                onContextMenu={event => {
                  event.preventDefault();
                  if (busy || saving) return;
                  const selectedIds = picked && selection ? visible.map(item => item.toLowerCase()).filter(item => selection.ids.has(item)) : [key];
                  if (!picked) pickEntry(id);
                  setEntryMenu({id, ids: selectedIds, x: event.clientX, y: event.clientY});
                }}>
                <span className="entry-name">{id}</span><span className="entry-accessories">
                  {missing && <span className="missing-translation" title={t('Missing {name}', {name: missing})}>{t('Missing {name}', {name: missing})}</span>}
                  {sessions.some(item => item?.document.getEntry(id) && item.entryDirty(id)) &&
                    <span className="dirty-dot" title={t("Unsaved changes")} aria-label={t("Unsaved changes")} />}
                </span>
              </button>;
            })}
            </div>
            {!visible.length && <div className="empty explorer-empty"><strong>{
              t(filter ? 'No matching IDs' : project && !project.languages.length ? 'No dialogue files found'
                : session ? 'This file has no dialogue IDs' : 'Open an unpacked mod')
            }</strong><span>{!filter && project && !project.languages.length ? t('Add a .txt file in the mod’s Dialog folder, then reopen it.') : ''}</span></div>}
          </div>
          <footer className="explorer-footer" title={t(languages[1] ? 'Switch to one language to reorder dialogue IDs.'
            : filter.trim() ? 'Clear the search to reorder dialogue IDs.' : 'Drag a dialogue ID to reorder it in the file.')}>{filter ? t('{visible} of {total} IDs', {visible: visible.length, total: entries.size})
            : t(entries.size === 1 ? '{count} ID' : '{count} IDs', {count: entries.size})}</footer>
        </section>
      </div>
      <Separator axis="x" value={leftWidth} onChange={value => setLeftWidth(clamp(value, 0.27, 0.63))} />
      <section className="author-workspace" aria-label={t("Dialogue editors")}>
        <AuthorToolbar view={views[active].current} mode={mode} setMode={setMode} choices={choices} setChoices={setChoices}
          shortcuts={shortcuts} portraitLibrary={portraits} references={references} updates={toolbarUpdates} />
        <div className={'editor-panes' + (languages[1] ? ' dual' : '')}>
          {([0, 1] as const).filter(slot => slot === 0 || languages[1]).map(slot =>
            <EditorPane key={slot} session={sessions[slot]} id={entryId} viewRef={views[slot]} language={languages[slot]}
              mode={mode} uiLocale={language} shortcuts={shortcuts} choices={choices} active={active === slot} onActivate={() => setActive(slot)}
              checkPunctuation={diagnosticSettings.fullWidth}
              onWarnings={(body, warnings) => liveProblems[slot].update(languages[slot], entryId, body, warnings)}
              onChange={changed} onSelection={(editor, mounted) => editorSelection(slot, editor, mounted)} headers={headers[slot]}
              activePage={active === slot ? shownPage : -1} onPage={page => goToPage(slot, page)}
              onDiagnosticUpdate={visualDiagnostics.enabled ? visualDiagnostics.update : undefined}
              onVisualEdit={(edit, anchor, view) => {setActive(slot); setWidgetEdit({edit, anchor, view});}} onError={text => status(text, true)} onCreate={() => create(entryId, slot)} />)}
        </div>
      </section>
    </main>
    <ProblemsDock key={project?.id} project={project} sources={problemSources}
      primary={languages[0]} secondary={languages[1]} active={filename} id={entryId}
      live={liveProblems} open={problemsOpen} setOpen={setProblemsOpen}
      settings={diagnosticSettings} translations={translations} coverage={fontCoverage?.projectId === project?.id ? fontCoverage?.lookup : undefined}
      openFontGenerator={project && window.editor.fontSources ? () => setFontGeneratorOpen(true) : undefined}
      busy={busy || saving} navigate={(finding, fix, definition) => void openProblem(finding, fix, definition)}
      message={<span role="status" className={notice?.error ? 'status-error' : ''} title={message}>{message || filename || t('Local workspace')}</span>}
      unsaved={<span>{dirtyCount ? <><i className="dirty-dot" /> {dirtyCount === 1 ? t('1 unsaved file') : t('{count} unsaved files', {count: dirtyCount})}</> : t('No unsaved changes')}</span>} />
    {entryMenu && <EntryMenu x={entryMenu.x} y={entryMenu.y} count={entryMenu.ids.length}
      rename={entryMenu.ids.length === 1 ? () => beginRename(entryMenu.id) : undefined} remove={() => requestDeletion(entryMenu)}
      close={restore => {setEntryMenu(undefined); if (restore) focusEntry(entryMenu.id);}} />}
    {fontGeneratorOpen && project && window.editor.fontSources && <FontGenerator key={project.id} project={project}
      bridge={window.editor.fontSources} session={session} filename={filename} entry={entryId} close={() => setFontGeneratorOpen(false)}
      installed={() => {setFontGeneratorOpen(false); void refreshResources(true);}} />}
    {deletion && <DeleteEntries language={label(deletion.file)} count={deletion.ids.length} skipped={deletion.skipped} inherited={deletion.inherited}
      cancel={() => {setDeletion(undefined); focusEntry(deletion.anchor);}} confirm={confirmDeletion} />}
    {widgetEdit && <WidgetEditor key={widgetEdit.edit.from}
      selection={widgetEdit} library={portraits} references={references} close={dismissWidget} />}
    {definitionView && <ReadOnlyDefinition {...definitionView} close={() => setDefinitionView(undefined)} />}
    {settingsOpen && <ProjectSettings paths={project?.paths} context={context} preferences={preferences} busy={busy}
      uiLocale={language} onLanguage={changeLanguage} languageError={languageError}
      diagnostics={diagnosticSettings} onDiagnostic={changeDiagnostic}
      translationLanguages={project?.languages ?? []} translations={translations} onTranslations={settings => {
        if (!translationKey) return;
        setTranslationChange({key: translationKey, settings});
        try {localStorage.setItem(translationKey, JSON.stringify(settings));}
        catch {setSettingsError(t('Could not save the diagnostics setting.'));}
      }}
      error={settingsError} appearance={appearance} onAppearance={changeAppearance} appearanceError={appearanceError}
      uiScale={uiScale} onUiScale={changeUiScale} scaleError={scaleError}
      visualDiagnostics={visualDiagnostics}
      dependencyWarnings={project?.dependencyWarnings} discoveryLog={project?.discoveryLog} onClose={() => setSettingsOpen(false)} onApply={apply} />}
  </div>;
}

createRoot(document.getElementById('root')!).render(process.env.CELESTE_PROFILE === '1'
  ? <Profiler id="App" onRender={(_id, _phase, duration) => recordTiming('React App', duration)}><App /></Profiler>
  : <App />);
