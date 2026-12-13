import {createCommandIcon, iconForCommand} from './command-icons.tsx';
import {commandLabel, interfaceLanguage, t} from './language.ts';
import {isolateHistory} from '@codemirror/commands';
import {EditorSelection, StateEffect, StateField, Transaction, Text} from '@codemirror/state';
import {Decoration, EditorView, layer, RectangleMarker, WidgetType} from '@codemirror/view';
import type {DecorationSet} from '@codemirror/view';
import {analyzeDocument} from './format.ts';
import {attributeMarkers, editorOrigin} from './attributes.ts';
import type {AttributeAction, AttributeColor} from './attributes.ts';
import {textRuns} from './runs.ts';
import type {TextRun} from './runs.ts';
import {anchorHint, moveWidget, widgetDropTarget, widgetProperties} from './widgets.ts';
import type {Command} from './format.ts';
import type {Change, PageHeader, Span, VisualEdit} from './widgets.ts';

type RunHover = {from: number; at: number; y: number};
const hoverRun = StateEffect.define<RunHover | undefined>();
const hoveredText = Decoration.mark({class: 'visual-run-hover'});

export const refreshVisualLabels = StateEffect.define<null>();

export const pageLayout = StateEffect.define<{headers: PageHeader[]; active: number}>();
type Layout = {headers: PageHeader[]; active: number};
type Actions = {previewPage(page: number): void;
  openColor(color: AttributeColor): void;
  edit(command: VisualEdit, target: HTMLElement, view: EditorView): void;
  attribute: AttributeAction;
};

const lineBreak = (token: Command) => /^\{\s*n\s*\}$/.test(token.raw);
const pageBreak = (token: Command) => /^\{\s*break\s*\}$/.test(token.raw);

export function visualTransaction(view: EditorView, changes: Change[], selection: Span, event: string) {
  if (view.composing || view.compositionStarted) return;
  view.dispatch({changes, selection: {anchor: selection.from, head: selection.to}, scrollIntoView: true,
    annotations: [Transaction.userEvent.of(event), isolateHistory.of('full')]});
  view.focus();
}

function select(view: EditorView, span: Span) {
  view.dispatch({selection: {anchor: span.from, head: span.to}, scrollIntoView: false});
  view.focus();
}

