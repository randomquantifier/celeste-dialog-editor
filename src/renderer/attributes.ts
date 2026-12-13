import {interfaceLanguage, t} from './language.ts';
import type {EditorView, LayerMarker} from '@codemirror/view';
import {speedIconPath} from './speed-icon.ts';
import {effectLabels, effects, switches} from './format.ts';
import type {Effect} from './format.ts';
import type {TextRun} from './runs.ts';

export type AttributeAction = (view: EditorView, run: TextRun, effect: Effect, value?: string | boolean) => void;
export type AttributeColor = {view: EditorView; initial: string; previewText: string; apply(value: string): void};
const chipWidths = {wave: 42, shake: 42, impact: 42, size: 70, color: 36, speed: 62, obfuscate: 94, caseshift: 39};

export function editorOrigin(view: EditorView) {
  const rect = view.scrollDOM.getBoundingClientRect();
  return {left: rect.left - view.scrollDOM.scrollLeft, top: rect.top - view.scrollDOM.scrollTop};
}

class AttributeMarker implements LayerMarker {
  readonly snapshot;
  readonly key;
  constructor(readonly view: EditorView, readonly run: TextRun, readonly active: boolean, readonly left: number,
    readonly top: number, readonly width: number, readonly apply: AttributeAction, readonly openColor: (color: AttributeColor) => void) {
    this.snapshot = view.state.doc;
    this.key = JSON.stringify([run, active, interfaceLanguage()]);
  }
  eq(other: AttributeMarker) {
    return this.snapshot === other.snapshot && this.key === other.key && this.left === other.left &&
      this.top === other.top && this.width === other.width;
  }
  position(element: HTMLElement) {
    element.style.left = this.left + 'px';
    element.style.top = this.top + 'px';
    element.style.maxWidth = this.width + 'px';
    element.classList.toggle('compact', this.active && this.width < 150);
  }
  update(element: HTMLElement, other: LayerMarker) {
    if (!(other instanceof AttributeMarker) || other.snapshot !== this.snapshot || other.key !== this.key) return false;
    this.position(element);
    return true;
  }
  draw() {
    const {view, run} = this;
    const doc = view.dom.ownerDocument;
    const bar = doc.createElement('div');
    const attributes = effects.filter(effect => run.attributes[effect]);
    const valid = () => this.snapshot === view.state.doc && !view.compositionStarted && !view.composing;
    const change = (effect: Effect, value?: string | boolean) => {
      if (valid()) this.apply(view, run, effect, value);
    };
    const button = (label: string, text: string, click: () => void) => {
      const control = doc.createElement('button');
      control.type = 'button';
      control.title = label;
      control.setAttribute('aria-label', label);
      control.textContent = text;
      control.addEventListener('mousedown', event => event.preventDefault());
      control.addEventListener('click', click);
      return control;
    };
    bar.className = 'attribute-bar' + (this.active ? ' active' : '');
    bar.dataset.from = String(run.from);
    this.position(bar);
    if (!this.active) {
      bar.classList.add('attribute-hover');
      bar.setAttribute('aria-hidden', 'true');
      for (const effect of attributes) {
        const label = bar.appendChild(doc.createElement('span'));
        label.className = 'attribute-chip attribute-' + effect;
        label.textContent = t(effectLabels[effect]);
      }
      return bar;
    }
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', t('Text attributes'));
    for (const effect of attributes) {
      const label = t(effectLabels[effect]);
      const chip = bar.appendChild(doc.createElement('span'));
      chip.className = 'attribute-chip attribute-' + effect;
      chip.title = label;
      if (effect === 'color') {
        const initial = String(run.attributes.color);
        const swatch = button(t('{effect} attribute value', {effect: label}), '', () => {
          if (valid()) this.openColor({view, initial, previewText: view.state.sliceDoc(run.from, Math.min(run.to, run.from + 140)),
            apply: value => {if (view.dom.isConnected) change('color', value);}});
        });
        swatch.className = 'attribute-color-button';
        swatch.style.setProperty('--attribute-color-value', initial);
        chip.append(swatch);
      } else if (effect === 'speed' || effect === 'size' || effect === 'obfuscate') {
        if (effect === 'speed') {
          const ns = 'http://www.w3.org/2000/svg';
          const icon = doc.createElementNS(ns, 'svg');
          icon.setAttribute('class', 'speed-icon');
          icon.setAttribute('viewBox', '0 0 24 24');
          icon.setAttribute('fill', 'currentColor');
          icon.setAttribute('aria-hidden', 'true');
          const path = doc.createElementNS(ns, 'path');
          path.setAttribute('d', speedIconPath);
          icon.append(path);
          chip.append(icon);
        } else {
          chip.append(effect === 'size' ? 'A×' : 'A?');
        }
        const parameter = String(run.attributes[effect]);
        const [value, pool] = (effect === 'size' && run.attributes.size === true ? '1.5' : parameter).split(' ');
        const numberLabel = effect === 'size' ? t('Size multiplier') : effect === 'obfuscate' ? t('Chance to allow the original (%)') : label;
        const input = chip.appendChild(doc.createElement('input'));
        input.type = 'number';
        input.defaultValue = value;
        input.title = numberLabel;
        input.setAttribute('aria-label', t('{effect} attribute value', {effect: numberLabel}));
        input.step = 'any';
        if (effect === 'speed') input.min = '0';
        const commit = () => {
          const number = input.valueAsNumber;
          if (Number.isFinite(number) && (effect !== 'speed' || number > 0) && String(number) !== value) {
            change(effect, effect === 'size' && number === 1 ? false : String(number) + (pool ? ' full' : ''));
          } else input.value = value;
        };
        input.addEventListener('blur', commit);
        input.addEventListener('keydown', event => {
          if (event.isComposing) return;
          if (event.key === 'Enter') {event.preventDefault(); commit(); view.focus();}
          if (event.key === 'Escape') {input.value = value; view.focus();}
        });
        if (effect === 'obfuscate') {
          const full = button(t('Use the full glyph pool'), t('Full'), () => change(effect, value + (pool ? '' : ' full')));
          full.setAttribute('aria-pressed', String(Boolean(pool)));
          chip.append(full);
        }
      } else if (effect === 'caseshift') {
        chip.append('Aa');
      } else {
        const icon = chip.appendChild(doc.createElement('span'));
        icon.className = 'syntax-icon';
        icon.setAttribute('aria-hidden', 'true');
        for (const [part, text] of [['brace', '{'], ['symbol', switches[effect]], ['brace', '}']]) {
          const glyph = icon.appendChild(doc.createElement('span'));
          glyph.className = 'syntax-' + part;
          glyph.textContent = text;
        }
      }
      chip.append(button(t('Remove {effect}', {effect: label}), '×', () => change(effect, effect === 'color' || effect === 'speed' || effect === 'obfuscate' ? '' : false)));
    }
    const available = effects.filter(effect => !run.attributes[effect]);
    if (available.length) {
      const control = bar.appendChild(doc.createElement('span'));
      control.className = 'attribute-add-control';
      const add = control.appendChild(doc.createElement('select'));
      add.className = 'attribute-add';
      add.title = t('Add attribute');
      add.setAttribute('aria-label', t('Add attribute'));
      add.add(new Option('+', ''));
      const icon = control.appendChild(doc.createElement('span'));
      icon.className = 'attribute-add-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '+';
      for (const effect of available) add.add(new Option(t(effectLabels[effect]), effect));
      add.addEventListener('change', () => {
        const effect = available.find(effect => effect === add.value);
        if (effect) change(effect);
        add.value = '';
      });
    }
    return bar;
  }
}

