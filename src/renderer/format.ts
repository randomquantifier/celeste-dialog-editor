import {decimalFloat, obfuscation, referenceTarget, textScale} from '../core/dialogue-syntax.ts';
import type {Text} from '@codemirror/state';
export const effects = ['wave', 'shake', 'impact', 'size', 'color', 'speed', 'obfuscate', 'caseshift'] as const;
export type Effect = typeof effects[number];
export type Shortcuts = Partial<Record<Effect, string>>;
export const effectLabels: Record<Effect, string> = {wave: 'Wave', shake: 'Shake', impact: 'Impact', size: 'Large', color: 'Color', speed: 'Text speed', obfuscate: 'Obfuscate', caseshift: 'Case shift'};
const oldDefaults: Shortcuts = {wave: 'Mod-Alt-w', shake: 'Mod-Alt-j', impact: 'Mod-Alt-i', color: 'Mod-Alt-c'};
export function migrateShortcuts(input: Shortcuts = {}) {
  const next = {...input};
  for (const effect of effects) {
    if (oldDefaults[effect] && next[effect] === oldDefaults[effect]) delete next[effect];
  }
  return validatedShortcuts(next, true);
}

export const defaultShortcuts: Record<Effect, string> = {
  wave: 'Mod-i', shake: 'Mod-Alt-g', impact: 'Mod-b', size: 'Mod-Alt-b', color: 'Mod-Alt-l', speed: 'Mod-Alt-t', obfuscate: '', caseshift: '',
};

export function validatedShortcuts(values: Shortcuts = {}, loading = false): Shortcuts {
  const cleaned: Shortcuts = {};
  const used = [new Set<string>(), new Set<string>()];
  for (const effect of effects) {
    const raw = values[effect] ?? defaultShortcuts[effect];
    const shortcut = raw.trim();
    if (!shortcut) {cleaned[effect] = ''; continue;}
    const parts = shortcut.split('-');
    const key = parts.pop()!;
    if (!/^[a-z0-9]$/i.test(key) || !parts.some(part => ['Mod', 'Ctrl', 'Alt', 'Cmd'].includes(part)) ||
        parts.some(part => !['Mod', 'Ctrl', 'Alt', 'Cmd', 'Shift'].includes(part)) || new Set(parts).size !== parts.length) {
      throw new Error(effectLabels[effect] + ' shortcut must use modifiers and a letter or digit, such as Mod-Alt-w.');
    }
    const keyName = key.toLowerCase();
    if (['o', '0', 't'].includes(keyName) && parts.length === 1 && ['Mod', 'Cmd', 'Ctrl'].includes(parts[0])) {
      if (!loading) throw new Error(keyName === 't' ? 'The New ID shortcut is reserved.' : 'Open and UI scale shortcuts are reserved.');
      cleaned[effect] = '';
      continue;
    }
    const command = parts.some(part => ['Mod', 'Ctrl', 'Cmd'].includes(part));
    const devTools = ['i', 'j', 'c'].includes(keyName) &&
      ((parts.includes('Alt') && parts.some(part => part === 'Cmd' || part === 'Mod')) ||
        (parts.includes('Shift') && parts.some(part => part === 'Ctrl' || part === 'Mod')));
    if (devTools) throw new Error('That shortcut conflicts with a Developer Tools accelerator.');
    if (command && !parts.includes('Alt') && ['s', 'a', 'c', 'x', 'v', 'z', 'y', 'q', 'w'].includes(keyName)) {
      throw new Error('Save, standard editing, and window shortcuts are reserved.');
    }
    for (const [index, platform] of ['Cmd', 'Ctrl'].entries()) {
      const modifiers = [...new Set(parts.map(part => part === 'Mod' ? platform : part))].sort().join('-');
      const normalized = modifiers + '-' + keyName;
      const editing = ['Alt-a', 'Alt-l', 'Alt-u', 'Alt-Shift-m', 'Cmd-Shift-k', 'Ctrl-Shift-k', 'Ctrl-m',
        'Cmd-u', 'Ctrl-u', 'Cmd-Shift-u', 'Alt-Ctrl-h', 'Cmd-h', 'Cmd-m', 'Alt-Cmd-m', 'Alt-Cmd-w'].includes(normalized) ||
        (index === 0 && modifiers === 'Ctrl' && /^[bdfhklnopt]$/.test(keyName));
      if (editing) throw new Error('That shortcut is reserved for CodeMirror editing or navigation.');
      if (used[index].has(normalized)) throw new Error('Formatting shortcuts must be distinct on both macOS and Windows/Linux.');
      used[index].add(normalized);
    }
    cleaned[effect] = [...parts, key.toLowerCase()].join('-');
  }
  return cleaned;
}

