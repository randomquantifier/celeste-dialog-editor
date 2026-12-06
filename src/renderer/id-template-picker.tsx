import {useEffect, useId, useRef, useState} from 'react';
import type {IdTemplateSuggestions} from '../shared.ts';
import {customTemplates, inputLabels, mapSID, workflows, type TemplateInputs} from '../core/id-templates.ts';

type Props = {
  t: (label: string) => string;
  suggestions?: IdTemplateSuggestions;
  onUse?: (id: string) => void;
};

export function IdTemplatePicker({t, suggestions, onUse}: Props) {
  const [open, setOpen] = useState(false);
  const [workflow, setWorkflow] = useState(0);
  const [selected, setSelected] = useState<Record<number, number>>({});
  const [custom, setCustom] = useState(false);
  const [inputs, setInputs] = useState<TemplateInputs>({side: 'A'});
  const [copyStatus, setCopyStatus] = useState('');
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const templates = custom ? customTemplates : workflows[workflow].templates;
  const selection = custom ? -1 : workflow;
  const index = selected[selection] ?? 0;
  const template = templates[index];
  const id = template.generate(inputs);
  const collabList = title + '-collab';
  const mapList = title + '-maps';
  const suggestsMaps = template.fields.some(field => ['map', 'lobby', 'gym'].includes(field));

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  function close() {
    setOpen(false);
    requestAnimationFrame(() => button.current?.focus());
  }

  return <>
    <button ref={button} type="button" className="button small" onClick={() => {
      setCopyStatus('');
      setOpen(true);
    }}>{t('ID Templates')}</button>
    {open && <dialog ref={dialog} className="settings command-picker id-template-picker" aria-labelledby={title}
      onCancel={event => {event.preventDefault(); close();}}>
      <h2 id={title}>{t('Dialogue ID Templates')}</h2>
      <div className="id-template-fields">
        <label>{t('Workflow')}
          <select value={workflow} onChange={event => {setCopyStatus(''); setWorkflow(Number(event.target.value));}}>
            {workflows.map(({label}, index) => <option key={label} value={index}>{t(label)}</option>)}
          </select>
        </label>
        <label>{t('Naming')}
          <select value={custom ? 'custom' : 'runtime'} onChange={event => {
            setCopyStatus('');
            setCustom(event.target.value === 'custom');
          }}>
            <option value="runtime">{t('Runtime lookup')}</option>
            <option value="custom">{t('Custom authoring convention')}</option>
          </select>
        </label>
        <label>{t('Template')}
          <select value={index} onChange={event => {
            setCopyStatus('');
            const next = Number(event.target.value);
            setSelected(previous => ({...previous, [selection]: next}));
          }}>
            {templates.map(({label}, index) => <option key={label} value={index}>{t(label)}</option>)}
          </select>
        </label>
        {template.fields.map(field => <label key={field}>{t(inputLabels[field])}
          {field === 'side' ? <select value={inputs.side} onChange={event => {
            setCopyStatus('');
            setInputs({...inputs, side: event.target.value});
          }}>
            {['A', 'B', 'C'].map(side => <option key={side}>{side}</option>)}
          </select> : <input value={inputs[field] ?? ''} spellCheck={false} onChange={event => {
            setCopyStatus('');
            setInputs({...inputs, [field]: event.target.value});
          }} list={field === 'collab' && suggestions?.collabId ? collabList :
            ['map', 'lobby', 'gym'].includes(field) && suggestions?.mapPaths.length ? mapList : undefined} />}
        </label>)}
      </div>
      {suggestsMaps && !!suggestions?.mapPaths.length && <datalist id={mapList}>
        {suggestions.mapPaths.map(path => <option key={path} value={mapSID(path)} />)}
      </datalist>}
      {template.fields.some(field => field === 'collab') && suggestions?.collabId && <datalist id={collabList}>
        <option value={suggestions.collabId} />
      </datalist>}
      {template.sideOverride && <p>{t('Requires CollabUtils2 1.13.7 or later and the corresponding base key without a side suffix.')}</p>}
      <label className="id-template-preview">{t('Generated ID')}
        <input readOnly value={id} placeholder={t('Fill in the required inputs')} onFocus={event => event.currentTarget.select()} />
      </label>
      <div className="id-template-actions">
        <span role="status">{copyStatus}</span>
        <button type="button" className="button" onClick={close}>{t('Cancel')}</button>
        <button type="button" className="button" disabled={!id} onClick={async () => {
          try {
            await navigator.clipboard.writeText(id);
            setCopyStatus(t('ID copied'));
          } catch {
            setCopyStatus(t('Select and copy the generated ID.'));
          }
        }}>{t('Copy ID')}</button>
        <button type="button" className="button primary" disabled={!id || !onUse} onClick={() => {
          setOpen(false);
          onUse?.(id);
        }}>{t('Use ID')}</button>
      </div>
    </dialog>}
  </>;
}
