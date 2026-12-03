import {CommandIcon} from './command-icons.tsx';
import {t} from './language.ts';
import {useEffect, useRef, useState} from 'react';
import type {EditorView} from '@codemirror/view';
import type {createPreview} from '../core/engine.ts';
import {formatSelection, insertCommand} from './editor.tsx';
import type {FormatChoices} from './editor.tsx';
import {analyze, defaultShortcuts, effectLabels, switches, valueAt} from './format.ts';
import type {Shortcuts} from './format.ts';
import {speedIconPath} from './speed-icon.ts';
import {Icon} from './ui.tsx';
import {commandSource} from './widgets.ts';
import type {Properties} from './widgets.ts';
const shortcutHint = (key: string) => key.replace('Mod-', /mac/i.test(navigator.platform) ? '⌘+' : 'Ctrl+')
  .replaceAll('Alt-', /mac/i.test(navigator.platform) ? '⌥+' : 'Alt+').replaceAll('Shift-', 'Shift+');

export type PortraitLibrary = {
  entries: ReturnType<ReturnType<typeof createPreview>['portraitCatalog']>;
  thumbnail: ReturnType<typeof createPreview>['portraitThumbnail'];
};
type Picker = 'portrait' | 'color' | 'speed' | 'wait' | 'reference';

export function AuthorToolbar({view, mode, setMode, choices, setChoices, shortcuts, portraitLibrary, references}: {
  view: EditorView | null; mode: 'source' | 'visual'; setMode: (mode: 'source' | 'visual') => void;
  choices: FormatChoices; setChoices: (choices: FormatChoices) => void; shortcuts: Shortcuts;
  portraitLibrary?: PortraitLibrary; references: string[];
}) {
  const [picker, setPicker] = useState<Picker>();
  const selection = view?.state.selection.main;
  const style = view && selection ? analyze(view.state.doc.toString()).at(selection.head) : undefined;
  const speedMultiplier = (style?.speed || '1') + '×';
  function hint(effect: keyof typeof effectLabels) {
    const shortcut = shortcuts[effect] ?? defaultShortcuts[effect];
    return t(effectLabels[effect]) + (shortcut ? ' · ' + shortcutHint(shortcut) : '');
  }
  function insert(source: string) {if (view) insertCommand(view, source);}
  function closePicker() {
    setPicker(undefined);
    requestAnimationFrame(() => {if (view?.dom.isConnected) view.focus();});
  }
  function switchMode(next: 'source' | 'visual') {
    setMode(next);
    view?.focus();
  }
  function apply(kind: Picker, value: string) {
    if (kind === 'color' || kind === 'speed') {
      if (value) setChoices({...choices, [kind]: value});
      if (view) formatSelection(view, kind, value, false);
    } else insert(value);
    closePicker();
  }
  return <div className="authoring">
    <div className="format-toolbar" role="group" aria-label={t("Dialogue formatting")}>
      <div className="toolbar-row" role="group" aria-label={t("Formatting controls")}>
        <div className="segmented" aria-label={t("Editor mode")}>
          <button aria-pressed={mode === 'source'} onClick={() => switchMode('source')}>{t("Source")}</button>
          <button aria-pressed={mode === 'visual'} onClick={() => switchMode('visual')}>{t("Visual")}</button>
        </div>
        <div className="tool-cluster">
          {(['wave', 'shake', 'impact', 'size'] as const).map(effect =>
            <button key={effect} type="button" className="button small" disabled={!view}
              aria-pressed={Boolean(style && valueAt(style, effect))} aria-label={t(effectLabels[effect])}
              title={hint(effect)}
              onClick={() => {if (view) formatSelection(view, effect);}}>
              {effect === 'size' ? <span className="format-symbol" aria-hidden="true">A↑</span>
                : <span className="format-symbol syntax-icon" data-effect={effect} aria-hidden="true">
                  <span className="syntax-brace">{'{'}</span><span className="syntax-symbol">{switches[effect]}</span><span className="syntax-brace">{'}'}</span>
                </span>}
              {t(effectLabels[effect])}
            </button>)}
          <button className="button small" disabled={!view} aria-pressed={Boolean(style?.color.length)} title={hint('color')} onClick={() => setPicker('color')}>
            <i className="color-swatch" style={{background: style?.color.at(-1) ?? choices.color}} /> {t("Color")}
          </button>
          <button type="button" className="button small text-speed-tool" disabled={!view} aria-pressed={Boolean(style?.speed)}
            aria-label={t("Text speed")} title={hint('speed') + ' · ' + speedMultiplier} onClick={() => setPicker('speed')}>
            <svg className="speed-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={speedIconPath} /></svg>
            <span className="speed-multiplier">{speedMultiplier}</span>
          </button>
        </div>
      </div>
      <div className="toolbar-row tool-cluster" role="group" aria-label={t("Dialogue commands")}>
        <button className="button small" disabled={!view || !portraitLibrary?.entries.length} onClick={() => setPicker('portrait')}><CommandIcon name="portrait" />{t("Portrait")}</button>
        <button className="button small" disabled={!view} onClick={() => setPicker('wait')}><CommandIcon name="wait" />{t("Wait")}</button>
        <button className="button small" disabled={!view} onClick={() => setPicker('reference')}><CommandIcon name="reference" />{t("Reference")}</button>
        <button className="button small" disabled={!view} onClick={() => insert('{n}')}><CommandIcon name="line-break" />{t("Line break")}</button>
        <button className="button small" disabled={!view} onClick={() => insert('{break}')}><CommandIcon name="page-break" />{t("Page break")}</button>
        <button className="button small" disabled={!view} onClick={() => insert('{s}')}><CommandIcon name="space" />{t("Space")}</button>
      </div>
    </div>
    {picker && <CommandPicker key={picker} picker={picker} library={portraitLibrary} references={references}
      initial={picker === 'color' ? style?.color.at(-1) ?? choices.color : picker === 'speed' ? style?.speed || choices.speed : ''}
      close={closePicker} apply={value => apply(picker, value)} />}
  </div>;
}

