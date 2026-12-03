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

export function RenameMenu({x, y, rename, close}: {x: number; y: number; rename(): void; close(restoreFocus: boolean): void}) {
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
    style={{left: Math.max(4, Math.min(x, innerWidth - 142)), top: Math.max(4, Math.min(y, innerHeight - 44))}}
    onKeyDown={event => {if (event.key === 'Escape') {event.stopPropagation(); close(true);}}}>
    <button ref={button} type="button" role="menuitem" onClick={rename}>{t('Rename')}</button>
  </div>;
}
