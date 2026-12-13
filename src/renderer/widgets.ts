import type {PageBoundary, Origin, Score, SourcePosition} from '../core/dialogue.ts';
import {decimalFloat, dialogueId, portraitArgument, portraitOptions, referenceTarget} from '../core/dialogue-syntax.ts';
import {commands} from './format.ts';
import type {Command} from './format.ts';

export type Span = {from: number; to: number};
export type Change = Span & {insert: string};
export type PageHeader = {page: number; at: number; kind: 'start' | PageBoundary['kind']; referenced: boolean};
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
  if (tagged || name === 'portrait') {
    const values = tagged ? [name, ...args] : args;
    const options = values.filter(part => portraitOptions.includes(part));
    const [value = '', expression = 'normal'] = values.filter(portraitArgument);
    return {kind: 'portrait', value, expression, side: values.includes('right') ? 'right' : 'left', options};
  }
  const target = referenceTarget(raw);
  if (target !== undefined) return {kind: 'reference', value: target};
  if (decimalFloat.test(name)) return {kind: 'wait', value: name};
  if (name === 'trigger' || name === 'silent_trigger') return {
    kind: 'trigger', value: args[0] ?? '0', label: text.replace(/^\S+\s*\S*\s*/, ''), silent: name === 'silent_trigger',
  };
  if (name === 'anchor') return {kind: 'anchor', value: args[0]?.toLowerCase() ?? 'bottom'};
  if (name === 'savedata') return {kind: 'savedata', value: args[0] ?? 'Name'};
  if (name === 's') return {kind: 'space', value: args[0] ?? '1'};
  return {kind: 'boundary', value: name};
}

// Existing commands may have omitted defaults, interleaved flags or extra mod arguments.
// Keep their separators and change only the fields controlled by the popover.
function editPortrait(raw: string, before: Properties, next: Properties) {
  const add: string[] = [];
  const options = next.options ?? [];
  let argument = 0;
  let hasSide = false;
  const body = raw.slice(1, -1).replace(/(\s*)(\S+)/g, (token, space, part, offset) => {
    if (!offset && raw.startsWith('{')) return token;
    if (part === 'left' || part === 'right') {
      hasSide = true;
      return next.side === before.side ? token : space + next.side;
    }
    if (portraitOptions.includes(part)) return options.includes(part) ? token : '';
    argument++;
    if (argument === 1 && next.value.toLowerCase() !== before.value.toLowerCase()) return space + next.value;
    if (argument === 2 && next.expression !== before.expression) return space + next.expression;
    return token;
  });
  if (!hasSide && next.side !== before.side) add.push(next.side!);
  if (argument < 2 && next.expression !== before.expression) add.push(next.expression!);
  for (const option of options) {
    if (portraitOptions.includes(option) && !before.options?.includes(option)) add.push(option);
  }
  const end = body.trimEnd().length;
  return raw[0] + body.slice(0, end) + (add.length ? ' ' + add.join(' ') : '') + body.slice(end) + raw.at(-1);
}

export function commandSource(properties: Properties, original = ''): string | undefined {
  if (!original) return newCommand(properties);
  const before = widgetProperties(original);
  const {kind, value} = properties;
  if (kind !== before.kind) return;
  if (kind === 'boundary') return original;
  if (kind === 'portrait') {
    if (value !== before.value && !/^[\w-]+$/.test(value)) return;
    if (properties.expression !== before.expression && !/^[\w-]+$/.test(properties.expression ?? '')) return;
    return editPortrait(original, before, properties);
  }
  if (kind === 'reference') {
    if (value.toLowerCase() === before.value.toLowerCase()) return original;
    if (!dialogueId.test(value)) return;
    const start = before.value ? original.indexOf(before.value, 2) : original.length - 1;
    return original.slice(0, start) + value + original.slice(start + before.value.length);
  }
  const changed = value !== before.value && !(['wait', 'space', 'trigger'].includes(kind) &&
    value.trim() && Number(value) === Number(before.value));
  const labelChanged = kind === 'trigger' && properties.label !== before.label;
  const silentChanged = kind === 'trigger' && properties.silent !== before.silent;
  if (!changed && !labelChanged && !silentChanged) return original;
  if (!newCommand(properties)) return;
  if (kind === 'wait') return original.replace(/[^\s{}]+/, value);
  let body = original.slice(1, -1);
  if (silentChanged) body = body.replace(/\S+/, properties.silent ? 'silent_trigger' : 'trigger');
  const parts = [...body.matchAll(/\S+/g)];
  const argument = parts[1];
  if (labelChanged) {
    const start = parts[2]?.index ?? body.trimEnd().length;
    const label = properties.label ?? '';
    body = body.slice(0, start) + (!parts[2] && label ? ' ' : '') + label + body.slice(body.trimEnd().length);
  }
  if (changed || (!argument && labelChanged)) {
    const start = argument?.index ?? parts[0].index + parts[0][0].length;
    body = body.slice(0, start) + (argument ? '' : ' ') + value + body.slice(start + (argument?.[0].length ?? 0));
  }
  return '{' + body + '}';
}

function newCommand(properties: Properties): string | undefined {
  const {kind, value} = properties;
  if (!value.trim() || /[{}\[\]\n\r]/.test(value)) return;
  if (kind === 'portrait') {
    if (value.toLowerCase() === 'none') return '{portrait none}';
    if (!/^[\w-]+$/.test(value) || !/^[\w-]+$/.test(properties.expression ?? 'normal')) return;
    const contents = [value, properties.side === 'right' ? 'right' : 'left', properties.expression ?? 'normal',
      ...((properties.options ?? []).filter(part => portraitOptions.includes(part)))].join(' ');
    return '[' + contents + ']';
  }
  if (kind === 'reference' && dialogueId.test(value)) return '{+' + value + '}';
  if (kind === 'wait' && Number.isFinite(Number(value)) && Number(value) >= 0) return '{' + Number(value) + '}';
  if (kind === 'trigger' && /^\d+$/.test(value) && !/[{}\r\n]/.test(properties.label ?? '')) {
    return '{' + (properties.silent ? 'silent_trigger ' : 'trigger ') + value + (properties.label ? ' ' + properties.label : '') + '}';
  }
  if (kind === 'space' && /^-?\d+$/.test(value)) return '{s ' + value + '}';
  if (kind === 'savedata' && /^\w+$/.test(value)) return '{savedata ' + value + '}';
  if (kind === 'anchor' && anchorPositions.some(position => position === value)) return '{anchor ' + value + '}';
  if (kind === 'boundary' && ['n', 'break', 'left', 'right'].includes(value)) return '{' + value + '}';
}
