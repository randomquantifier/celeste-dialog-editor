import {useEffect, useMemo, useRef, useState} from 'react';
import type {Language, PreviewContext} from '../core/dialogue.ts';
import type {ProjectInfo} from '../shared.ts';
import {CommandIcon} from './command-icons.tsx';
import {diagnostic, t} from './language.ts';
import {createProjectPreview} from './preview.tsx';
import type {ReferenceEntry} from './session.ts';
import {cleanError, Icon} from './ui.tsx';
import {useVirtualRows} from './virtual-rows.ts';
import {commandSource} from './widgets.ts';

export type ReferenceLibrary = {project: ProjectInfo; context: PreviewContext;
  load(): {language: Language; entries: ReferenceEntry[]}};

export function ReferencePicker({library, initial = '', original, close, apply, remove}: {
  library?: ReferenceLibrary; initial?: string; original?: string; close: () => void; apply: (source: string) => void; remove?: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [focusIndex, setFocusIndex] = useState<number>();
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');
  const [selected, setSelected] = useState(initial);
  const [hovered, setHovered] = useState('');
  const [engine, setEngine] = useState<ReturnType<typeof createProjectPreview>>();
  const [assetError, setAssetError] = useState('');
  const [preview, setPreview] = useState<{id: string; error: string}>();
  const catalog = useMemo(() => library?.load(), [library]);
  const entries = catalog?.entries ?? [];
  const sources = useMemo(() => new Map(entries.map(item => [item.sourceId, item.label])), [entries]);
  const search = query.trim().toLowerCase();
  const visible = useMemo(() => entries.filter(item => (!source || source === item.sourceId) && item.id.toLowerCase().includes(search)),
    [entries, source, search]);
  const list = useVirtualRows(visible.length);

  useEffect(() => {
    if (focusIndex === undefined) return;
    list.scrollTo(focusIndex);
    const target = list.ref.current?.querySelector<HTMLButtonElement>('[data-reference-index="' + focusIndex + '"]');
    if (!target) return;
    target.focus({preventScroll: true});
    setFocusIndex(undefined);
  }, [focusIndex, list.first, list.last]);
  const chosen = visible.find(item => item.id.toLowerCase() === selected.toLowerCase());
  const exact = visible.find(item => item.id.toLowerCase() === search);
  const value = chosen?.id ?? exact?.id ?? (!visible.length && !source ? query.trim() || initial : '');
  // Applying an untouched unresolved reference must preserve its exact spelling.
  const command = original && !query && !source && selected === initial
    ? original : commandSource({kind: 'reference', value}, original);
  const target = hovered || chosen?.id || exact?.id;
  const project = library?.project;
  const [previewRequested, setPreviewRequested] = useState(Boolean(initial));
  useEffect(() => {if (target) setPreviewRequested(true);}, [target]);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLInputElement>('input[type="search"]')?.focus({preventScroll: true});
    if (initial) {
      const index = entries.findIndex(item => item.id.toLowerCase() === initial.toLowerCase());
      if (index >= 0) list.scrollTo(index);
    }
    return () => element.close();
  }, []);

  useEffect(() => {
    if (!previewRequested || !project || !canvas.current) return;
    const next = createProjectPreview(canvas.current, project);
    let disposed = false;
    void next.loadAssets(project.manifest).then(() => {
      if (!disposed) setEngine(next);
    }, error => {if (!disposed) setAssetError(cleanError(error));});
    return () => {disposed = true; next.cancelUpdate();};
  }, [project, previewRequested]);

  useEffect(() => {
    if (!engine || !catalog || !target) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      void engine.updateDialogue(catalog.language, target, library?.context).then(update => {
        if (disposed || !update) return;
        engine.seek({page: 0, time: update.score.pages[0].end + 0.125}, 0);
        engine.render(0);
        setPreview({id: target, error: ''});
      }, error => {if (!disposed) setPreview({id: target, error: cleanError(error)});});
    }, 85);
    return () => {disposed = true; clearTimeout(timer); engine.cancelUpdate();};
  }, [catalog, engine, library?.context, target]);

  function filterResults(update: () => void) {
    update();
    setSelected('');
    setHovered('');
    setFocusIndex(undefined);
    if (list.ref.current) list.ref.current.scrollTop = 0;
  }

  function choose(id: string) {
    const raw = commandSource({kind: 'reference', value: id}, original);
    if (raw) apply(raw);
  }

  const previewError = assetError || (preview?.id === target ? preview?.error : '');
  const drawn = Boolean(target && preview && !preview.error && !assetError);
  return <dialog ref={dialog} className="settings command-picker reference-picker" aria-label={t('Dialogue reference')}
    onCancel={event => {event.preventDefault(); close();}}>
    <form onSubmit={event => {event.preventDefault(); if (command) apply(command);}}>
      <div className="dialog-title"><h2 className="command-heading"><CommandIcon name="reference" />{t('Dialogue reference')}</h2>
        <button type="button" className="icon-button" aria-label={t('Close picker')} onClick={close}><Icon name="close" /></button>
      </div>
      <div className="reference-filters">
        <label>{t('Dialogue ID')}<input type="search" autoFocus spellCheck={false} value={query} placeholder={t('Search IDs…')}
          onChange={event => filterResults(() => setQuery(event.target.value))}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' && !event.nativeEvent.isComposing) {
              if (visible.length) setFocusIndex(0);
              event.preventDefault();
            }
          }} /></label>
        <label>{t('Resource source')}<select value={source} onChange={event => filterResults(() => setSource(event.target.value))}>
          <option value="">{t('All sources')}</option>
          {[...sources].sort(([, a], [, b]) => a.localeCompare(b)).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
      </div>
      <div className="reference-results" ref={list.ref} onScroll={list.onScroll} onPointerLeave={() => setHovered('')} aria-label={t('Matching dialogue IDs')}>
        <div style={{paddingTop: list.before, paddingBottom: list.after}}>
        {visible.slice(list.first, list.last).map((item, offset) => <button type="button" className="entry reference-result" key={item.id}
          data-reference-index={list.first + offset}
          aria-pressed={item === chosen} data-reference-id={item.id} onPointerEnter={() => setHovered(item.id)} onPointerMove={() => setHovered(item.id)}
          onFocus={() => setHovered(item.id)} onBlur={() => setHovered('')}
          onClick={() => setSelected(item.id)} onDoubleClick={() => choose(item.id)}
          onKeyDown={event => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            const next = list.first + offset + (event.key === 'ArrowUp' ? -1 : 1);
            if (next >= 0 && next < visible.length) setFocusIndex(next);
            else if (next < 0) dialog.current?.querySelector('input')?.focus();
            event.preventDefault();
          }}>
          <span className="entry-name" title={item.id}>{item.id}</span><span className="reference-source" title={item.label}>{item.label}</span>
        </button>)}
        </div>
        {!visible.length && <p className="reference-empty">{t('No matching IDs')}</p>}
      </div>
      <div className="reference-preview">
        <div className="reference-caption">{t('Static preview')}{drawn && <span title={preview?.id}>{preview?.id}</span>}</div>
        <div className="reference-stage">
          <canvas ref={canvas} width={1800} height={400} aria-label={t('Reference preview')} hidden={!drawn} />
          {(!drawn || previewError) && <span>{previewError ? diagnostic(previewError) : target
            ? t('Preparing preview…') : t('Hover over a dialogue ID to preview it.')}</span>}
        </div>
      </div>
      <div className="dialog-actions">
        {remove && <button type="button" className="button remove-widget" onClick={remove}>{t('Remove')}</button>}
        <button type="button" className="button" onClick={close}>{t('Cancel')}</button>
        <button type="submit" className="button primary" disabled={!command}>{t(remove ? 'Apply' : 'Insert')}</button>
      </div>
    </form>
  </dialog>;
}
