import {useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import type {FontAssetStamp, FontDownloadStatus, FontGenerationStatus, FontInstallReview, FontPreset, FontPresetId,
  FontSourcesBridge, LocalOutline, ProjectInfo} from '../shared.ts';
import {createPreview} from '../core/engine.ts';
import type {BitmapFontTarget, GlyphCoverage} from '../core/glyphs.ts';
import {fontScopes, maxFontCharacters, scanFontCharacters} from './font-scan.ts';
import type {FontScope} from './font-scan.ts';
import {diagnostic, interfaceLanguage, t} from './language.ts';
import type {LanguageSession} from './session.ts';
import {cleanError} from './ui.tsx';
import {FontStagePreview} from './font-stage-preview.tsx';

const noSubscribe = () => () => {};
const noSnapshot = () => undefined;
const sampleSize = 40;
const presetLabels = {
  'simplified-chinese': 'Simplified Chinese', japanese: 'Japanese', korean: 'Korean', russian: 'Russian',
} as const;
const phaseLabels = {
  measure: 'Measuring glyphs…', kerning: 'Measuring spacing…', rasterize: 'Generating glyphs…',
  pack: 'Packing font pages…', encode: 'Encoding font pages…',
} as const;
type Loaded = {engine: ReturnType<typeof createPreview>; assets: Map<string, FontAssetStamp>};
type Effective = {loaded: Loaded; face: string; size: number; coverage?: GlyphCoverage; preset?: FontPresetId};
type Scan = Awaited<ReturnType<typeof scanFontCharacters>>;
type Job = {id?: string; input: object};
type Mode = 'supplement' | 'standalone';

function wait(milliseconds: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) { resolve(); return; }
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done, {once: true});
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

function activeDownload(status?: FontDownloadStatus | null) {
  return status?.state === 'checking' || status?.state === 'downloading' ||
    status?.state === 'verifying' || status?.state === 'cancelling';
}

function CharacterSummary({characters, missing = false}: {characters: string[]; missing?: boolean}) {
  const count = characters.length;
  const sample = characters.slice(0, sampleSize).map(character => character === ' ' || character === '\u00a0' ? '␣' : character);
  return <div className="font-character-summary">
    <span>{t(missing ? '{count} missing characters' : '{count} characters', {count})}</span>
    {count > 0 && <code>{sample.join(' ')}{count > sampleSize && <> · {t('+{count} more', {count: count - sampleSize})}</>}</code>}
  </div>;
}

function DownloadControl({bridge, preset, ready}: {
  bridge: FontSourcesBridge; preset: FontPreset; ready(id: FontPresetId): void;
}) {
  const [status, setStatus] = useState<FontDownloadStatus | null>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const transfer = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function follow() {
      try {
        while (!controller.signal.aborted) {
          const current = await bridge.downloadStatus(preset.id);
          if (controller.signal.aborted) return;
          setStatus(current);
          if (activeDownload(current)) transfer.current = true;
          if (current?.state === 'ready' && transfer.current) {
            transfer.current = false;
            ready(preset.id);
          }
          // Keep polling while mounted so a transfer survives a closed dialog and can be resumed here.
          await wait(activeDownload(current) ? 125 : 550, controller.signal);
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(cleanError(failure));
      }
    }
    void follow();
    return () => controller.abort();
  }, [bridge, preset.id, ready]);

  async function act(cancel: boolean) {
    setPending(true);
    setError('');
    try {
      const next = await (cancel ? bridge.cancelDownload(preset.id) : bridge.startDownload(preset.id));
      if (!cancel) transfer.current = true;
      setStatus(next);
    } catch (failure) {
      setError(cleanError(failure));
    } finally {
      setPending(false);
    }
  }

  const downloading = activeDownload(status);
  const installed = preset.status === 'ready';
  const again = preset.status === 'invalidCache' || status?.state === 'failed' || status?.state === 'cancelled' || !!error;
  return <div className="font-download">
    {installed && !downloading ? <span role="status">{t('Ready offline')}</span> : downloading
      ? <>
        <span role="status">{status?.state === 'verifying' ? t('Verifying font…')
          : status?.state === 'cancelling' ? t('Cancelling download…') : t('Downloading font…')}</span>
        <progress aria-label={t('Font download progress')} max={status?.state === 'downloading' ? status.total : undefined}
          value={status?.state === 'downloading' ? status.received : undefined} />
        <button type="button" className="button small" disabled={pending || status?.state === 'cancelling'}
          onClick={() => void act(true)}>{t('Cancel download')}</button>
      </>
      : <>
        {again && <span role="status">{t(status?.state === 'cancelled' ? 'Download cancelled.' : 'Download the font again.')}</span>}
        <button type="button" className="button small" disabled={pending}
          onClick={() => void act(false)}>{t(again ? 'Retry download' : 'Download font')}</button>
      </>}
    {(error || status?.state === 'failed') && <span className="font-inline-error" role="alert">
      {t('Could not download the font.')} <span title={error || (status?.state === 'failed' ? status.message : '')}>{t('Check your connection and retry.')}</span>
    </span>}
  </div>;
}

