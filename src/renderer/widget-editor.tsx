import {CommandIcon, iconForCommand} from './command-icons.tsx';
import {commandLabel, t} from './language.ts';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {EditorView} from '@codemirror/view';
import {AnchorField, PortraitFields} from './authoring.tsx';
import type {PortraitLibrary} from './authoring.tsx';
import {commandSource, widgetProperties} from './widgets.ts';
import type {VisualEdit} from './widgets.ts';
import {visualTransaction} from './visual.ts';
import {ReferencePicker} from './reference-picker.tsx';
import type {ReferenceLibrary} from './reference-picker.tsx';

export type WidgetSelection = {edit: VisualEdit; anchor: HTMLElement; view: EditorView};

export function WidgetEditor({selection, library, references, close}: {
  selection: WidgetSelection; library?: PortraitLibrary; references?: ReferenceLibrary; close: () => void;
}) {
  const {edit, anchor, view} = selection;
  const [properties, setProperties] = useState(() => widgetProperties(edit.raw));
  const [error, setError] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = panel.current;
    if (!target) return;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      target.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - target.offsetWidth - 8)) + 'px';
      target.style.top = (rect.bottom + target.offsetHeight + 12 < window.innerHeight
        ? rect.bottom + 6 : Math.max(8, rect.top - target.offsetHeight - 6)) + 'px';
    };
    position();
    target.querySelector<HTMLElement>('input, select, button')?.focus();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [anchor]);
  useEffect(() => {
    if (!panel.current) return;
    function outside(event: PointerEvent) {
      if (!panel.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
      view.focus();
    }
    document.addEventListener('pointerdown', outside);
    panel.current?.addEventListener('keydown', escape);
    const target = panel.current;
    return () => {
      document.removeEventListener('pointerdown', outside);
      target?.removeEventListener('keydown', escape);
    };
  }, [anchor, close, view]);
  function commit(insert?: string) {
    if (!view.dom.isConnected || view.state.sliceDoc(edit.from, edit.to) !== edit.raw) {close(); return;}
    if (insert === undefined) {setError('Enter a valid command value.'); return;}
    if (insert === edit.raw) {close(); view.focus(); return;}
    visualTransaction(view, [{from: edit.from, to: edit.to, insert}], {from: edit.from, to: edit.from + insert.length}, 'input.command');
    close();
  }

  if (properties.kind === 'reference') return <ReferencePicker library={references} initial={properties.value} original={edit.raw}
    close={() => {close(); requestAnimationFrame(() => {if (view.dom.isConnected) view.focus();});}} apply={commit} remove={() => commit('')} />;

  const icon = iconForCommand(edit.raw);
  const editable = properties.kind !== 'boundary';
  const value = (value: string) => setProperties(current => ({...current, value}));
  return <div className="widget-popover" role="dialog" aria-label={t("Edit command")} ref={panel}>
    <form onSubmit={event => {event.preventDefault(); commit(commandSource(properties, edit.raw));}}>
      <h3 className="command-heading">{icon && <CommandIcon name={icon} />}{commandLabel(edit.widget)}</h3>
      {properties.kind === 'portrait' &&
        <PortraitFields library={library} portrait={properties} setPortrait={setProperties} compact />}
      {properties.kind === 'wait' && <>
        <label>{t("Seconds")}<input type="number" min="0" step="any" required value={properties.value} onChange={event => value(event.target.value)} /></label>
        <div className="widget-options">{['0.2', '0.5', '1', '2'].map(preset => <button type="button" className="button small" key={preset}
          onClick={() => value(preset)}>{preset}s</button>)}</div>
      </>}
      {properties.kind === 'trigger' && <>
        <label>{t("Trigger number")}<input type="number" min="0" step="1" required value={properties.value} onChange={event => value(event.target.value)} /></label>
        <label>{t("Label")}<input value={properties.label ?? ''} onChange={event => setProperties({...properties, label: event.target.value})} /></label>
        <div className="widget-options"><label><input type="checkbox" checked={properties.silent} onChange={event => setProperties({...properties, silent: event.target.checked})} />{t("Silent")}</label></div>
      </>}
      {properties.kind === 'space' && <label>{t("Amount")}<input type="number" required step="1" value={properties.value} onChange={event => value(event.target.value)} /></label>}
      {properties.kind === 'anchor' && <AnchorField value={properties.value} onChange={value} />}
      {properties.kind === 'savedata' && <label>{t("Field")}<input required value={properties.value} onChange={event => value(event.target.value)} /></label>}
      {error && <p className="widget-error" role="alert">{t(error)}</p>}
      <div className="widget-actions"><button type="button" className="button small remove-widget" onClick={() => commit('')}>{t("Remove")}</button>
        <button type="button" className="button small" onClick={() => {close(); view.focus();}}>{t("Close")}</button>
        {editable && <button className="button primary small" type="submit">{t("Apply")}</button>}</div>
    </form>
  </div>;
}
