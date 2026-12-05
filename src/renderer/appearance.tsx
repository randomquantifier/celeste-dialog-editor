import {ColorPicker} from './color-picker.tsx';
import {diagnostic, t} from './language.ts';
import {useEffect, useRef, useState} from 'react';
import {builtinThemes, defaultAppearance, colorKeys, colorLabels, hexColor, maxPresets, maxThemeBytes,
  parseTheme, selectedTheme, serializeTheme, sizeKeys, sizing, themeName} from '../theme.ts';
import type {Appearance, ColorKey, Theme} from '../theme.ts';
import {defaultUiScale, parseUiScale, uiScales} from '../ui-scale.ts';
import type {UiScale} from '../ui-scale.ts';

export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.style.colorScheme = theme.scheme;
  for (const key of colorKeys) root.style.setProperty('--' + key, theme.colors[key]);
  for (const key of sizeKeys) {
    const variable = key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
    root.style.setProperty('--' + variable, theme.sizes[key] + (key === 'borderIntensity' ? '%' : 'px'));
  }
}

function ColorControl({label, color, base, change}: {
  label: string; color: string; base: string; change: (value: string) => void;
}) {
  const [hex, setHex] = useState(color);
  const [picker, setPicker] = useState(false);
  useEffect(() => setHex(color), [color]);
  return <div className="theme-color">
    <span>{t(label)}</span>
    <button type="button" className="button small theme-color-button" aria-label={t('{label} picker', {label: t(label)})}
      style={{backgroundColor: color}} onClick={() => setPicker(true)} />
    <input className="theme-hex" aria-label={t('{label} hex', {label: t(label)})} value={hex} spellCheck={false} maxLength={7}
      onChange={event => {
        const value = event.target.value;
        setHex(value);
        const valid = hexColor(value);
        if (valid) change(valid);
      }}
      onBlur={() => setHex(color)} />
    <button type="button" className="button small" disabled={color === base} aria-label={t('Reset {label}', {label: t(label)})}
      onClick={() => change(base)}>{t("Reset")}</button>
    {picker && <ColorPicker title={t(label)} initial={color} close={() => setPicker(false)} apply={value => {
      change(value);
      setPicker(false);
    }} />}
  </div>;
}