class CommandWidget extends WidgetType {
  private readonly locale = interfaceLanguage();
  constructor(readonly token: Command, readonly actions: Actions, readonly leading: boolean) {super();}
  eq(other: CommandWidget) {
    return this.locale === other.locale && this.token.raw === other.token.raw &&
      this.token.from === other.token.from && this.leading === other.leading;
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const label = doc.createElement('span');
    label.className = 'command-widget' + (lineBreak(this.token) || pageBreak(this.token) ? ' boundary-widget' : '');
    if (this.leading) label.classList.add('command-line-start');
    label.title = widgetProperties(this.token.raw).kind === 'anchor' ? this.token.raw + ' · ' + t(anchorHint) : this.token.raw;
    const grip = doc.createElement('button');
    grip.type = 'button';
    grip.className = 'command-grip';
    const icon = iconForCommand(this.token.raw);
    if (icon) grip.append(createCommandIcon(doc, icon));
    if (!lineBreak(this.token) && !pageBreak(this.token)) {
      grip.append((icon ? '' : '⠿ ') + commandLabel(this.token.widget));
    }
    grip.setAttribute('aria-label', t('Select or move {command}', {command: commandLabel(this.token.widget)}));
    const menu = doc.createElement('button');
    menu.type = 'button';
    menu.className = 'command-menu';
    const indicator = menu.appendChild(doc.createElement('span'));
    indicator.setAttribute('aria-hidden', 'true');
    indicator.textContent = '⌄';
    menu.setAttribute('aria-label', t('Edit {command}', {command: commandLabel(this.token.widget)}));
    // Don't move the IME insertion point onto a command or let the button
    // take focus before the composition has been committed or cancelled.
    const keepComposition = (event: Event) => {
      if (!view.compositionStarted && !view.composing) return;
      event.preventDefault();
      event.stopPropagation();
    };
    label.addEventListener('pointerdown', keepComposition, true);
    label.addEventListener('click', keepComposition, true);
    label.addEventListener('dblclick', keepComposition, true);
    const open = () => {
      select(view, this.token);
      this.actions.edit({...this.token, kind: 'command'}, menu, view);
    };
    grip.addEventListener('click', () => select(view, this.token));
    grip.addEventListener('dblclick', open);
    menu.addEventListener('click', open);
    let drag: {x: number; y: number; marker?: HTMLElement; target?: number} | undefined;
    grip.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      select(view, this.token);
      drag = {x: event.clientX, y: event.clientY};
      grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove', event => {
      if (!drag || (!drag.marker && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5)) return;
      if (!drag.marker) {
        drag.marker = doc.body.appendChild(doc.createElement('div'));
        drag.marker.className = 'command-drop-indicator';
        label.classList.add('dragging');
      }
      const scroller = view.scrollDOM.getBoundingClientRect();
      if (event.clientY < scroller.top + 18) view.scrollDOM.scrollTop -= 14;
      if (event.clientY > scroller.bottom - 18) view.scrollDOM.scrollTop += 14;
      const point = {x: event.clientX, y: Math.max(scroller.top + 1, Math.min(event.clientY, scroller.bottom - 1))};
      const inside = event.clientX >= scroller.left && event.clientX <= scroller.right &&
        event.clientY >= scroller.top - 20 && event.clientY <= scroller.bottom + 20;
      let pos: number | null = null;
      if (inside) {
        const caret = doc.caretRangeFromPoint(point.x, point.y);
        const node = caret?.startContainer;
        if (node?.nodeType === Node.TEXT_NODE && node.parentElement?.closest('.cm-line') &&
          !node.parentElement.closest('.command-widget, .visual-page-block')) {
          pos = view.posAtDOM(node, caret!.startOffset);
        } else pos = view.posAtCoords(point, false);
      }
      drag.target = pos === null ? undefined : widgetDropTarget(view.state.doc.toString(), pos);
      drag.marker.dataset.offset = String(drag.target ?? '');
      const rect = drag.target === undefined ? null : view.coordsAtPos(drag.target);
      drag.marker.hidden = !rect;
      if (rect) {
        drag.marker.style.left = rect.left + 'px';
        drag.marker.style.top = rect.top + 'px';
        drag.marker.style.height = Math.max(15, rect.bottom - rect.top) + 'px';
      }
    });
    function clear() {
      const state = drag;
      drag = undefined;
      state?.marker?.remove();
      label.classList.remove('dragging');
      return state;
    }
    grip.addEventListener('pointercancel', clear);
    grip.addEventListener('lostpointercapture', clear);
    grip.addEventListener('pointerup', () => {
      const state = clear();
      if (state?.target === undefined) return;
      const source = view.state.doc.toString();
      if (source.slice(this.token.from, this.token.to) !== this.token.raw) return;
      const plan = moveWidget(source, this.token, state.target);
      if (plan) visualTransaction(view, plan.changes, plan, 'move.command');
      grip.addEventListener('click', event => event.stopImmediatePropagation(), {once: true, capture: true});
    });
    label.append(grip, menu);
    return label;
  }
}

class LineSplit extends WidgetType {
  eq() {return true;}
  get estimatedHeight() {return 0;}
  toDOM(view: EditorView) {
    const split = view.dom.ownerDocument.createElement('div');
    split.className = 'visual-line-split';
    split.setAttribute('aria-hidden', 'true');
    return split;
  }
}

