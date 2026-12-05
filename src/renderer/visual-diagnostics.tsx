import {useEffect, useRef, useState} from 'react';
import type {RefObject} from 'react';
import type {BlockInfo, EditorView, ViewUpdate} from '@codemirror/view';
import type {UiScale} from '../ui-scale.ts';
import {t} from './language.ts';

type Context = {uiScale: UiScale; activePane: number; previewPage: number; requestedPage?: number};
type Stage = {kind: 'sourceMapping'; head: number; assoc: number; mappedPage: number | null; selectedPage: number | null; insideSourceSpan: boolean;
    mappedGlyph: boolean; mappedBoundary?: 'explicit' | 'source-line' | 'automatic'; willRequestPage: boolean}
  | {kind: 'pageRequest'; page: number};
type Point = {x: number; y: number};

function bounds(rect?: DOMRect) {
  return rect && {left: rect.left, top: rect.top, width: rect.width, height: rect.height};
}

function blockInfo(block: BlockInfo, y = block.top) {
  const {from, to, top, height, type} = block;
  return {from, to, top, height, type: typeof type === 'number' ? type :
    [...type].sort((a, b) => Math.abs(a.top - y) - Math.abs(b.top - y)).slice(0, 8)
      .map(part => ({from: part.from, to: part.to, top: part.top, height: part.height,
        type: typeof part.type === 'number' ? part.type : 'composite'}))};
}

function selection(view: EditorView) {
  const {main, ranges} = view.state.selection;
  return {anchor: main.anchor, head: main.head, assoc: main.assoc, ranges: ranges.length, focused: view.hasFocus};
}

function positionInEditor(view: EditorView, node: Node | null, offset = 0) {
  if (!node || !view.contentDOM.contains(node)) return null;
  try {return view.posAtDOM(node, offset);}
  catch {return null;}
}

const targetKinds = ['visual-page-footer', 'visual-page-gap', 'visual-page-header', 'visual-page-block',
  'command-widget', 'cm-line', 'cm-content', 'cm-scroller'];

function targetInfo(node: EventTarget | null) {
  if (!(node instanceof Element)) return null;
  const tag = ['DIV', 'SPAN', 'BUTTON', 'SVG', 'PATH'].find(value => value.toLowerCase() === node.localName);
  const line = node.closest('.cm-line');
  return {tag, kind: targetKinds.find(kind => node.closest('.' + kind)), rect: bounds(node.getBoundingClientRect()),
    lineRect: bounds(line?.getBoundingClientRect()), blankLine: line ? !line.textContent?.trim() : undefined};
}

function sample(view: EditorView, point: Point, context: Context) {
  const {contentDOM, scrollDOM, documentTop} = view;
  const nearby = (elements: Iterable<Element>) => Array.from(elements, element => ({element, rect: element.getBoundingClientRect()}))
    .sort((a, b) => Math.abs(a.rect.top - point.y) - Math.abs(b.rect.top - point.y)).slice(0, 3);
  const y = point.y - documentTop;
  const domSelection = contentDOM.ownerDocument.getSelection();
  return {
    ...context, dpr: devicePixelRatio, viewportWidth: innerWidth, viewportHeight: innerHeight,
    visualViewportScale: visualViewport?.scale, scrollLeft: scrollDOM.scrollLeft, scrollTop: scrollDOM.scrollTop,
    contentRect: bounds(contentDOM.getBoundingClientRect()), scrollerRect: bounds(scrollDOM.getBoundingClientRect()),
    highlightedPage: Number(contentDOM.querySelector<HTMLElement>('.visual-page-header[aria-current]')?.dataset.page) || null,
    documentTop, documentPadding: view.documentPadding, viewScale: {x: view.scaleX, y: view.scaleY},
    defaultLineHeight: view.defaultLineHeight, defaultCharacterWidth: view.defaultCharacterWidth,
    selection: selection(view),
    domSelection: domSelection && {anchor: positionInEditor(view, domSelection.anchorNode, domSelection.anchorOffset),
      head: positionInEditor(view, domSelection.focusNode, domSelection.focusOffset)},
    cachedBlocks: [...view.viewportLineBlocks]
      .sort((a, b) => Math.abs(a.top - y) - Math.abs(b.top - y)).slice(0, 3).map(block => blockInfo(block, y)),
    cards: nearby(scrollDOM.querySelectorAll('.visual-page-card')).map(({element, rect}) =>
      ({rect: bounds(rect), highlighted: element.classList.contains('current')})),
    widgets: nearby(contentDOM.querySelectorAll('.visual-page-block')).map(({element, rect}) => {
      const header = element.querySelector<HTMLElement>('.visual-page-header');
      return {page: Number(header?.dataset.page) || null, at: positionInEditor(view, element),
        rect: bounds(rect), header: bounds(header?.getBoundingClientRect()),
        footer: bounds(element.querySelector('.visual-page-footer')?.getBoundingClientRect()),
        gap: bounds(element.querySelector('.visual-page-gap')?.getBoundingClientRect())};
    }),
  };
}

