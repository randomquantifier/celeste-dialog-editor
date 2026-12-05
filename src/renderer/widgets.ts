import type {PageBoundary, Origin, Score, SourcePosition} from '../core/dialogue.ts';
import {commands} from './format.ts';
import type {Command, Effect} from './format.ts';

export type Span = {from: number; to: number};
export type Change = Span & {insert: string};
export type PageHeader = {page: number; at: number; kind: 'start' | PageBoundary['kind']; referenced: boolean};
export type EffectRange = {effect: Effect; value: string | boolean; opening: Command; closing?: Command; body: Span};
export type VisualEdit = Command & {kind: 'command'};
type Projection = {from: number; to: number; editorOffset(offset: number): number};

export function callSite(origin: Origin, sourceId: string, projection: Projection) {
  return [...origin.via.map(step => step.source), origin.source]
    .find(source => source.sourceId === sourceId && source.from >= projection.from && source.from <= projection.to);
}

export function pageHeaders(score: Score, sourceId: string, projection: Projection, source: string): PageHeader[] {
  const tokens = commands(source);
  return score.pages.flatMap((page, index) => {
    if (!index) return [{page: index, at: 0, kind: 'start', referenced: false}] as PageHeader[];
    const boundary = page.boundary;
    if (!boundary) return [];
    const span = callSite(boundary.origin, sourceId, projection);
    if (!span) return [];
    const start = projection.editorOffset(span.from - projection.from);
    const token = tokens.find(item => item.from <= start && start < item.to);
    const referenced = boundary.origin.via.length > 0;
    const after = boundary.kind !== 'automatic' || /^\{\s*n\s*\}$/.test(token?.raw ?? '');
    const at = referenced ? token?.from ?? start
      : after ? projection.editorOffset(Math.min(projection.to, span.to) - projection.from) : token?.from ?? start;
    return [{page: index, at, kind: boundary.kind, referenced}];
  });
}

export function visualPageAtSelection(score: Score, headers: PageHeader[] | undefined, position: SourcePosition,
  selection: {head: number; assoc: number; empty: boolean}) {
  const {page, origin} = position;
  const boundary = score.pages[page]?.boundary;
  if (!selection.empty || !boundary || origin.via.length) return page;
  const header = headers?.find(item => item.page === page);
  if (!header || header.referenced) return page;
  // The playback map assigns a break to the new page. The Visual editor
  // starts that page at its header, on the forward side of the caret.
  if ((selection.head < header.at && origin === boundary.origin) ||
      (selection.head === header.at && selection.assoc < 0)) return page - 1;
  return page;
}

export function widgetDropTarget(source: string, offset: number): number {
  const token = commands(source).find(item => offset > item.from && offset < item.to);
  if (token?.comment) return Math.max(0, token.from - 1);
  if (!token) return offset;
  return offset - token.from < token.to - offset ? token.from : token.to;
}

export function moveWidget(source: string, command: Span, target: number) {
  const to = widgetDropTarget(source, target);
  if (to >= command.from && to <= command.to) return;
  const raw = source.slice(command.from, command.to);
  const remove: Change = {...command, insert: ''};
  const insert: Change = {from: to, to, insert: raw};
  const left = to < command.from;
  return {changes: left ? [insert, remove] : [remove, insert], from: left ? to : to - raw.length,
    to: (left ? to : to - raw.length) + raw.length};
}

export function effectRanges(source: string): EffectRange[] {
  const ranges: EffectRange[] = [];
  const open = new Map<Effect, Command[]>();
  function close(effect: Effect, opening: Command, end: number, closing?: Command) {
    ranges.push({effect, opening, closing, value: opening.format!.value, body: {from: opening.to, to: end}});
  }
  for (const token of commands(source)) {
    if (!token.format) continue;
    const {effect, value} = token.format;
    const stack = open.get(effect) ?? [];
    if (effect === 'color') {
      if (value) stack.push(token);
      else {
        const opening = stack.pop();
        if (opening) close(effect, opening, token.from, token);
      }
    } else {
      const opening = stack.pop();
      if (opening) close(effect, opening, token.from, value ? undefined : token);
      if (value) stack.push(token);
    }
    open.set(effect, stack);
  }
  for (const [effect, stack] of open) for (const opening of stack) close(effect, opening, source.length);
  return ranges.sort((a, b) => a.opening.from - b.opening.from);
}