class PageWidget extends WidgetType {
  private readonly locale = interfaceLanguage();
  constructor(readonly header: PageHeader, readonly active: boolean, readonly actions: Actions) {super();}
  get estimatedHeight() {return this.header.page === 0 ? 24 : 47;}
  eq(other: PageWidget) {
    return this.active === other.active && this.sameHeader(other);
  }
  sameHeader(other: PageWidget) {
    return this.locale === other.locale && this.header.page === other.header.page && this.header.kind === other.header.kind &&
      this.header.at === other.header.at && this.header.referenced === other.header.referenced;
  }
  updateDOM(block: HTMLElement, _view: EditorView, previous: WidgetType) {
    if (!(previous instanceof PageWidget) || !this.sameHeader(previous)) return false;
    const button = block.querySelector('.visual-page-header')!;
    if (this.active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
    return true;
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    // CodeMirror measures the block's border box. Keep all vertical spacing inside it.
    const block = doc.createElement('div');
    block.className = 'visual-page-block' + (!this.header.page ? ' first' : '');
    if (this.header.page > 0) {
      // This strip is painted as the preceding card's footer, but the
      // block widget itself sits at the start of this page in CodeMirror.
      const footer = block.appendChild(doc.createElement('div'));
      footer.className = 'visual-page-footer';
      footer.setAttribute('aria-hidden', 'true');
      footer.addEventListener('mousedown', event => {
        if (event.button !== 0 || view.composing || view.compositionStarted) return;
        event.preventDefault();
        const at = this.header.at;
        const selection = event.shiftKey
          ? EditorSelection.range(view.state.selection.main.anchor, at, undefined, undefined, -1)
          : EditorSelection.cursor(at, -1);
        view.focus();
        view.dispatch({selection: EditorSelection.create([selection]), userEvent: 'select.pointer'});
        this.actions.previewPage(this.header.page - 1);
      });
      const gap = block.appendChild(doc.createElement('div'));
      gap.className = 'visual-page-gap';
      const insert = gap.appendChild(doc.createElement('button'));
      insert.type = 'button';
      insert.className = 'visual-page-insert';
      insert.textContent = '+';
      insert.title = t('Insert a page here');
      insert.setAttribute('aria-label', t('Insert a page before page {page}', {page: this.header.page + 1}));
      insert.addEventListener('click', () => {
        const at = widgetDropTarget(view.state.doc.toString(), this.header.at);
        visualTransaction(view, [{from: at, to: at, insert: '{break}'}], {from: at + 7, to: at + 7}, 'input.command');
      });
    }
    const header = block.appendChild(doc.createElement('button'));
    const number = this.header.page + 1;
    header.type = 'button';
    header.className = 'visual-page-header';
    header.dataset.page = String(number);
    if (this.active) header.setAttribute('aria-current', 'true');
    const detail = this.header.referenced ? 'Page inside a dialogue reference'
      : {start: '', explicit: 'Authored page break', 'source-line': 'Source line break', automatic: 'Automatic pagination'}[this.header.kind];
    header.title = t('Preview page {page}', {page: number}) + (detail ? ' · ' + t(detail) : '');
    header.setAttribute('aria-label', t('Preview page {page}', {page: number}));
    const title = header.appendChild(doc.createElement('span'));
    title.textContent = t('Page {page}', {page: number});
    const preview = header.appendChild(doc.createElement('span'));
    preview.className = 'visual-page-play';
    preview.textContent = '▶';
    preview.setAttribute('aria-hidden', 'true');
    header.addEventListener('click', () => this.actions.previewPage(this.header.page));
    return block;
  }
}

function pageCards(view: EditorView, layout: Layout) {
  const origin = editorOrigin(view);
  const content = view.contentDOM.getBoundingClientRect();
  const style = getComputedStyle(view.contentDOM);
  const gap = parseFloat(style.getPropertyValue('--page-gap'));
  const padding = parseFloat(style.getPropertyValue('--page-padding'));
  const top = view.documentTop - origin.top;
  const mounted = new Map(Array.from(view.contentDOM.querySelectorAll<HTMLElement>('.visual-page-header'),
    header => [Number(header.dataset.page) - 1, header] as const));
  const starts = layout.headers.map(header => {
    const element = mounted.get(header.page);
    if (element) return element.getBoundingClientRect().top - origin.top;
    const line = view.lineBlockAt(header.at);
    const blocks = typeof line.type === 'number' ? [line] : line.type;
    const marker = blocks.find(block => block.widget instanceof PageWidget && block.widget.header.page === header.page);
    return top + (marker?.top ?? line.top) + (header.page === 0 ? 0 : gap + padding);
  });
  return layout.headers.flatMap((header, index) => {
    const start = starts[index];
    const nextHeader = layout.headers[index + 1];
    const nextGap = nextHeader && mounted.get(nextHeader.page)?.parentElement?.querySelector('.visual-page-gap');
    const end = nextGap ? nextGap.getBoundingClientRect().top - origin.top
      : nextHeader ? starts[index + 1] - gap
      : top + view.contentHeight - view.documentPadding.top - view.documentPadding.bottom + padding;
    if (end <= start) return [];
    return [new RectangleMarker('visual-page-card' + (header.page === layout.active ? ' current' : ''),
      content.left - origin.left + 14, start, Math.max(0, content.width - 28), end - start)];
  });
}

export function visualMode(actions: Actions) {
  function decorations(document: Text, layout: Layout) {
    const source = document.toString();
    const analysis = analyzeDocument(document);
    const pageStarts = new Set(layout.headers.map(header => header.at));
    const splits = analysis.tokens.filter(token => lineBreak(token) && !pageStarts.has(token.to) && source[token.to] !== '\n');
    const blockStarts = [...pageStarts, ...splits.map(token => token.to)].sort((a, b) => a - b);
    let block = 0;
    let lastVisible = 0;
    let previousEnd = 0;
    const replacements = analysis.tokens.flatMap(token => {
      const text = source.slice(previousEnd, token.from).trimEnd();
      if (text) lastVisible = previousEnd + text.length;
      previousEnd = token.to;
      if (token.format) return [Decoration.replace({}).range(token.from, token.to)];
      if (token.widget) {
        while (block + 1 < blockStarts.length && blockStarts[block + 1] <= token.from) block++;
        const leading = lastVisible <= Math.max(document.lineAt(token.from).from, blockStarts[block] ?? 0);
        lastVisible = token.to;
        return [Decoration.replace({widget: new CommandWidget(token, actions, leading)}).range(token.from, token.to)];
      }
      lastVisible = token.to;
      return [];
    });
    const runs = textRuns(source, analysis);
    const classes = runs.flatMap(({from, to, attributes}) => {
      const className = Object.keys(attributes).map(effect => 'visual-' + effect).join(' ');
      let style = attributes.color ? 'color:' + attributes.color + ';' : '';
      // Keep invisible, reversed, and very large text editable in the Visual surface.
      if (typeof attributes.size === 'string') style += 'font-size:' + Math.min(2, Math.max(0.75, Math.abs(Number(attributes.size)))) + 'em';
      return className ? [Decoration.mark({class: className,
        attributes: {'data-text-run': String(from), ...(style && {style})}}).range(from, to)] : [];
    });
    const headers = layout.headers.map(header => Decoration.widget({widget: new PageWidget(header, header.page === layout.active, actions),
      block: true, side: -1}).range(header.at));
    const lines = splits.map(token => Decoration.widget({widget: new LineSplit(), block: true, side: -1}).range(token.to));
    return {render: Decoration.set([...headers, ...lines, ...replacements, ...classes], true), atomic: Decoration.set(replacements, true), runs};
  }
  const field = StateField.define<{render: DecorationSet; atomic: DecorationSet; runs: TextRun[]; layout: Layout; hover?: RunHover}>({
    create: state => {
      const layout: Layout = {headers: [{page: 0, at: 0, kind: 'start', referenced: false}], active: -1};
      return {...decorations(state.doc, layout), layout};
    },
    update: (value, transaction) => {
      const hover = transaction.effects.find(effect => effect.is(hoverRun));
      const next = transaction.effects.find(effect => effect.is(pageLayout));
      const languageChanged = transaction.effects.some(effect => effect.is(refreshVisualLabels));
      if (!next && !transaction.docChanged && !languageChanged) return hover ? {...value, hover: hover.value} : value;
      if (next && !transaction.docChanged && !languageChanged && next.value.active === value.layout.active &&
          next.value.headers.length === value.layout.headers.length && next.value.headers.every((header, index) => {
            const old = value.layout.headers[index];
            return header.at === old.at && header.page === old.page && header.kind === old.kind && header.referenced === old.referenced;
          })) return value;
      const layout = next?.value ?? {headers: value.layout.headers.map(header => ({
        ...header, at: transaction.changes.mapPos(header.at, -1),
      })), active: value.layout.active};
      return {...decorations(transaction.newDoc, layout), layout,
        hover: transaction.docChanged ? undefined : value.hover};
    },
    provide: field => [EditorView.decorations.from(field, value => value.render),
      EditorView.decorations.from(field, ({hover, runs}) => {
        const run = hover && runs.find(run => run.from === hover.from);
        return run ? Decoration.set([hoveredText.range(run.from, run.to)]) : Decoration.none;
      }),
      EditorView.atomicRanges.of(view => view.state.field(field).atomic)],
  });
  const hoverListeners = new WeakMap<EditorView, AbortController>();
  return [field, layer({
    above: false,
    class: 'visual-card-layer',
    update: update => update.startState.field(field).layout !== update.state.field(field).layout,
    markers: view => pageCards(view, view.state.field(field).layout),
  }), layer({
    above: true,
    class: 'visual-attribute-layer',
    mount(element, view) {
      element.removeAttribute('aria-hidden');
      const listeners = new AbortController();
      hoverListeners.set(view, listeners);
      const options = {signal: listeners.signal};
      const clear = () => {
        if (view.state.field(field).hover) view.dispatch({effects: hoverRun.of(undefined)});
      };
      view.scrollDOM.addEventListener('pointerleave', clear, options);
      view.scrollDOM.addEventListener('pointermove', event => {
        if (event.pointerType !== 'mouse' || event.buttons || view.compositionStarted || view.composing) return;
        const mark = (event.target as Element).closest<HTMLElement>('[data-text-run]');
        if (!mark) {clear(); return;}
        const from = Number(mark.dataset.textRun);
        const hover = view.state.field(field).hover;
        if (hover?.from === from && Math.abs(event.clientY - hover.y) < 18) return;
        const at = view.posAtCoords({x: event.clientX, y: event.clientY}, false);
        view.dispatch({effects: hoverRun.of({from, at, y: event.clientY})});
      }, options);
    },
    destroy(_element, view) {hoverListeners.get(view)?.abort();},
    update: update => update.selectionSet || update.viewportChanged || update.startState.field(field) !== update.state.field(field),
    markers: view => {
      const {runs, hover} = view.state.field(field);
      return attributeMarkers(view, runs, actions.attribute, actions.openColor, hover);
    },
  })];
}