function nativeCaret(view: EditorView, {x, y}: Point) {
  const doc = view.contentDOM.ownerDocument;
  const position = doc.caretPositionFromPoint?.(x, y);
  const range = position ? null : doc.caretRangeFromPoint?.(x, y);
  const node = position?.offsetNode ?? range?.startContainer;
  const offset = position?.offset ?? range?.startOffset;
  if (!node || offset === undefined || !view.contentDOM.contains(node)) return null;
  try {
    const pos = positionInEditor(view, node, offset);
    if (!(node instanceof Text)) return {pos, nodeType: node.nodeType, offset};
    const probe = doc.createRange();
    const characterRect = (from: number, to: number) => {
      if (from < 0 || to > node.length) return undefined;
      probe.setStart(node, from);
      probe.setEnd(node, to);
      return bounds(probe.getBoundingClientRect());
    };
    return {pos, nodeType: node.nodeType, offset, textNodeLength: node.length,
      previousCharacter: characterRect(offset - 1, offset), nextCharacter: characterRect(offset, offset + 1)};
  } catch {return null;}
}

export function useVisualDiagnostics(
  views: readonly RefObject<EditorView | null>[], mode: 'source' | 'visual', context: Context,
) {
  type Trace = {number: number; pane: number; point: Point; pointerType: string; trusted: boolean; shift: boolean;
    target: ReturnType<typeof targetInfo>; before: ReturnType<typeof sample>; stages: object[];
    after?: ReturnType<typeof sample>; resolvedAfter?: object};
  const [enabled, setEnabled] = useState(false);
  const latest = useRef({views, mode, context});
  useEffect(() => {latest.current = {views, mode, context};}, [views, mode, context]);
  const log = useRef<Trace[]>([]);
  const pending = useRef<{view: EditorView; trace: Trace} | undefined>(undefined);
  const nextNumber = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listener = new AbortController();
    const options = {capture: true, passive: true, signal: listener.signal} as const;
    window.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      const {views, mode, context} = latest.current;
      if (mode !== 'visual' || !(event.target instanceof Node)) return;
      const target = event.target;
      const index = views.findIndex(ref => ref.current?.scrollDOM.contains(target));
      const view = views[index]?.current;
      if (!view) return;
      clearTimeout(timer);
      const point = {x: event.clientX, y: event.clientY};
      const trace = {number: ++nextNumber.current, pane: index + 1, point,
        pointerType: ['mouse', 'touch', 'pen'].includes(event.pointerType) ? event.pointerType : 'unknown',
        trusted: event.isTrusted, shift: event.shiftKey, target: targetInfo(target), before: sample(view, point, context), stages: []};
      log.current = [...log.current.slice(-7), trace];
      pending.current = {view, trace};
    }, options);
    for (const kind of ['mousedown', 'click'] as const) {
      window.addEventListener(kind, event => {
        const current = pending.current;
        if (current && event.target instanceof Node && current.view.scrollDOM.contains(event.target)) {
          current.trace.stages.push({kind, x: event.clientX, y: event.clientY, target: targetInfo(event.target)});
        }
      }, options);
    }
    window.addEventListener('pointerup', event => {
      if (!event.isPrimary || event.button !== 0 || !pending.current) return;
      const {view, trace} = pending.current;
      if (!(event.target instanceof Node) || !view.scrollDOM.contains(event.target)) return;
      trace.stages.push({kind: 'pointerUp', x: event.clientX, y: event.clientY});
      timer = setTimeout(() => {
        if (pending.current?.trace !== trace) return;
        pending.current = undefined;
        if (!view.dom.isConnected || latest.current.mode !== 'visual') return;
        trace.after = sample(view, trace.point, latest.current.context);
        // Position APIs can flush CodeMirror measurements. Probe only after the
        // app has handled the click and we have saved the actual selection.
        try {
          const {x, y} = trace.point;
          const hit = view.posAndSideAtCoords(trace.point, false);
          trace.resolvedAfter = {domCaret: nativeCaret(view, trace.point),
            hitTarget: targetInfo(document.elementFromPoint(x, y)),
            codeMirror: hit && {pos: hit.pos, assoc: hit.assoc},
            block: blockInfo(view.elementAtHeight(y - view.documentTop))};
        } catch {
          trace.resolvedAfter = {unavailable: true};
        }
      }, 200);
    }, options);
    window.addEventListener('pointercancel', () => {
      pending.current = undefined;
      clearTimeout(timer);
    }, options);
    return () => {
      listener.abort();
      clearTimeout(timer);
      pending.current = undefined;
    };
  }, [enabled]);

  function note(view: EditorView, stage: Stage) {
    const current = pending.current;
    if (current?.view === view && current.trace.stages.length < 24) current.trace.stages.push(stage);
  }

  function update(update: ViewUpdate) {
    const current = pending.current;
    if (current?.view !== update.view || current.trace.stages.length >= 24 ||
        !(update.selectionSet || update.geometryChanged || update.docChanged)) return;
    current.trace.stages.push({kind: 'editorUpdate', selection: selection(update.view),
      selectionSet: update.selectionSet, geometryChanged: update.geometryChanged, docChanged: update.docChanged,
      pointerSelection: update.transactions.some(transaction => transaction.isUserEvent('select.pointer'))});
  }

  function report() {
    const engine = navigator.userAgent.match(/(?:Edg|Chrome|AppleWebKit)\/[\d.]+/g) ?? [];
    const platform = /^Win/i.test(navigator.platform) ? 'Windows' : /^Mac/i.test(navigator.platform) ? 'macOS' : 'other';
    const runtime = '__TAURI_INTERNALS__' in window ? 'Tauri' : /Electron\//.test(navigator.userAgent) ? 'Electron' : 'browser';
    return log.current.length ? JSON.stringify({schema: 1, platform, runtime, engine, clicks: log.current}, null, 2) : '';
  }

  return {enabled, setEnabled, report, note, update};
}

