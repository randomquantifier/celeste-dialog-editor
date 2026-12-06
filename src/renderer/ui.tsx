import {diagnostic, t} from './language.ts';
import {AppearanceSettings} from './appearance.tsx';
import type {Appearance} from '../theme.ts';
import type {UiScale} from '../ui-scale.ts';
import {useEffect, useRef, useState} from 'react';
import type {KeyboardEvent, PointerEvent} from 'react';
import type {UiLanguage} from '../i18n.ts';
import type {Preferences, ProjectPaths} from '../shared.ts';
import {defaultShortcuts, effectLabels, effects} from './format.ts';
import type {Shortcuts} from './format.ts';
import type {PreviewContext} from '../core/dialogue.ts';
import type {DiagnosticSettings, TranslationSettings} from '../core/diagnostics.ts';
import {VisualDiagnosticsSettings} from './visual-diagnostics.tsx';
import type {ComponentProps} from 'react';

const icons = {
  app: '◆', preview: '▣', settings: '⚙', save: '↓', search: '⌕', locate: '◎', add: '+',
  folder: '▱', reload: '↻', previous: '‹', next: '›', play: '▶', pause: 'Ⅱ', cursor: '↳', close: '×',
};

export function Icon({name}: {name: keyof typeof icons}) {
  return <span aria-hidden="true" className={'icon icon-' + name}>{icons[name]}</span>;
}