type Value = boolean | string;
export type Style = {wave: boolean; shake: boolean; impact: boolean; size: boolean | string; color: string[]; speed: string; obfuscate: string; caseshift: boolean};
type FormatTag = {effect: Effect; value: Value};
export type Command = {from: number; to: number; raw: string; format?: FormatTag; widget?: string; comment?: boolean};
export const switches = {wave: '~', shake: '*', impact: '!', size: 'big', caseshift: 'femto_caseshift'} as const;
const aliases: Record<string, string> = {red: 'ff0000', green: '008000', blue: '0000ff'};
const baseline: Style = {wave: false, shake: false, impact: false, size: false, color: [], speed: '', obfuscate: '', caseshift: false};

export function commands(source: string): Command[] {
  return [...source.matchAll(/(?<=\n)[^\S\r\n]*#.*$|\[([^\[\\\]\n]*(?:\\.[^\]\\\n]*)*)\]|\{([^{}\n]*)\}/gm)].map(match => {
    const raw = match[0];
    const token: Command = {from: match.index, to: match.index + raw.length, raw};
    if (raw.trimStart().startsWith('#')) return {...token, comment: true};
    if (raw.startsWith('[')) return {...token, widget: match[1].trim() || 'Portrait'};
    const [name, ...args] = match[2].trim().split(/\s+/);
    for (const [effect, symbol] of Object.entries(switches)) {
      if (name === symbol || name === '/' + symbol) return {...token, format: {effect: effect as Effect, value: name === symbol}};
    }
    if (name === 'femto_obfuscated' || name === '/femto_obfuscated') {
      const {percent, full} = obfuscation(args);
      return {...token, format: {effect: 'obfuscate', value: name[0] === '/' ? '' : percent + (full ? ' full' : '')}};
    }
    if (name === '^' || name === '/^') {
      const scale = name === '^' ? textScale(args[0]).value : 1;
      return {...token, format: {effect: 'size', value: scale === 1 ? false : scale === 0 ? '0' : String(Number(args[0]))}};
    }
    if (name.startsWith('#')) {
      const value = name.slice(1) || args[0] || '';
      const hex = Object.hasOwn(aliases, value) ? aliases[value] : value;
      if (!hex || /^[\da-f]{6}$/i.test(hex)) return {...token, format: {effect: 'color', value: hex ? '#' + hex.toLowerCase() : ''}};
    }
    if (name === '/>>' || name === '>>') {
      return {...token, format: {effect: 'speed', value: name === '>>' && Number(args[0]) > 0 ? String(Number(args[0])) : ''}};
    }
    const target = referenceTarget(raw);
    if (target !== undefined) return {...token, widget: '↗ ' + target};
    if (decimalFloat.test(name)) return {...token, widget: name + ' s'};
    if (name === 'n') return {...token, widget: 'Line break'};
    if (name === 'break') return {...token, widget: 'Page break'};
    if (['portrait', 'left', 'right', 'anchor', 'savedata', 'trigger', 'silent_trigger', 's'].includes(name)) {
      const label = name === 's' ? 'Space' : name === 'silent_trigger' ? 'Silent trigger' : name[0].toUpperCase() + name.slice(1);
      return {...token, widget: label + (args.length ? ' ' + (name.endsWith('trigger') ? args[0] : args.join(' ')) : '')};
    }
    return token;
  });
}

function apply(style: Style, format: FormatTag): Style {
  const {effect, value} = format;
  if (effect === 'color') return {...style, color: value ? [...style.color, String(value)] : style.color.slice(0, -1)};
  if (effect === 'size') return {...style, size: value};
  if (effect === 'speed' || effect === 'obfuscate') return {...style, [effect]: String(value)};
  return {...style, [effect]: value === true};
}

export function valueAt(style: Style, effect: Effect): Value {
  return effect === 'color' ? style.color.at(-1) ?? '' : style[effect];
}

export function analyze(source: string) {
  const tokens = commands(source);
  let style = baseline;
  let offset = 0;
  const text: {from: number; to: number; style: Style}[] = [];
  const boundaries = [{at: 0, style}];
  for (const token of tokens) {
    if (token.from > offset) text.push({from: offset, to: token.from, style});
    if (token.raw.startsWith('{+') || /^\{savedata\s/.test(token.raw)) text.push({from: token.from, to: token.to, style});
    if (token.format) {
      style = apply(style, token.format);
      boundaries.push({at: token.to, style});
    }
    offset = token.to;
  }
  if (offset < source.length) text.push({from: offset, to: source.length, style});
  return {tokens, text, at(offset: number) {
    let low = 0;
    let high = boundaries.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (boundaries[middle].at <= offset) low = middle;
      else high = middle;
    }
    return boundaries[low].style;
  }};
}

