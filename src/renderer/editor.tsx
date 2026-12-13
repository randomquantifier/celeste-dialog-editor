import type {RenameIds} from './rename.ts';
import type {DialogueDocument} from '../core/document.ts';
import {t} from './language.ts';
import {defaultKeymap, history, historyField, historyKeymap, isolateHistory} from '@codemirror/commands';
import {Compartment, EditorState, Prec, Transaction} from '@codemirror/state';
import {closeHoverTooltips, Decoration, EditorView, keymap, lineNumbers, MatchDecorator, ViewPlugin} from '@codemirror/view';
import type {ViewUpdate} from '@codemirror/view';
import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {RefObject} from 'react';
import type {LanguageSession} from './session.ts';
import {referenceTarget} from '../core/dialogue-syntax.ts';
import {commands, defaultShortcuts, effects, planFormat} from './format.ts';
import type {Effect, Shortcuts} from './format.ts';
import {ColorPicker} from './color-picker.tsx';
import type {AttributeColor} from './attributes.ts';
import {pageLayout, refreshVisualLabels, visualMode} from './visual.ts';
import type {PageHeader, VisualEdit} from './widgets.ts';
import type {UiLanguage} from '../i18n.ts';
import type {TextEdit} from '../core/document.ts';
import type {PunctuationWarning} from '../core/punctuation.ts';
import {applyPunctuationFix, punctuationExtension, punctuationHover} from './punctuation.ts';

const marks = {
  comment: Decoration.mark({class: 'dialogue-comment'}),
  portrait: Decoration.mark({class: 'dialogue-portrait'}),
  reference: Decoration.mark({class: 'dialogue-reference'}),
  command: Decoration.mark({class: 'dialogue-command'}),
  flow: Decoration.mark({class: 'dialogue-flow'}),
};

