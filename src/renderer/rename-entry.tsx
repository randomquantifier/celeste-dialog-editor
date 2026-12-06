import {useLayoutEffect, useRef} from 'react';
import {t} from './language.ts';

export type RenameReview = {eligible: number; elsewhere: number};

export function RenameEntry({name, allLanguages, localization, review, updateReferences, error, busy, setName,
  setAllLanguages, setUpdateReferences, save, cancel}: {
  name: string; allLanguages: boolean; localization: boolean; review?: RenameReview;
  updateReferences: boolean; error: string; busy: boolean; setName(value: string): void;
  setAllLanguages(value: boolean): void; setUpdateReferences(value: boolean): void; save(): void; cancel(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return <form className="entry-rename" onSubmit={event => {event.preventDefault(); save();}} onKeyDown={event => {
    if (event.nativeEvent.isComposing) {
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      if (!busy) save();
    }
  }}>
    <div className="entry-rename-input">
      <input ref={input} aria-label={t('Rename dialogue ID')} value={name} readOnly={busy}
        onChange={event => setName(event.target.value)} spellCheck={false} aria-invalid={!!error} />
      <button className="button small primary" type="submit" disabled={busy}>{t(busy ? 'Checking…' : 'Save')}</button>
      <button className="button small" type="button" onClick={cancel}>{t('Cancel')}</button>
    </div>
    {localization && <label><input type="checkbox" checked={allLanguages} disabled={busy}
      onChange={event => setAllLanguages(event.target.checked)} /> {t('Rename in all mod languages')}</label>}
    {!!review?.eligible && <label><input type="checkbox" checked={updateReferences}
      onChange={event => setUpdateReferences(event.target.checked)} />
      {t(review.eligible === 1 ? 'Update 1 dialogue reference' : 'Update {count} dialogue references', {count: review.eligible})}
    </label>}
    {!!review?.elsewhere && <p>{t(review.elsewhere === 1 ? '1 reference in another language file will be kept.'
      : '{count} references in other language files will be kept.', {count: review.elsewhere})}</p>}
    {error && <p role="alert" className="entry-rename-error">{error}</p>}
  </form>;
}

export function EntryMenu({x, y, count, rename, remove, close}: {
  x: number; y: number; count: number; rename?: () => void; remove: () => void; close(restoreFocus: boolean): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    button.current?.focus();
    function outside(event: PointerEvent) {
      if (!button.current?.parentElement?.contains(event.target as Node)) close(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [close]);
  return <div className="entry-context-menu" role="menu" aria-label={t('Dialogue ID actions')}
    style={{left: `clamp(4px, ${x}px, calc(100vw - 190px))`, top: `clamp(4px, ${y}px, calc(100vh - 92px))`}}
    onKeyDown={event => {
      if (event.key === 'Escape') {event.stopPropagation(); close(true);}
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = event.target === button.current ? button.current?.nextElementSibling : button.current;
        if (next instanceof HTMLButtonElement) next.focus();
      }
    }}>
    {count > 1 && <span className="entry-menu-count">{t('{count} IDs selected', {count})}</span>}
    {rename && <button ref={button} type="button" role="menuitem" onClick={rename}>{t('Rename')}</button>}
    <button ref={rename ? undefined : button} type="button" role="menuitem" onClick={remove}>{t('Delete')}</button>
  </div>;
}

export function DeleteEntries({language, count, skipped, inherited, cancel, confirm}: {
  language: string; count: number; skipped: number; inherited: number; cancel(): void; confirm(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="settings delete-entries" aria-labelledby="delete-entries-title"
    onCancel={event => {event.preventDefault(); cancel();}}>
    <div className="dialog-title"><h2 id="delete-entries-title">{t('Delete dialogue IDs')}</h2></div>
    <div className="settings-fields">
      <span>{t(count === 1 ? 'Delete 1 authored entry from {language}?' : 'Delete {count} authored entries from {language}?', {count, language})}</span>
      {!!skipped && <span>{t('{count} selected IDs have no authored entry in this language and will be kept.', {count: skipped})}</span>}
      {!!inherited && <span>{t('Inherited dialogue may become active for {count} IDs.', {count: inherited})}</span>}
      <span>{t('Dialogue references will be kept. Save to write the deletion to disk.')}</span>
    </div>
    <div className="dialog-actions">
      <button type="button" autoFocus className="button" onClick={cancel}>{t('Cancel')}</button>
      <button type="button" className="button" onClick={confirm}>{t('Delete')}</button>
    </div>
  </dialog>;
}