const labels: Record<Picker, string> = {portrait: 'Portrait', color: 'Text color', speed: 'Text speed', wait: 'Wait', reference: 'Dialogue reference'};

export function PortraitFields({library, portrait, setPortrait, compact = false}: {
  library?: PortraitLibrary; portrait: Properties; setPortrait: (value: Properties) => void; compact?: boolean;
}) {
  const character = portrait.value.toLowerCase();
  const expression = portrait.expression ?? 'normal';
  const current = library?.entries.find(item => item.character === character);
  const characters = [...new Set([character, ...(library?.entries.map(item => item.character) ?? [])])].filter(Boolean);
  const [thumb, setThumb] = useState<string>();
  useEffect(() => {
    setThumb(undefined);
    if (!library || !character || !expression) return;
    let live = true;
    void library.thumbnail(character, expression).then(image => {if (live) setThumb(image);}, () => {});
    return () => {live = false;};
  }, [library, character, expression]);
  return <>
    <div className={'portrait-picker' + (compact ? ' widget-portrait' : '')}><div className="portrait-thumbnail">
      {thumb ? <img src={thumb} alt={character + ' ' + expression} /> : <span>{t("No thumbnail")}</span>}
    </div><div>
      <label>{t("Character")}<select value={character} onChange={event => {
        const value = event.target.value;
        setPortrait({...portrait, value, expression: library?.entries.find(item => item.character === value)?.expressions[0] ?? 'normal'});
      }}>{characters.map(name => <option key={name}>{name}</option>)}</select></label>
      <label>{t("Expression")}<select value={expression} disabled={character === 'none'} onChange={event => setPortrait({...portrait, expression: event.target.value})}>
        {[...new Set([expression, ...(current?.expressions ?? [])])].map(item => <option key={item}>{item}</option>)}</select></label>
      <label>{t("Side")}<select value={portrait.side} disabled={character === 'none'} onChange={event => setPortrait({...portrait, side: event.target.value})}>
        <option value="left">{t("Left")}</option><option value="right">{t("Right")}</option>
      </select></label>
    </div></div>
    <div className="widget-options">{[['flip', 'Flip'], ['upsidedown', 'Upside down'], ['pop', 'Pop']].map(([option, label]) =>
      <label key={option}><input type="checkbox" checked={portrait.options?.includes(option) ?? false}
        disabled={character === 'none'} onChange={event => {
          const options = portrait.options ?? [];
          setPortrait({...portrait, options: event.target.checked ? [...options, option] : options.filter(item => item !== option)});
        }} />{t(label)}</label>)}</div>
  </>;
}