export function AppearanceSettings({appearance, onChange, saveError, uiScale, onUiScale, scaleError}: {
  appearance: Appearance; onChange: (value: Appearance) => void; saveError: string;
  uiScale: UiScale; onUiScale: (scale: UiScale) => void; scaleError: string;
}) {
  const base = selectedTheme(appearance);
  const current = appearance.draft ?? base;
  const custom = appearance.presets.some(preset => preset.id === appearance.selected);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState('');
  const [removing, setRemoving] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setName(custom ? base.name : t('{name} Copy', {name: base.name}));
    setRemoving(false);
  }, [appearance.selected, base.name, custom]);

  function draft(theme: Theme) {
    onChange({...appearance, draft: theme});
  }
  function color(key: ColorKey, value: string) {
    draft({...current, colors: {...current.colors, [key]: value}});
  }
  function replaceSelected(theme: Theme, pending?: Theme) {
    onChange({...appearance, presets: appearance.presets.map(preset =>
      preset.id === appearance.selected ? {...preset, theme} : preset), draft: pending});
  }
  function createPreset(theme: Theme) {
    if (appearance.presets.length >= maxPresets) throw new Error('Delete a custom preset before adding another.');
    const id = 'custom-' + crypto.randomUUID();
    onChange({selected: id, presets: [...appearance.presets, {id, theme}]});
    setProblem('');
  }
  function save(copy = false) {
    try {
      const nextName = themeName(name);
      if (!nextName) throw new Error('Enter a preset name up to 80 characters.');
      if (copy || !custom) createPreset({...current,
        name: custom && copy && nextName === base.name ? t('{name} Copy', {name: nextName.slice(0, 75)}) : nextName});
      else replaceSelected({...current, name: nextName});
      setProblem('');
    } catch (error) {setProblem((error as Error).message);}
  }
  async function importTheme(file?: File) {
    if (!file) return;
    try {
      if (file.size > maxThemeBytes) throw new Error('Theme JSON must be smaller than 64 KB.');
      createPreset(parseTheme(JSON.parse(await file.text())));
    } catch (error) {setProblem(t('Could not import theme. {detail}', {detail: diagnostic((error as Error).message)}));}
  }
  function exportTheme() {
    const url = URL.createObjectURL(new Blob([serializeTheme(current)], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    const slug = current.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/\s+/g, '-');
    link.download = (slug || 'Celeste-Theme') + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <details className="appearance">
    <summary>{t("Appearance")}</summary>
    <div className="appearance-content">
      <div className="theme-fields">
        <label>{t('UI scale')}<select aria-label={t('UI scale')} value={uiScale} onChange={event => onUiScale(parseUiScale(Number(event.target.value)))}>
          {uiScales.map(scale => <option key={scale} value={scale}>{scale}%</option>)}
        </select></label>
        <div className="theme-actions ui-scale-actions">
          <button type="button" className="button small" disabled={uiScale === defaultUiScale && !scaleError}
            onClick={() => onUiScale(defaultUiScale)}>{t('Reset UI scale')}</button>
        </div>
      </div>
      {scaleError && <div className="error-box" role="alert">{t('Could not save UI scale. {detail}', {detail: diagnostic(scaleError)})}</div>}
      <div className="theme-fields">
        <label>{t("Theme preset")}<select aria-label={t("Theme preset")} value={appearance.selected} onChange={event => {
          onChange({...appearance, selected: event.target.value, draft: undefined});
          setProblem('');
        }}>
          <optgroup label={t("Built-in")}>{builtinThemes.map(({id, theme}) => <option key={id} value={id}>{theme.name}</option>)}</optgroup>
          {!!appearance.presets.length && <optgroup label={t("Custom")}>{appearance.presets.map(({id, theme}) =>
            <option key={id} value={id}>{theme.name}</option>)}</optgroup>}
        </select></label>
        <label>{t("Native controls")}<select value={current.scheme} onChange={event =>
          draft({...current, scheme: event.target.value === 'light' ? 'light' : 'dark'})}>
          <option value="dark">{t("Dark")}</option><option value="light">{t("Light")}</option>
        </select></label>
      </div>
      <div className="theme-actions">
        <button type="button" className="button small" disabled={!appearance.draft}
          onClick={() => onChange({...appearance, draft: undefined})}>{t("Reset current theme")}</button>
        <button type="button" className="button small" onClick={() => importInput.current?.click()}>{t("Import JSON…")}</button>
        <input type="file" hidden ref={importInput} accept=".json,application/json" aria-label={t("Import theme file")} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          void importTheme(file);
        }} />
        <button type="button" className="button small" onClick={exportTheme}>{t("Export JSON…")}</button>
      </div>
      <fieldset><legend>{t("Colors")}</legend>
        {colorKeys.map(key => <ColorControl key={key} label={colorLabels[key]} color={current.colors[key]} base={base.colors[key]}
          change={value => color(key, value)} />)}
      </fieldset>
      <fieldset><legend>{t("Size and spacing")}</legend>
        <div className="theme-fields">{sizeKeys.map(key => {
          const {label, min, max} = sizing[key];
          return <label key={key}>{t(label)} <span className="theme-range">
            <input type="range" min={min} max={max} value={current.sizes[key]} aria-label={t(label)}
              onChange={event => draft({...current, sizes: {...current.sizes, [key]: event.target.valueAsNumber}})} />
            <output>{current.sizes[key]}{key === 'borderIntensity' ? '%' : ' px'}</output>
            <button type="button" className="button small" aria-label={t('Reset {label}', {label: t(label)})} disabled={current.sizes[key] === base.sizes[key]}
              onClick={() => draft({...current, sizes: {...current.sizes, [key]: base.sizes[key]}})}>{t("Reset")}</button>
          </span></label>;
        })}</div>
      </fieldset>
      <label>{t("Preset name")}<input value={name} maxLength={80} onChange={event => setName(event.target.value)} /></label>
      <div className="theme-actions">
        <button type="button" className="button small" onClick={() => save()}>{t(custom ? 'Save preset' : 'Save as custom preset')}</button>
        <button type="button" className="button small" onClick={() => save(true)}>{t("Duplicate")}</button>
        {custom && <><button type="button" className="button small" disabled={!themeName(name) || name.trim() === base.name}
          onClick={() => replaceSelected({...base, name: name.trim()}, appearance.draft && {...current, name: name.trim()})}>{t("Rename")}</button>
          <button type="button" className="button small" onClick={() => setRemoving(!removing)}>{t(removing ? 'Keep preset' : 'Delete…')}</button></>}
        {custom && removing && <button type="button" className="button small destructive" onClick={() => {
          onChange({selected: defaultAppearance.selected, presets: appearance.presets.filter(preset => preset.id !== appearance.selected)});
          setProblem('');
        }}>{t('Delete {name}', {name: base.name})}</button>}
      </div>
      <p className="appearance-note">{t('Changes apply immediately. Save a custom preset to keep these values when switching themes.')}</p>
      {(problem || saveError) && <div role="alert" className="error-box">{diagnostic(problem || saveError)}</div>}
    </div>
  </details>;
}