export function cleanError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function Separator({axis, value, onChange}: {axis: 'x' | 'y'; value: number; onChange: (value: number) => void}) {
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = event.currentTarget.parentElement!.getBoundingClientRect();
    onChange(axis === 'x' ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height);
  }

  function key(event: KeyboardEvent) {
    const before = axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const after = axis === 'x' ? 'ArrowRight' : 'ArrowDown';
    if (event.key === before || event.key === after) {
      event.preventDefault();
      onChange(value + (event.key === before ? -0.025 : 0.025));
    }
  }

  return <div className={'separator split-' + axis} role="separator"
    aria-label={t(axis === 'x' ? 'Resize source and preview columns' : 'Resize preview and dialogue list')}
    aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(value * 100)}
    tabIndex={0} onPointerDown={event => {
      event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={move} onDoubleClick={() => onChange(axis === 'x' ? 0.42 : 0.48)} onKeyDown={key} />;
}

export function ReadOnlyDefinition({file, id, line, text, close}: {file: string; id: string; line: number; text: string; close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="settings definition-dialog" aria-labelledby="definition-title"
    onCancel={event => {event.preventDefault(); close();}}>
    <div className="dialog-title"><h2 id="definition-title">{t('Shadowed definition · {id}', {id})}</h2>
      <button type="button" className="icon-button" aria-label={t('Close definition')} onClick={close}><Icon name="close" /></button>
    </div>
    <div className="settings-fields">
      <span>{file} · {t('File line {line} · read-only', {line})}</span>
      <textarea aria-label={t('Read-only dialogue source')} value={text} readOnly spellCheck={false} rows={10} />
    </div>
  </dialog>;
}

export function ProjectSettings({paths, preferences, context, busy, error, dependencyWarnings, discoveryLog, appearance, onAppearance, appearanceError, uiScale, onUiScale, scaleError, uiLocale, onLanguage, languageError, checkPunctuation, onCheckPunctuation, checkSpacing, onCheckSpacing, checkGlyphs, onCheckGlyphs, structural, onStructural, translationLanguages, translations, onTranslations, visualDiagnostics, onClose, onApply}: {
  paths?: ProjectPaths; preferences: Preferences; context: PreviewContext; busy: boolean; error: string;
  dependencyWarnings?: string[]; discoveryLog?: string[];
  appearance: Appearance; onAppearance: (value: Appearance) => void; appearanceError: string;
  uiScale: UiScale; onUiScale: (scale: UiScale) => void; scaleError: string;
  uiLocale: UiLanguage; onLanguage: (language: UiLanguage) => void; languageError: string;
  checkPunctuation: boolean; onCheckPunctuation: (enabled: boolean) => void;
  checkSpacing: boolean; onCheckSpacing: (enabled: boolean) => void;
  checkGlyphs: boolean; onCheckGlyphs: (enabled: boolean) => void;
  structural: Pick<DiagnosticSettings, 'commands' | 'duplicates'>;
  onStructural: (rule: 'commands' | 'duplicates', enabled: boolean) => void;
  translationLanguages: readonly string[];
  translations: TranslationSettings;
  onTranslations: (settings: TranslationSettings) => void;
  visualDiagnostics: ComponentProps<typeof VisualDiagnosticsSettings>;
  onClose: () => void; onApply: (paths: ProjectPaths, context: PreviewContext, shortcuts: Shortcuts) => Promise<void>;
}) {
  const [draft, setDraft] = useState<ProjectPaths>(paths ?? {content: preferences.contentPath ?? preferences.recent[0]?.content ?? '', mod: ''});
  const [names, setNames] = useState(context);
  const [shortcuts, setShortcuts] = useState({...defaultShortcuts, ...preferences.shortcuts});
  const [picking, setPicking] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  async function browseContent() {
    setPicking(true);
    setPickerError('');
    try {
      const path = await window.editor.pickDirectory('content');
      if (path) setDraft(current => ({...current, content: path}));
    } catch (error) {
      setPickerError(cleanError(error));
    } finally {
      setPicking(false);
    }
  }

  async function addResource(kind: 'folder' | 'zip') {
    setPicking(true);
    setPickerError('');
    try {
      const path = await window.editor.pickResource(kind);
      if (path) setDraft(current => ({...current, extras: [...new Set([...(current.extras ?? []), path])]}));
    } catch (error) {setPickerError(cleanError(error));}
    finally {setPicking(false);}
  }

  return <dialog ref={dialog} aria-labelledby="settings-title" className="settings"
    onCancel={event => {event.preventDefault(); if (!busy && !picking) onClose();}}>
    <form onSubmit={event => {event.preventDefault(); void onApply(draft, names, shortcuts);}}>
      <div className="dialog-title"><h2 id="settings-title">{t("Settings")}</h2>
        <button type="button" className="icon-button" aria-label={t("Close settings")} disabled={busy || picking} onClick={onClose}><Icon name="close" /></button>
      </div>
      <div className="settings-fields">
        <label>{t('App language')}
          <select aria-label={t('App language')} id="app-language" value={uiLocale}
            onChange={event => onLanguage(event.target.value === 'zh-CN' ? 'zh-CN' : 'en')}>
            <option value="en" lang="en">English</option>
            <option value="zh-CN" lang="zh-CN">简体中文</option>
          </select>
        </label>
        {languageError && <div className="error-box" role="alert">{t(languageError)}</div>}
        <label><span><input type="checkbox" checked={checkPunctuation}
          onChange={event => onCheckPunctuation(event.target.checked)} /> {t('Warn about full-width punctuation in English dialogue')}</span></label>
        <label><span><input type="checkbox" checked={checkSpacing}
          onChange={event => onCheckSpacing(event.target.checked)} /> {t('Warn about ASCII punctuation spacing in English dialogue')}</span></label>
        <label><span><input type="checkbox" checked={checkGlyphs}
          onChange={event => onCheckGlyphs(event.target.checked)} /> {t('Warn about missing bitmap font glyphs')}</span></label>
        <label><span><input type="checkbox" checked={structural.commands}
          onChange={event => onStructural('commands', event.target.checked)} /> {t('Validate known vanilla dialogue commands')}</span></label>
        <label><span><input type="checkbox" checked={structural.duplicates}
          onChange={event => onStructural('duplicates', event.target.checked)} /> {t('Check for duplicate dialogue IDs')}</span></label>
        {paths && <fieldset>
          <legend>{t('Missing translations')}</legend>
          <label><span><input type="checkbox" checked={translations.enabled} disabled={translationLanguages.length < 2}
            onChange={event => onTranslations({...translations, enabled: event.target.checked})} /> {t('Check authored translation entries')}</span></label>
          {translations.enabled && <>
            <label>{t('Reference language')}
              <select value={translationLanguages.includes(translations.reference) ? translations.reference : ''}
                onChange={event => onTranslations({...translations, reference: event.target.value,
                  targets: translations.targets.filter(file => file !== event.target.value)})}>
                <option value="">{t('Select a reference language')}</option>
                {translationLanguages.map(file => <option key={file} value={file}>{file.replace(/\.txt$/i, '')}</option>)}
              </select>
            </label>
            {translations.reference && <fieldset><legend>{t('Target languages')}</legend>
              {translationLanguages.filter(file => file !== translations.reference).map(file => <label key={file}><span>
                <input type="checkbox" checked={translations.targets.includes(file)} onChange={event => onTranslations({...translations,
                  targets: event.target.checked ? [...translations.targets, file] : translations.targets.filter(target => target !== file)})} /> {file.replace(/\.txt$/i, '')}
              </span></label>)}
            </fieldset>}
          </>}
        </fieldset>}
        <AppearanceSettings appearance={appearance} onChange={onAppearance} saveError={appearanceError}
          uiScale={uiScale} onUiScale={onUiScale} scaleError={scaleError} />
        <fieldset><legend>{t("Folders")}</legend>
          <label>{t("Celeste installation or Content folder")}
            <div className="path-picker"><input value={draft.content} placeholder={t("Choose a Celeste folder")} readOnly />
              <button type="button" className="button" disabled={busy || picking} onClick={() => void browseContent()}>{t("Browse…")}</button></div>
          </label>
        </fieldset>
        {paths && <fieldset className="resource-settings"><legend>{t("Extra read-only resource packs")}</legend>
          {(draft.extras ?? []).map(path => <div key={path}><span title={path}>{path.split(/[\\/]/).at(-1)}</span>
            <button type="button" className="button small" aria-label={t('Remove resource {path}', {path})} disabled={busy || picking}
              onClick={() => setDraft({...draft, extras: draft.extras?.filter(item => item !== path)})}>{t("Remove")}</button></div>)}
          <div><button type="button" className="button small" disabled={busy || picking} onClick={() => void addResource('folder')}>{t("Add folder…")}</button>
            <button type="button" className="button small" disabled={busy || picking} onClick={() => void addResource('zip')}>{t("Add ZIP…")}</button></div>
        </fieldset>}
        {Boolean(dependencyWarnings?.length) && <details className="resource-settings"><summary>{t('Project dependency warnings ({count})', {count: dependencyWarnings!.length})}</summary>
          <ul>{dependencyWarnings!.map(warning => <li key={warning}>{diagnostic(warning)}</li>)}</ul>
        </details>}
        {Boolean(discoveryLog?.length) && <details className="resource-settings"><summary>{t('Installed mod discovery log ({count})', {count: discoveryLog!.length})}</summary>
          <ul>{discoveryLog!.map(issue => <li key={issue}>{diagnostic(issue)}</li>)}</ul>
        </details>}
        <fieldset><legend>{t("Preview names")}</legend>
          <label>{t("Player name")} <input placeholder="Madeline" maxLength={200} value={names.playerName ?? ''}
            onChange={event => setNames({...names, playerName: event.target.value})} /></label>
          <label>{t("Theo’s sister")} <input placeholder="Alex" maxLength={200} value={names.theoSisterName ?? ''}
            onChange={event => setNames({...names, theoSisterName: event.target.value})} /></label>
          <label>{t("Theo’s sister’s alternate name")} <input placeholder="Maddy" maxLength={200} value={names.theoSisterAlternateName ?? ''}
            onChange={event => setNames({...names, theoSisterAlternateName: event.target.value})} /></label>
        </fieldset>
        <details className="shortcut-settings"><summary>{t("Formatting shortcuts")}</summary>
          <p>{t('Use CodeMirror key names. Mod means Command on Mac and Ctrl elsewhere. Clear a field to disable it.')}</p>
          <div>{effects.map(effect => <label key={effect}>{t(effectLabels[effect])}
            <input value={shortcuts[effect] ?? ''} maxLength={40} spellCheck={false} placeholder={t("Disabled")}
              onChange={event => setShortcuts({...shortcuts, [effect]: event.target.value})} />
          </label>)}</div>
          <button type="button" className="button small" onClick={() => setShortcuts(defaultShortcuts)}>{t("Restore defaults")}</button>
        </details>
        <VisualDiagnosticsSettings {...visualDiagnostics} />
        {(pickerError || error) && <div role="alert" className="error-box">{diagnostic(pickerError || error)}</div>}
      </div>
      <div className="dialog-actions"><button type="button" className="button" disabled={busy || picking} onClick={onClose}>{t("Cancel")}</button>
        <button className="button primary" disabled={busy || picking}>{t(busy ? 'Opening…' : 'Apply')}</button></div>
    </form>
  </dialog>;
}