export function attributeMarkers(view: EditorView, runs: TextRun[], apply: AttributeAction, openColor: (color: AttributeColor) => void, hover?: {from: number; at: number}) {
  const selection = view.state.selection.main;
  // A range can start on hidden syntax or a command. Bind its controls to
  // the first selected text, never to the run immediately before it.
  const active = selection.empty
    ? runs.find(run => run.from <= selection.head && selection.head < run.to) ?? runs.find(run => run.to === selection.head)
    : runs.find(run => run.to > selection.from && run.from < selection.to);
  const hovered = hover && runs.find(run => run.from === hover.from);
  const origin = editorOrigin(view);
  const content = view.contentDOM.getBoundingClientRect();
  const inset = 14 + parseFloat(getComputedStyle(view.contentDOM).getPropertyValue('--page-padding'));
  const left = content.left + inset;
  const right = content.right - inset;

  function position(run: TextRun, anchor: number, wanted: number) {
    if (run.to <= view.viewport.from || run.from >= view.viewport.to) return;
    const start = Math.max(run.from, view.viewport.from);
    const first = view.coordsForChar(start) ?? view.coordsAtPos(start);
    const near = view.coordsForChar(Math.min(Math.max(anchor, run.from), run.to - 1));
    // Anchor the bar to the fragment being edited or hovered when a run wraps.
    const rect = near && first && Math.abs(near.top - first.top) > 22 ? near : first;
    if (!rect) return;
    const width = Math.max(0, right - left);
    return {x: Math.max(left, Math.min(rect.left, right - Math.min(width, wanted))), y: rect.top - 17, bottom: rect.bottom};
  }

  const markers = [];
  const activeWidth = active && effects.reduce((sum, effect) => sum + (active.attributes[effect] ? chipWidths[effect] : 0), 20);
  const activeSpot = active && activeWidth && position(active, selection.head, activeWidth);
  if (active && activeSpot) markers.push(new AttributeMarker(view, active, true,
    activeSpot.x - origin.left, activeSpot.y - origin.top, Math.max(0, right - activeSpot.x), apply, openColor));

  if (hover && hovered && hovered !== active) {
    const labels = effects.filter(effect => hovered.attributes[effect]).map(effect => t(effectLabels[effect]));
    const wanted = labels.reduce((width, label) => width + [...label].reduce((sum, char) => sum + (char.charCodeAt(0) > 127 ? 11 : 6), 10), 0);
    const spot = position(hovered, hover.at, wanted);
    if (spot) {
      const originalX = spot.x;
      let edge = right;
      if (activeSpot && activeWidth && Math.abs(spot.y - activeSpot.y) < 16) {
        const before = activeSpot.x - 4;
        const after = Math.min(right, activeSpot.x + activeWidth + 4);
        if (before - left > right - after) {
          edge = before;
          spot.x = Math.max(left, Math.min(spot.x, edge - wanted));
        } else spot.x = Math.max(spot.x, after);
        // Use the space below the text when both bars cannot fit side by side.
        if (edge - spot.x < Math.min(wanted, right - left)) {
          spot.x = originalX;
          spot.y = spot.bottom + 1;
          edge = right;
        }
      }
      markers.push(new AttributeMarker(view, hovered, false,
        spot.x - origin.left, spot.y - origin.top, edge - spot.x, apply, openColor));
    }
  }
  return markers;
}