function CommandPicker({picker, library, references, initial, close, apply}: {
  picker: Picker; library?: PortraitLibrary; references: string[]; initial: string;
  close: () => void; apply: (value: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const first = library?.entries.find(item => item.character === 'madeline') ?? library?.entries[0];
  const [portrait, setPortrait] = useState<Properties>({kind: 'portrait', value: first?.character ?? '', side: 'left',
    expression: first?.expressions[0] ?? 'normal'});
  const [value, setValue] = useState(picker === 'wait' ? '0.5' : initial);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  function submit() {
    if (picker === 'portrait') {
      const source = commandSource({...portrait, value: portrait.value.toUpperCase()});
      if (source) apply(source);
    }
    if (picker === 'color') apply(value);
    if (picker === 'speed' && Number(value) > 0) apply(String(Number(value)));
    if (picker === 'wait' && Number(value) >= 0) apply('{' + Number(value) + '}');
    if (picker === 'reference' && /^[\p{L}\p{M}\p{Nd}\p{Pc}]+$/u.test(value.trim())) apply('{+' + value.trim() + '}');
  }
  return <dialog ref={dialog} className="settings command-picker" aria-label={t(labels[picker])} onCancel={event => {event.preventDefault(); close();}}>
    <form onSubmit={event => {event.preventDefault(); submit();}}>
      <div className="dialog-title"><h2 className="command-heading">
        {picker !== 'color' && picker !== 'speed' && <CommandIcon name={picker} />}{t(labels[picker])}
      </h2><button type="button" className="icon-button" aria-label={t("Close picker")} onClick={close}><Icon name="close" /></button></div>
      <div className="settings-fields">
        {picker === 'portrait' && <PortraitFields library={library} portrait={portrait} setPortrait={setPortrait} />}
        {picker === 'color' && <label>{t("Color")}<input type="color" value={value} onChange={event => setValue(event.target.value)} /></label>}
        {(picker === 'speed' || picker === 'wait') && <label>{t(picker === 'speed' ? 'Speed multiplier' : 'Seconds')}
          <input type="number" required autoFocus step="any" min={picker === 'speed' ? '0.01' : '0'} value={value} onChange={event => setValue(event.target.value)} />
        </label>}
        {picker === 'reference' && <label>{t("Dialogue ID")}
          <input required autoFocus list="reference-ids" spellCheck={false} value={value} onChange={event => setValue(event.target.value)} />
          <datalist id="reference-ids">{references.map(id => <option key={id} value={id} />)}</datalist>
        </label>}
      </div>
      <div className="dialog-actions">
        {(picker === 'color' || picker === 'speed') && <button className="button" type="button" onClick={() => apply('')}>{t("Clear")}</button>}
        {picker === 'portrait' && <button className="button" type="button" onClick={() => apply('{portrait none}')}>{t("Clear portrait")}</button>}
        <button type="button" className="button" onClick={close}>{t("Cancel")}</button>
        <button className="button primary" disabled={picker === 'portrait' && !portrait.value}
          type="submit">{t(picker === 'color' || picker === 'speed' ? 'Apply' : 'Insert')}</button>
      </div>
    </form>
  </dialog>;
}