function commandMark(token: string) {
  if (token.startsWith('[')) return marks.portrait;
  if (referenceTarget(token) !== undefined || /^\{savedata\b/i.test(token)) return marks.reference;
  if (/^\{(?:n|break|(?:silent_)?trigger\b|anchor\b|[.\d])/i.test(token)) return marks.flow;
  return marks.command;
}

const matcher = new MatchDecorator({
  regexp: /^[^\S\r\n]*#.*$|\[[^\]\r\n]+\]|\{[^}\r\n]*\}/g,
  decorate(add, from, to, match) {
    const token = match[0];
    if (!token.trimStart().startsWith('#')) add(from, to, commandMark(token));
    else if (from > 0) add(from, to, marks.comment);
    else {
      // The first line follows ID=, so a leading # there is literal dialogue.
      for (const item of commands(token)) add(item.from, item.to, commandMark(item.raw));
    }
  },
});

const highlighting = ViewPlugin.define(view => ({
  decorations: matcher.createDeco(view),
  update(update) {this.decorations = matcher.updateDeco(update, this.decorations);},
}), {decorations: plugin => plugin.decorations});

const extensions = [
  history(), EditorView.lineWrapping,
  // This editor has no syntax tree. Mod-i is available for Wave.
  keymap.of([...defaultKeymap.filter(binding => binding.key !== 'Mod-i'), ...historyKeymap]),
  EditorView.theme({}, {dark: true}),
];

const histories = new WeakMap<LanguageSession, Map<string, ReturnType<EditorState['toJSON']>>>();
const fields = {history: historyField};

export function rememberEditor(session: LanguageSession, id: string, view: EditorView) {
  histories.get(session)?.set(id.toLowerCase(), view.state.toJSON(fields));
}

export function detachEntryHistories(session: LanguageSession, ids: readonly string[]) {
  const cache = histories.get(session);
  const removed = new Map<string, ReturnType<EditorState['toJSON']>>();
  for (const id of ids) {
    const key = id.toLowerCase();
    const state = cache?.get(key);
    if (state) removed.set(key, state);
    cache?.delete(key);
  }
  return removed;
}

export function restoreEntryHistories(session: LanguageSession, states: ReturnType<typeof detachEntryHistories>) {
  const cache = histories.get(session);
  for (const [key, state] of states) cache?.set(key, state);
}

export function applyEditorRename(session: LanguageSession, document: DialogueDocument, edits: TextEdit[], ids: RenameIds) {
  const cache = histories.get(session);
  const previous = [...(cache ?? [])].flatMap(([id, json]) => {
    if (!session.document.getEntry(id)) return [];
    return [{id, json, body: session.projection(id)}];
  });
  session.applyStructure(document, edits, ids);
  if (!cache) return;
  cache.clear();
  for (const {id, json, body} of previous) {
    if (json.doc !== body.text) continue;
    const key = id === ids.from.toLowerCase() ? ids.to.toLowerCase() : id;
    const after = session.projection(key).text;
    if (after === body.text) {cache.set(key, json); continue;}
    const changes = edits.filter(edit => edit.from >= body.from && edit.to <= body.to).map(edit => ({
      from: body.editorOffset(edit.from - body.from), to: body.editorOffset(edit.to - body.from), insert: edit.text,
    }));
    const state = EditorState.fromJSON(json, {extensions: [history()]}, fields);
    const mapped = state.update({changes, annotations: Transaction.addToHistory.of(false)}).state;
    if (mapped.doc.toString() === after) cache.set(key, mapped.toJSON(fields));
  }
}

export type FormatChoices = {color: string; speed: string};

export function formatSelection(view: EditorView, effect: Effect, value?: string | boolean, toggle = true,
  {anchor, head} = view.state.selection.main) {
  if (view.composing || view.compositionStarted) return false;
  return formatRange(view, anchor, head, effect, value, toggle);
}

function formatRange(view: EditorView, anchor: number, head: number, effect: Effect, value?: string | boolean, toggle = false) {
  const plan = planFormat(view.state.doc.toString(), anchor, head, effect, value, toggle);
  if (plan) {
    view.dispatch({changes: plan.changes, selection: {anchor: plan.anchor, head: plan.head},
      annotations: [Transaction.userEvent.of('input.format'), isolateHistory.of('full')], scrollIntoView: true});
  }
  view.focus();
  return true;
}

export function insertCommand(view: EditorView, source: string) {
  if (view.composing || view.compositionStarted) return;
  const {from, to} = view.state.selection.main;
  if (view.state.sliceDoc(from, to) === source) {view.focus(); return;}
  view.dispatch({changes: {from, to, insert: source}, selection: {anchor: from + source.length},
    annotations: [Transaction.userEvent.of('input.command'), isolateHistory.of('full')], scrollIntoView: true});
  view.focus();
}

export function EditorPane({session, id, viewRef, onChange, onError, language, active, mode,
  shortcuts, choices, uiLocale, checkPunctuation, onActivate, onSelection, onCreate, headers, activePage, onPage, onVisualEdit, onDiagnosticUpdate, onWarnings}: {
  session?: LanguageSession; id: string; viewRef: RefObject<EditorView | null>;
  onChange: (dirtyChanged: boolean) => void; onError: (message: string) => void;
  language: string; active: boolean; mode: 'source' | 'visual'; shortcuts: Shortcuts; checkPunctuation: boolean;
  choices: FormatChoices; uiLocale: UiLanguage; onActivate: () => void; onSelection: (view?: EditorView, mounted?: boolean) => void; onCreate: () => void;
  headers?: PageHeader[]; activePage: number; onPage: (page: number) => void;
  onVisualEdit: (edit: VisualEdit, anchor: HTMLElement, view: EditorView) => void;
  onDiagnosticUpdate?: (update: ViewUpdate) => void;
  onWarnings: (body: () => string, warnings: readonly PunctuationWarning[]) => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const latest = useRef({onChange, onError, onSelection, choices, onPage, onVisualEdit, onDiagnosticUpdate, onWarnings});
  latest.current = {onChange, onError, onSelection, choices, onPage, onVisualEdit, onDiagnosticUpdate, onWarnings};
  const languageAttributes = useRef(new Compartment());
  const presentation = useRef(new Compartment());
  const shortcutKeys = useRef(new Compartment());
  const punctuation = useRef(new Compartment());
  const warningField = useMemo(() => punctuationExtension(language, id), [language, id]);
  const lint = useMemo(() => checkPunctuation && language.toLowerCase() === 'english.txt'
    ? [warningField, punctuationHover(warningField)] : [], [checkPunctuation, language, warningField]);
  const [warningCount, setWarningCount] = useState(0);
  const [canFixPunctuation, setCanFixPunctuation] = useState(false);
  function showWarningCount(state?: EditorState) {
    const warnings = state?.field(warningField, false)?.warnings;
    latest.current.onWarnings(() => state?.doc.toString() ?? '', warnings ?? []);
    setWarningCount(warnings?.length ?? 0);
    setCanFixPunctuation(warnings?.some(warning => warning.fix) ?? false);
  }
  const [attributeColor, setAttributeColor] = useState<AttributeColor>();
  const visual = useRef<ReturnType<typeof visualMode> | null>(null);
  if (!visual.current) visual.current = visualMode({
    openColor: setAttributeColor,
    previewPage: page => latest.current.onPage(page),
    edit: (edit, anchor, view) => latest.current.onVisualEdit(edit, anchor, view),
    attribute: (view, run, effect, value) => {
      const selection = view.state.selection.main;
      const useSelection = !selection.empty && (value === undefined || effect === 'size' || effect === 'obfuscate' || effect === 'caseshift');
      const selectedValue = effect === 'color' || effect === 'speed' ? latest.current.choices[effect] : undefined;
      formatRange(view, useSelection ? selection.anchor : run.from, useSelection ? selection.head : run.to,
        effect, value ?? selectedValue);
    },
  });
  const contentLabels = () => EditorView.contentAttributes.of({'aria-label': t('Dialogue source'), spellcheck: 'false'});
  function bindings(map: Shortcuts) {
    return Prec.high(keymap.of(effects.flatMap(effect => {
      const key = map[effect] ?? defaultShortcuts[effect];
      return key ? [{key, run: (view: EditorView) => formatSelection(view, effect,
        effect === 'color' || effect === 'speed' ? latest.current.choices[effect] : undefined)}] : [];
    })));
  }
  const structureVersion = session?.structureVersion;
  const hasEntry = Boolean(id && session?.document.getEntry(id));
  useLayoutEffect(() => {
    if (!parent.current || !session?.document.getEntry(id)) {showWarningCount(); return;}
    let cache = histories.get(session);
    if (!cache) {cache = new Map(); histories.set(session, cache);}
    const document = session.projection(id).text;
    const previous = cache.get(id.toLowerCase());
    // Mount with the current settings. Later changes reconfigure the same view
    // through compartments so selection and undo history survive.
    const options = {extensions: [...extensions,
      languageAttributes.current.of(contentLabels()),
      presentation.current.of(mode === 'visual' ? visual.current! : [lineNumbers(), highlighting]),
      shortcutKeys.current.of(bindings(shortcuts)),
      punctuation.current.of(lint),
      EditorView.updateListener.of(update => {
        if (update.state.field(warningField, false) !== update.startState.field(warningField, false)) showWarningCount(update.state);
        latest.current.onDiagnosticUpdate?.(update);
        if (update.selectionSet || update.docChanged) latest.current.onSelection(update.selectionSet && !update.docChanged ? update.view : undefined);
      }),
    ]};
    const state = previous?.doc === document
      ? EditorState.fromJSON(previous, options, fields)
      : EditorState.create({doc: document, ...options});
    const view = new EditorView({
      state, parent: parent.current,
      dispatchTransactions(transactions, editor) {
        for (const transaction of transactions) {
          const priorDirty = transaction.docChanged && session.entryDirty(id);
          const priorFileDirty = transaction.docChanged && session.dirty;
          if (transaction.docChanged) {
            const edits: TextEdit[] = [];
            transaction.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
              edits.push({from, to, text: inserted.toString()});
            });
            try {
              session.edit(id, edits, transaction.newDoc.toString());
            } catch (error) {
              latest.current.onError(error instanceof Error ? error.message : String(error));
              break;
            }
          }
          editor.update([transaction]);
          if (transaction.docChanged) latest.current.onChange(priorDirty !== session.entryDirty(id) || priorFileDirty !== session.dirty);
        }
      },
    });
    viewRef.current = view;
    showWarningCount(view.state);
    latest.current.onSelection(undefined, true);
    return () => {
      if (session.structureVersion === structureVersion) rememberEditor(session, id, view);
      latest.current.onWarnings(() => '', []);
      if (viewRef.current === view) viewRef.current = null;
      view.destroy();
    };
  }, [session, id, viewRef, hasEntry, structureVersion, warningField]);

  useLayoutEffect(() => {
    viewRef.current?.dispatch({effects: punctuation.current.reconfigure(lint)});
  }, [lint, viewRef]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view) view.dispatch({effects: [
      presentation.current.reconfigure(mode === 'visual' ? visual.current! : [lineNumbers(), highlighting]),
      shortcutKeys.current.reconfigure(bindings(shortcuts)),
    ]});
  }, [mode, shortcuts, viewRef]);

  useLayoutEffect(() => {
    if (mode === 'visual' && headers) viewRef.current?.dispatch({effects: pageLayout.of({headers, active: activePage})});
  }, [headers, activePage, mode, session, id, hasEntry, viewRef, structureVersion]);

  useLayoutEffect(() => {
    viewRef.current?.dispatch({effects: [languageAttributes.current.reconfigure(contentLabels()), refreshVisualLabels.of(null), closeHoverTooltips]});
  }, [uiLocale, viewRef]);

  function closeAttributeColor(value?: string) {
    const current = attributeColor;
    setAttributeColor(undefined);
    if (value !== undefined) current?.apply(value);
    requestAnimationFrame(() => {if (current?.view.dom.isConnected) current.view.focus();});
  }

  return <section className={'editor panel source-pane' + (mode === 'visual' ? ' visual-pane' : '') + (active ? ' active-pane' : '')}
    aria-label={t('{name} editing area', {name: language || t('Dialogue')})} onFocusCapture={onActivate} onPointerDown={onActivate}>
    <div className="panel-heading"><h2>{language.replace(/\.txt$/i, '') || t('Source')}</h2>{id && <code>{id}=</code>}</div>
    <div className="editor-body">
      <div className="codemirror" ref={parent} hidden={!hasEntry} />
      {!hasEntry && <div className="empty"><strong>{t(id && session ? 'Missing translation' : 'No dialogue selected')}</strong>
        {id && session ? <button className="button create-translation" onClick={onCreate}>{t('Create {id}', {id})}</button>
          : <span>{t("Select an ID in the explorer to edit its source.")}</span>}</div>}
    </div>
    <footer className="editor-footer">
      <span>{t(active ? 'Preview language' : 'Celeste Dialog')}{session?.dirty && ' · ' + t('Unsaved')}</span>
      {warningCount > 0 && <div className="punctuation-actions">
        <span>{t(warningCount === 1 ? '{count} punctuation warning' : '{count} punctuation warnings', {count: warningCount})}</span>
        <button type="button" className="button small" disabled={!canFixPunctuation}
          title={t('Apply all safe punctuation replacements in this entry')}
          onClick={() => {
            const view = viewRef.current;
            const warnings = view?.state.field(warningField, false)?.warnings;
            if (view && warnings) applyPunctuationFix(view, warnings);
          }}>{t('Fix All')}</button>
      </div>}
      <span>{session?.document.encoding.toUpperCase() ?? '–'}{session?.document.hasBom && ' BOM'}</span>
    </footer>
    {attributeColor && <ColorPicker title={t('Text color')} initial={attributeColor.initial} previewText={attributeColor.previewText}
      apply={closeAttributeColor} clear={() => closeAttributeColor('')} close={() => closeAttributeColor()} />}
  </section>;
}