export function VisualDiagnosticsSettings({enabled, setEnabled, report}: Pick<ReturnType<typeof useVisualDiagnostics>, 'enabled' | 'setEnabled' | 'report'>) {
  const output = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState('');
  const [text, setText] = useState(report);
  async function copy() {
    const value = report();
    setText(value);
    try {
      await navigator.clipboard.writeText(value);
      setStatus(t('Diagnostic report copied.'));
    } catch {
      output.current?.focus();
      output.current?.select();
      setStatus(t('Use Cmd/Ctrl+C to copy the selected report.'));
    }
  }
  return <details className="shortcut-settings" onToggle={() => setText(report())}>
    <summary>{t('Visual click diagnostics')}</summary>
    <p>{t('Enable capture, close Settings, and click the problem location in Visual mode. Pause briefly between clicks, then reopen Settings to copy the report. Capture stays local to this session and excludes dialogue and file paths.')}</p>
    <label><span><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> {t('Capture Visual clicks')}</span></label>
    {text && <>
      <textarea ref={output} aria-label={t('Visual click report')} readOnly rows={6} value={text} style={{width: '100%', resize: 'vertical'}} />
      <button className="button small" type="button" onClick={() => void copy()}>{t('Copy diagnostic report')}</button>
    </>}
    {status && <p role="status">{status}</p>}
  </details>;
}