export function editEffect(range: EffectRange, value?: string): Change[] {
  if (!value) return [{from: range.opening.from, to: range.opening.to, insert: ''},
    ...(range.closing ? [{from: range.closing.from, to: range.closing.to, insert: ''}] : [])];
  const tag = range.effect === 'color' && /^#[a-f\d]{6}$/i.test(value) ? '{# ' + value.slice(1) + '}'
    : range.effect === 'speed' && Number.isFinite(Number(value)) && Number(value) > 0 ? '{>> ' + Number(value) + '}' : undefined;
  return tag ? [{from: range.opening.from, to: range.opening.to, insert: tag}] : [];
}

export const anchorPositions = ['top', 'middle', 'bottom'] as const;
export const anchorHint = 'Changes the textbox’s vertical position in the game.';

export type Properties = {
  kind: 'portrait' | 'wait' | 'reference' | 'trigger' | 'anchor' | 'space' | 'savedata' | 'boundary';
  value: string; expression?: string; side?: string; options?: string[]; label?: string; silent?: boolean;
};

export function widgetProperties(raw: string): Properties {
  const tagged = raw.startsWith('[');
  const text = raw.slice(1, -1).trim();
  const [name, ...args] = text.split(/\s+/);
  if ((tagged || name === 'portrait') ) {
    const values = tagged ? [name, ...args] : args;
    const options = values.filter(part => ['flip', 'upsidedown', 'pop'].includes(part));
    const [value = '', expression = 'normal'] = values.filter(part => !options.includes(part) && part !== 'left' && part !== 'right');
    return {kind: 'portrait', value, expression, side: values.includes('right') ? 'right' : 'left', options};
  }
  if (name.startsWith('+')) return {kind: 'reference', value: (name.slice(1) + ' ' + args.join(' ')).trim()};
  if (name && Number.isFinite(Number(name))) return {kind: 'wait', value: name};
  if (name === 'trigger' || name === 'silent_trigger') return {
    kind: 'trigger', value: args[0] ?? '0', label: text.replace(/^\S+\s*\S*\s*/, ''), silent: name === 'silent_trigger',
  };
  if (name === 'anchor') return {kind: 'anchor', value: args[0]?.toLowerCase() ?? 'bottom'};
  if (name === 'savedata') return {kind: 'savedata', value: args[0] ?? 'Name'};
  if (name === 's') return {kind: 'space', value: args[0] ?? '1'};
  return {kind: 'boundary', value: name};
}

export function commandSource(properties: Properties, original = ''): string | undefined {
  const {kind, value} = properties;
  if (!value.trim() || /[{}\[\]\n\r]/.test(value)) return;
  if (kind === 'portrait') {
    if (value.toLowerCase() === 'none') return '{portrait none}';
    if (!/^[\w-]+$/.test(value) || !/^[\w-]+$/.test(properties.expression ?? 'normal')) return;
    const contents = [value, properties.side === 'right' ? 'right' : 'left', properties.expression ?? 'normal',
      ...((properties.options ?? []).filter(part => ['flip', 'upsidedown', 'pop'].includes(part)))].join(' ');
    return original.startsWith('{portrait') ? '{portrait ' + contents + '}' : '[' + contents + ']';
  }
  if (kind === 'reference' && /^[\p{L}\p{M}\p{Nd}\p{Pc}]+$/u.test(value)) return '{+' + value + '}';
  if (kind === 'wait' && Number.isFinite(Number(value)) && Number(value) >= 0) return '{' + Number(value) + '}';
  if (kind === 'trigger' && /^\d+$/.test(value) && !/[{}\r\n]/.test(properties.label ?? '')) {
    return '{' + (properties.silent ? 'silent_trigger ' : 'trigger ') + value + (properties.label ? ' ' + properties.label : '') + '}';
  }
  if (kind === 'space' && /^-?\d+$/.test(value)) return '{s ' + value + '}';
  if (kind === 'savedata' && /^\w+$/.test(value)) return '{savedata ' + value + '}';
  if (kind === 'anchor' && anchorPositions.some(position => position === value)) return '{anchor ' + value + '}';
  if (kind === 'boundary' && ['n', 'break', 'left', 'right'].includes(value)) return '{' + value + '}';
}
