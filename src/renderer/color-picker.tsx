import {useEffect, useId, useRef, useState} from 'react';
import type {CSSProperties, PointerEvent} from 'react';
import {createPortal} from 'react-dom';
import {colorFields, colorHex, parseColorFields} from './color.ts';
import type {ColorFormat, Hsv} from './color.ts';
import {t} from './language.ts';

const formats = ['HEX', 'RGB', 'HSL'] as const;
const labels = {HEX: ['HEX'], RGB: ['Red (0–255)', 'Green (0–255)', 'Blue (0–255)'],
  HSL: ['Hue (0–360°)', 'Saturation (%)', 'Lightness (%)']};
const swatches = ['#ffffff', '#d3d3d3', '#000000', '#ff0000', '#ff8000', '#ffff00', '#00ff00', '#00ffff', '#0080ff', '#8000ff'];
const colorTrack = (from: string, to: string) => ({
  '--color-track': `linear-gradient(to right, ${from}, ${to})`,
}) as CSSProperties;

export function ColorPicker({title, initial, original = initial, previewText, apply, clear, close}: {
  title: string; initial: string; original?: string; previewText?: string;
  apply: (color: string) => void; clear?: () => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [color, setColor] = useState(() => parseColorFields('HEX', [initial]) ?? {h: 0, s: 0, v: 1});
  const [format, setFormat] = useState<ColorFormat>('HEX');
  const [draft, setDraft] = useState<string[]>();
  const [status, setStatus] = useState<'copied' | 'manual'>();
  const hex = colorHex(color);
  const [r, g, b] = colorFields('RGB', color).map(Number);
  const previewBackground = (r * .2126 + g * .7152 + b * .0722) > 145 ? '#151515' : '#ffffff';
  const fields = draft ?? colorFields(format, color);
  const invalid = !!draft && !parseColorFields(format, draft, color.h);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function choose(next: Hsv) {
    setColor(next);
    setDraft(undefined);
    setStatus(undefined);
  }

  function edit(index: number, value: string) {
    const next = fields.map((field, position) => position === index ? value : field);
    setDraft(next);
    setStatus(undefined);
    const parsed = parseColorFields(format, next, color.h);
    if (parsed) setColor(parsed);
  }

  function point(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const unit = (value: number) => Math.min(1, Math.max(0, value));
    choose({...color, s: unit((event.clientX - rect.left) / rect.width), v: 1 - unit((event.clientY - rect.top) / rect.height)});
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(hex);
      setStatus('copied');
    } catch {setStatus('manual');}
  }

  return createPortal(<dialog ref={dialog} className="settings command-picker color-picker" aria-labelledby={titleId}
    onCancel={event => {event.preventDefault(); event.stopPropagation(); close();}}>
    <form onSubmit={event => {event.preventDefault(); event.stopPropagation(); if (!invalid) apply(hex);}}>
      <div className="dialog-title"><h2 id={titleId}>{title}</h2></div>
      <div className="settings-fields">
        <div className="color-surface" aria-hidden="true" style={{backgroundColor: `hsl(${color.h}, 100%, 50%)`}}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            point(event);
          }}
          onPointerMove={event => {if (event.currentTarget.hasPointerCapture(event.pointerId)) point(event);}}>
          <span style={{left: color.s * 100 + '%', top: (1 - color.v) * 100 + '%', backgroundColor: hex}} />
        </div>
        <label>{t('Hue')}<input className="color-hue" type="range" min="0" max="360" step="1" value={color.h}
          onChange={event => choose({...color, h: Number(event.target.value)})} /></label>
        <div className="color-axes">
          <label>{t('Saturation')}<input type="range" min="0" max="100" step="1" value={color.s * 100}
            style={colorTrack(colorHex({...color, s: 0}), colorHex({...color, s: 1}))}
            onChange={event => choose({...color, s: Number(event.target.value) / 100})} /></label>
          <label>{t('Value')}<input type="range" min="0" max="100" step="1" value={color.v * 100}
            style={colorTrack('#000000', colorHex({...color, v: 1}))}
            onChange={event => choose({...color, v: Number(event.target.value) / 100})} /></label>
        </div>
        <label>{t('Color format')}<select aria-label={t('Color format')} value={format}
          onChange={event => {setFormat(event.target.value as ColorFormat); setDraft(undefined);}}>
          {formats.map(item => <option key={item}>{item}</option>)}
        </select></label>
        <div className="color-fields" data-format={format}>
          {fields.map((field, index) => <label key={format + index}>{t(labels[format][index])}
            <input autoFocus={index === 0} aria-invalid={invalid || undefined} value={field} spellCheck={false}
              inputMode={format === 'HEX' ? 'text' : format === 'RGB' ? 'numeric' : 'decimal'} onChange={event => edit(index, event.target.value)} />
          </label>)}
        </div>
        {invalid && <span role="status">{t('Enter a complete color within the shown ranges.')}</span>}
        <div className="color-samples">
          <span><i className="color-swatch" style={{backgroundColor: original || 'transparent'}} /> {t('Original')} {original || t('No color')}</span>
          <span><i className="color-swatch" style={{backgroundColor: hex}} /> {t('Selected color')} {hex}</span>
        </div>
        <div className="color-preview" aria-label={t('Text color preview')} style={{color: hex, backgroundColor: previewBackground}}>
          {previewText?.trim().slice(0, 140) || t('Dialogue preview')}
        </div>
        <div className="color-presets" role="group" aria-label={t('Color swatches')}>
          {swatches.map(value => <button className="button small" key={value} type="button" title={value} aria-label={value}
            aria-pressed={hex === value} style={{backgroundColor: value}} onClick={() => choose(parseColorFields('HEX', [value], color.h)!)} />)}
          <button type="button" className="button small" onClick={() => void copy()}>{t('Copy HEX')}</button>
        </div>
        {status === 'copied' && <span role="status">{t('HEX copied.')}</span>}
        {status === 'manual' && <label>{t('Select the HEX value to copy it manually.')}
          <input readOnly value={hex} onFocus={event => event.target.select()} />
        </label>}
      </div>
      <div className="dialog-actions">
        {clear && <button type="button" className="button" onClick={clear}>{t('Clear')}</button>}
        <button type="button" className="button" onClick={close}>{t('Cancel')}</button>
        <button type="submit" className="button primary" disabled={invalid}>{t('Apply')}</button>
      </div>
    </form>
  </dialog>, document.body);
}