function useBitmapSources(project: ProjectInfo, bridge: FontSourcesBridge) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const assets = new Map<string, FontAssetStamp>();
    const engine = createPreview(document.createElement('canvas'), async route => {
      const response = await bridge.readAsset(project.id, route);
      assets.set(route, {route, digest: response?.digest ?? null});
      return response ? new Blob([Uint8Array.from(response.bytes)]) : undefined;
    });
    void engine.loadAssets(project.manifest, true).then(() => {
      if (active) setLoaded({engine, assets});
    }, failure => {if (active) setError(cleanError(failure));});
    return () => {active = false;};
  }, [project, bridge]);
  return {loaded, error};
}

export function FontGenerator({project, bridge, session, filename, entry, close, installed}: {
  project: ProjectInfo; bridge: FontSourcesBridge; session?: LanguageSession; filename: string; entry: string; close(): void;
  installed(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const [mode, setMode] = useState<Mode>('supplement');
  const standalone = mode === 'standalone';
  const [scope, setScope] = useState<FontScope>('language');
  const [manual, setManual] = useState('');
  const [catalog, setCatalog] = useState<FontPreset[]>();
  const [catalogError, setCatalogError] = useState('');
  const [choice, setChoice] = useState<'custom' | FontPresetId>();
  const [local, setLocal] = useState<LocalOutline>();
  const [faceIndex, setFaceIndex] = useState(0);
  const [name, setName] = useState('');
  const [size, setSize] = useState('64');
  const [picking, setPicking] = useState(false);
  const [localError, setLocalError] = useState('');
  const snapshot = useSyncExternalStore(session?.subscribe ?? noSubscribe, session?.snapshot ?? noSnapshot);
  const authoredRevision = session?.revision;
  const resourceRevision = session?.resourceRevision;
  const language = useMemo(() => {
    try {return snapshot && session?.language(snapshot);}
    catch {return undefined;}
  }, [snapshot, session, resourceRevision]);
  const {loaded, error: assetsError} = useBitmapSources(project, bridge);
  const [effective, setEffective] = useState<Effective>();
  const languageFace = language?.face;
  const languageSize = language?.size;
  useEffect(() => {
    if (!loaded || standalone || !languageFace || languageSize === undefined) return;
    let active = true;
    void (async () => {
      const language = {face: languageFace, size: languageSize};
      try {
        const coverage = await loaded.engine.glyphCoverage(language);
        const preset = coverage?.target ? await bridge.presetForTarget(coverage.target) : null;
        if (active) setEffective({loaded, ...language, coverage, preset: preset ?? undefined});
      } catch {
        if (active) setEffective({loaded, ...language});
      }
    })();
    return () => {active = false;};
  }, [loaded, bridge, standalone, languageFace, languageSize]);
  const current = effective?.loaded === loaded && effective?.face === languageFace && effective?.size === languageSize ? effective : undefined;
  const target = current?.coverage?.target;
  const selected = standalone ? 'custom' : choice === 'custom' ? choice : current?.preset ?? 'custom';
  const selectedPreset = catalog?.find(item => item.id === selected);
  const showPreset = selected !== 'custom';
  const [catalogAttempt, retryCatalog] = useState(0);
  useEffect(() => {
    let active = true;
    void bridge.listPresets().then(presets => {
      if (active) {setCatalog(presets); setCatalogError('');}
    }, failure => {if (active) setCatalogError(cleanError(failure));});
    return () => {active = false;};
  }, [bridge, catalogAttempt]);
  const cacheReady = useMemo(() => (id: FontPresetId) => setCatalog(previous =>
    previous?.some(preset => preset.id === id && preset.status !== 'ready')
      ? previous.map(preset => preset.id === id ? {...preset, status: 'ready'} : preset) : previous), []);

  // A finished scan belongs to exactly one editor snapshot and character scope.
  const scanInput = useMemo(() => ({scope, document: snapshot, language, id: scope === 'entry' ? entry : '',
    manual: scope === 'manual' ? manual : '', coverage: standalone ? undefined : current?.coverage, standalone,
    emoji: loaded?.engine.hasEmoji ?? (() => false)}),
    [scope, snapshot, language, scope === 'entry' ? entry : '', scope === 'manual' ? manual : '',
      standalone, standalone ? undefined : current?.coverage, loaded]);
  const [scanned, setScanned] = useState<{input: typeof scanInput; result: Scan} | {input: typeof scanInput; error: string}>();
  const scanEnabled = !!loaded && (standalone || !!current?.coverage) &&
    (scope === 'manual' || !!language && !!snapshot && (scope !== 'entry' || !!entry));
  useEffect(() => {
    if (!scanEnabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void scanFontCharacters({...scanInput, signal: controller.signal}).then(result => {
        if (!controller.signal.aborted) setScanned({input: scanInput, result});
      }, failure => {
        if (!controller.signal.aborted) setScanned({input: scanInput, error: cleanError(failure)});
      });
    }, scope === 'manual' ? 90 : 0);
    return () => {clearTimeout(timer); controller.abort();};
  }, [scanInput, scanEnabled, scope]);
  const scannedCurrent = scanEnabled && scanned?.input === scanInput ? scanned : undefined;
  const scan = scannedCurrent && 'result' in scannedCurrent ? scannedCurrent.result : undefined;
  const fontSize = Number(size);
  const validName = !!name.trim() && name.trim() === name && new TextEncoder().encode(name).length <= 100 &&
    !/[,/:\\\p{Cc}]/u.test(name);
  const duplicateName = standalone && loaded?.engine.fontSources().some(font => font.face.toLowerCase() === name.trim().toLowerCase());
  const validSize = fontSize >= 1 && fontSize <= 256;
  const canGenerate = !!scan?.characters.length && !scan.limit && (standalone ? validName && validSize && !duplicateName : !!target) &&
    (showPreset ? selectedPreset?.status === 'ready' : !!local);
  const generationInput = useMemo(() => ({scan, project, filename, authoredRevision, resourceRevision, target, selected,
    local, faceIndex, name, fontSize}), [scan, project, filename, authoredRevision, resourceRevision, target,
    selected, local, faceIndex, name, fontSize]);
  const running = useRef<Job>(undefined);
  const [generation, setGeneration] = useState<{input: object; status: FontGenerationStatus; id?: string}>();
  const [cancelled, setCancelled] = useState(false);
  const [operation, setOperation] = useState<'zip' | 'review' | 'install'>();
  const [output, setOutput] = useState<{id: string; message: string; error?: boolean}>();
  const [review, setReview] = useState<{id: string; plan: FontInstallReview}>();
  const discard = useMemo(() => () => {
    const previous = running.current;
    running.current = undefined;
    if (previous?.id) void bridge.discardGeneration(previous.id).catch(() => {});
  }, [bridge]);
  useLayoutEffect(() => {
    setCancelled(false);
    return discard;
  }, [generationInput, discard]);
  const result = generation?.input === generationInput ? generation.status : undefined;
  const stageId = result?.state === 'completed' && result.generated ? generation?.id : undefined;
  const confirmation = stageId && review?.id === stageId ? review.plan : undefined;
  const generating = result?.state === 'generating';

  async function exportZip(id: string) {
    setOperation('zip');
    setOutput(undefined);
    try {
      if (await bridge.exportZip(id)) setOutput({id, message: 'Font ZIP exported.'});
    } catch (failure) {
      setOutput({id, message: cleanError(failure), error: true});
    } finally {setOperation(undefined);}
  }

  async function reviewInstall(id: string) {
    setOperation('review');
    setOutput(undefined);
    try {setReview({id, plan: await bridge.reviewInstall(id)});}
    catch (failure) {setOutput({id, message: cleanError(failure), error: true});}
    finally {setOperation(undefined);}
  }

  async function install(id: string, token: string) {
    setOperation('install');
    setOutput(undefined);
    try {
      await bridge.install(id, token);
      installed();
    } catch (failure) {
      setReview(undefined);
      setOutput({id, message: cleanError(failure), error: true});
    } finally {setOperation(undefined);}
  }

  async function pickLocal() {
    setLocalError('');
    setPicking(true);
    try {
      const outline = await bridge.pickLocal();
      if (outline) {
        setLocal(outline);
        setFaceIndex(outline.faces[0].index);
        setName(previous => previous || outline.faces[0].family);
      }
    } catch (failure) {setLocalError(cleanError(failure));}
    finally {setPicking(false);}
  }

  async function generate() {
    if (!canGenerate || !scan || !loaded || (!standalone && !target)) return;
    discard();
    setCancelled(false);
    const job: Job = {input: generationInput};
    running.current = job;
    setGeneration({input: job.input, status: {state: 'generating', progress: null}});
    const isCurrent = () => running.current === job && session?.snapshot() === snapshot &&
      session?.resourceRevision === resourceRevision && session?.revision === authoredRevision;
    try {
      job.id = await bridge.generate({
        project: project.id,
        language: filename && authoredRevision && resourceRevision
          ? {filename, revision: authoredRevision, resourceRevision} : undefined,
        assets: [...loaded.assets.values()],
        mode: standalone ? {kind: 'standalone', name, logicalSize: fontSize} : {kind: 'supplement', target: target as BitmapFontTarget},
        outline: selected === 'custom' ? {kind: 'local', id: local!.id, faceIndex} : {kind: 'preset', id: selected},
        characters: scan.characters, covered: scan.covered, kerningPairs: scan.kerningPairs,
      });
      if (!isCurrent()) {await bridge.discardGeneration(job.id); return;}
      while (isCurrent()) {
        const status = await bridge.generationStatus(job.id);
        if (!isCurrent()) break;
        if (!status) throw new Error('The font generation result expired.');
        setGeneration({input: job.input, status, id: job.id});
        if (status.state !== 'generating') return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      await bridge.discardGeneration(job.id);
    } catch (failure) {
      if (isCurrent()) {
        setGeneration({input: job.input, status: {state: 'failed', message: cleanError(failure)}});
        if (selected !== 'custom') retryCatalog(attempt => attempt + 1);
      }
    }
  }

  return <dialog ref={dialog} className="settings font-generator" aria-labelledby="font-generator-title"
    onCancel={event => {event.preventDefault(); if (!operation) confirmation ? setReview(undefined) : close();}}>
    <form onSubmit={event => {event.preventDefault(); if (!generating && !operation && !confirmation) void generate();}}>
      <div className="dialog-title"><h2 id="font-generator-title">{t('Font Generator')}</h2>
        <button type="button" className="button small" aria-label={t('Close')} disabled={!!operation} onClick={close}>×</button>
      </div>
      <div className="settings-fields">
        <div className="font-generation-fields" inert={!!operation}>
        <label>{t('Mode')}
          <select value={mode} onChange={event => setMode(event.target.value as Mode)}>
            <option value="supplement">{t('Supplement Current Font')}</option>
            <option value="standalone">{t('Create a New Font')}</option>
          </select>
        </label>
        {!standalone && <label>{t('Font')}
          <select value={selected} onChange={event => setChoice(event.target.value as 'custom' | FontPresetId)}>
            {Object.entries(presetLabels).map(([id, label]) =>
              <option key={id} value={id} disabled={id !== current?.preset}>{t(label)}</option>)}
            <option value="custom">{t('Custom Font')}</option>
          </select>
        </label>}
        {!standalone && current && target && !current.preset &&
          <span className="font-note">{t('This bitmap font has no matching downloadable preset. Choose a local outline.')}</span>}
        {showPreset && (selectedPreset
          ? <DownloadControl key={selectedPreset.id} preset={selectedPreset} bridge={bridge} ready={cacheReady} />
          : catalogError ? <div role="alert" className="font-inline-error" title={catalogError}>{t('Could not load font presets.')} <button
            className="button small" type="button" onClick={() => {setCatalogError(''); retryCatalog(attempt => attempt + 1);}}>{t('Retry')}</button></div>
            : <span role="status">{t('Checking font downloads…')}</span>)}
        {!showPreset && (standalone || !!current || !language) && <>
          <div className="font-local">
            <button className="button small" type="button" disabled={picking} onClick={() => void pickLocal()}>{t('Choose Outline Font…')}</button>
            {local && <span title={local.name}>{local.name}</span>}
          </div>
          {localError && <span className="font-inline-error" role="alert" title={localError}>{t('Could not open the outline font.')}</span>}
          {local && local.faces.length > 1 && <label>{t('Collection Face')}
            <select value={faceIndex} onChange={event => setFaceIndex(Number(event.target.value))}>
              {local.faces.map(face => <option key={face.index} value={face.index}>{[face.family, face.style].filter(Boolean).join(' · ')}</option>)}
            </select>
          </label>}
        </>}
        {standalone && <div className="font-name-size">
          <label>{t('Font Name')}<input value={name} maxLength={100} onChange={event => setName(event.target.value)} /></label>
          <label>{t('Logical Font Size')}<input type="number" min="1" max="256" step="1" value={size} onChange={event => setSize(event.target.value)} /></label>
          {duplicateName && <span className="font-inline-error" role="alert">{t('A mounted bitmap font already uses this name.')}</span>}
        </div>}
        <label>{interfaceLanguage() === 'zh-CN' ? t('Generation Scope') : t('Scope')}
          <select value={scope} onChange={event => setScope(event.target.value as FontScope)}>
            {Object.entries(fontScopes).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
          </select>
        </label>
        {scope === 'manual' && <label>{t('Characters')}<textarea rows={3} value={manual} maxLength={65536}
          onChange={event => setManual(event.target.value)} /></label>}
        </div>
        <div aria-live="polite">
          {assetsError ? <span role="alert" className="font-inline-error" title={assetsError}>{t('Could not load bitmap font resources.')}</span>
            : !loaded || (!standalone && language && !current) ? <span>{t('Loading bitmap font coverage…')}</span>
            : !standalone && (!language || !target) ? <span>{t('The current bitmap font could not be resolved. Refresh the project or create a new font.')}</span>
            : (scope === 'language' && !snapshot) || (scope === 'entry' && (!snapshot || !entry)) ? <span>{t('Select a language file or entry, or enter characters manually.')}</span>
            : scannedCurrent && 'error' in scannedCurrent ? <span role="alert" className="font-inline-error" title={scannedCurrent.error}>{t('Could not scan the dialogue for characters.')}</span>
            : !scan ? <span>{t('Scanning dialogue…')}</span>
            : scan.limit ? <span className="font-inline-error">{t('Choose a smaller scope. A request can include up to {count} characters.', {count: maxFontCharacters})}</span>
            : scan.characters.length ? <CharacterSummary characters={scan.characters} missing={!standalone} />
            : <span>{t(scope === 'manual' && !manual ? 'Enter characters to check.' : standalone ? 'No renderable characters in this scope.' : 'No missing characters in this scope.')}</span>}
        </div>
        {generating && <div className="font-progress" role="status">
          <span>{result.progress ? t(phaseLabels[result.progress.phase]) : t('Checking font resources…')}</span>
          <progress aria-label={t('Font generation progress')} max={result.progress?.total || undefined}
            value={result.progress?.total ? result.progress.completed : undefined} />
        </div>}
        {cancelled && <span role="status">{t('Font generation cancelled.')}</span>}
        {result?.state === 'failed' && <div role="alert" className="error-box">{t('Font generation failed.')} {diagnostic(result.message)}</div>}
        {result?.state === 'completed' && <div className="font-result" role="status">
          <span>{result.generated ? t('{count} glyphs staged.', {count: result.generated}) : t('No glyphs could be generated.')}</span>
          {result.unsupported.length > 0 && <div className="font-unsupported">
            <span>{t('Unsupported by this outline')}</span><CharacterSummary characters={result.unsupported} />
          </div>}
        </div>}
        {stageId && result?.state === 'completed' && <FontStagePreview key={stageId} id={stageId} stage={result}
          project={project} bridge={bridge} face={standalone ? name : target!.face}
          size={standalone ? fontSize : languageSize ?? target!.logicalSize} standalone={standalone} />}
        {confirmation && <div className="font-result" role="group" aria-label={t('Review Font Changes')}>
          <span>{t(confirmation.extendsExisting
            ? 'Add glyphs to the existing descriptor and keep its glyphs and atlas pages.'
            : 'Add a font descriptor and new atlas pages to this mod.')}</span>
          <code>{confirmation.virtualPath}</code>
          <span>{t('{count} staged atlas pages', {count: confirmation.pages})}</span>
        </div>}
        {output && output.id === stageId && <span role={output.error ? 'alert' : 'status'}
          className={output.error ? 'font-inline-error' : undefined}>{diagnostic(output.message)}</span>}
      </div>
      <div className="dialog-actions">
        {confirmation && stageId ? <>
          <button type="button" className="button" disabled={!!operation} onClick={() => setReview(undefined)}>{t('Cancel')}</button>
          <button type="button" className="button primary" disabled={!!operation}
            onClick={() => void install(stageId, confirmation.token)}>{t(operation === 'install' ? 'Adding Font…' : 'Confirm Add')}</button>
        </> : generating ? <button type="button" className="button" onClick={() => {
          discard(); setGeneration(undefined); setCancelled(true);
        }}>{t('Cancel Generation')}</button> : <>
          <button type="submit" className={stageId ? 'button' : 'button primary'} disabled={!canGenerate || !!operation}>{t('Generate')}</button>
          {stageId && <>
            <button type="button" className="button" disabled={!!operation}
              onClick={() => void exportZip(stageId)}>{t(operation === 'zip' ? 'Exporting ZIP…' : 'Export ZIP')}</button>
            <button type="button" className="button primary" disabled={!!operation}
              onClick={() => void reviewInstall(stageId)}>{t(operation === 'review' ? 'Checking Destination…' : 'Add to Current Mod')}</button>
          </>}
        </>}
      </div>
    </form>
  </dialog>;
}