function transition(effect: Effect, start: Style, end: Style): string {
  if (effect === 'color') {
    let common = 0;
    while (common < start.color.length && start.color[common] === end.color[common]) common++;
    return '{#}'.repeat(start.color.length - common) + end.color.slice(common).map(value => '{# ' + value.slice(1) + '}').join('');
  }
  if (start[effect] === end[effect]) return '';
  if (effect === 'size' && typeof end.size === 'string') return '{^ ' + end.size + '}';
  if (effect === 'size' && !end.size && typeof start.size === 'string') return '{/^}';
  if (effect === 'obfuscate') return end.obfuscate ? '{femto_obfuscated ' + end.obfuscate + '}' : '{/femto_obfuscated}';
  if (effect === 'speed') return end.speed ? '{>> ' + end.speed + '}' : '{>>}';
  return '{' + (end[effect] ? '' : '/') + switches[effect] + '}';
}

const analyzed = new WeakMap<Text, ReturnType<typeof analyze>>();
export function analyzeDocument(document: Text) {
  let result = analyzed.get(document);
  if (!result) {
    result = analyze(document.toString());
    analyzed.set(document, result);
  }
  return result;
}

export function planFormat(source: string, anchor: number, head: number, effect: Effect, requested?: Value, toggle = true) {
  const analysis = analyze(source);
  let from = Math.min(anchor, head);
  let to = Math.max(anchor, head);
  const empty = from === to;
  if (empty && analysis.tokens.some(token => token.comment && token.from <= from && from <= token.to)) return;
  for (const token of analysis.tokens) {
    if ((token.from < from || (token.comment && token.from === from)) && from < token.to) from = token.comment ? Math.min(source.length, token.to + 1) : token.from;
    if ((token.from < to || (token.comment && token.from === to)) && to <= token.to) to = token.comment ? Math.max(0, token.from - 1) : token.to;
  }
  if (empty) to = from = Math.max(from, to);
  if (to < from) return;
  const samples = analysis.text.filter(range => range.from < to && range.to > from &&
    source.slice(Math.max(from, range.from), Math.min(to, range.to)).trim());
  if (!empty && !samples.length) return;
  const states = samples.length ? samples.map(range => range.style) : [analysis.at(from)];
  const defaultValue = effect === 'color' ? '#f94a4a' : effect === 'speed' ? '2' : effect === 'obfuscate' ? '50' : true;
  const enabled = requested ?? defaultValue;
  const disabled = typeof defaultValue === 'boolean' ? false : '';
  const active = states.every(style => effect === 'obfuscate' && requested === undefined
    ? Boolean(style.obfuscate) : valueAt(style, effect) === enabled);
  const value = requested === disabled || (toggle && active) ? disabled : enabled;
  if (!toggle && states.every(style => valueAt(style, effect) === value)) return;
  // Absorb touching tags of the same effect so applying and clearing a whole span leaves clean source.
  const left = analysis.tokens.find(token => token.to === from && token.format?.effect === effect);
  const right = analysis.tokens.find(token => token.from === to && token.format?.effect === effect);
  if (!empty || (left && right)) {if (left) from = left.from; if (right) to = right.to;}
  const before = analysis.at(from);
  const after = analysis.at(to);
  const target = effect === 'color'
    ? {...before, color: value ? (valueAt(before, 'color') === value ? before.color : [...before.color, String(value)]) : []}
    : {...before, [effect]: value};
  const prefix = transition(effect, before, target);
  const suffix = transition(effect, target, after);
  const removed = analysis.tokens.filter(token => token.from >= from && token.to <= to && token.format?.effect === effect);
  // A single bracketed value can be edited in place without regenerating either tag.
  if (!empty && left?.format?.value && right && !right.format?.value && removed.length === 2 &&
      prefix && suffix && typeof value === 'string' && value) {
    const parameter = effect === 'color' ? /^\{\s*#\s*([^\s}]+)/
      : /^\{\s*(?:>>|\^|femto_obfuscated)\s+([^\s}]+)/;
    const match = parameter.exec(left.raw);
    const [number, pool] = value.split(' ');
    if (match && (effect !== 'obfuscate' || pool === String(left.format?.value).split(' ')[1])) {
      const insert = effect === 'color' ? value.slice(1) : number;
      const at = left.from + match[0].length - match[1].length;
      const delta = insert.length - match[1].length;
      const start = left.to + delta, end = right.from + delta;
      return {changes: [{from: at, to: at + match[1].length, insert}],
        anchor: anchor > head ? end : start, head: anchor > head ? start : end};
    }
  }
  const changes: {from: number; to: number; insert: string}[] = [];
  if (prefix || (empty && from === to && suffix)) changes.push({from, to: from, insert: prefix + (empty && from === to ? suffix : '')});
  for (const token of removed) changes.push({from: token.from, to: token.to, insert: ''});
  if (suffix && !(empty && from === to)) changes.push({from: to, to, insert: suffix});
  if (!changes.length) return;
  const start = from + prefix.length;
  const end = empty ? start : to + prefix.length - removed.reduce((total, token) => total + token.to - token.from, 0);
  return {changes, anchor: anchor > head ? end : start, head: anchor > head ? start : end};
}
