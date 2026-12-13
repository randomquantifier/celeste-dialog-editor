import type {FontCoverageLookup} from '../core/glyphs.ts';
import {diagnostic, t} from './language.ts';
import {useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {MouseEvent} from 'react';
import type {Origin, PlaybackPosition, PreviewContext, Score} from '../core/dialogue.ts';
import {createPreview} from '../core/engine.ts';
import type {DialogueDocument} from '../core/document.ts';
import type {ProjectInfo} from '../shared.ts';
import type {LanguageSession} from './session.ts';
import {translationNotes} from './localization.ts';
import type {PortraitLibrary} from './authoring.tsx';
import {cleanError, Icon} from './ui.tsx';

const emptyState = {page: 0, time: 0, playing: false, finished: false};
type Ready = {project: ProjectInfo; engine: ReturnType<typeof createPreview>};

export function createProjectPreview(canvas: HTMLCanvasElement, project: ProjectInfo) {
  return createPreview(canvas, async path => {
    const bytes = await window.editor.readAsset(project.id, path);
    return bytes && new Blob([Uint8Array.from(bytes)]);
  });
}

export type PreviewLayout = {session: LanguageSession; snapshot: DialogueDocument; id: string; score: Score; context: PreviewContext};
const noSubscription = () => () => {};
const noDocument = () => undefined;

function useDocument(session?: LanguageSession) {
  return useSyncExternalStore(session?.subscribe ?? noSubscription, session?.snapshot ?? noDocument);
}

export function PreviewPane({project, session, id, context, cursor, navigate, other, language, onPortraits, onFontCoverage, onLayout, onPage, requestedPage}: {
  project?: ProjectInfo; session?: LanguageSession; id: string;
  other?: {session: LanguageSession; label: string}; language: string;
  onLayout: (layout: PreviewLayout) => void; onPage: (page: number) => void;
  requestedPage?: {page: number; session: LanguageSession; id: string};
  onFontCoverage: (projectId: string, lookup: FontCoverageLookup | null) => void;
  onPortraits: (library: PortraitLibrary | undefined) => void;
  context: PreviewContext; cursor: (score: Score) => PlaybackPosition | undefined; navigate: (origin: Origin) => void;
}) {
  const snapshot = useDocument(session);
  const translatedSnapshot = useDocument(other?.session);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState<Ready>();
  const [current, setCurrent] = useState<PreviewLayout & {engine: Ready['engine']; language: string}>();
  const [assetError, setAssetError] = useState('');
  const [compileError, setCompileError] = useState('');
  const [showStatic, setShowStatic] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [playback, setPlayback] = useState(emptyState);
  const clock = useRef(0);
  const handledPage = useRef<typeof requestedPage>(undefined);
  const active = ready?.project === project ? ready?.engine : undefined;
  const displayed = id && active && current?.engine === active ? current : undefined;
  const score = displayed && displayed.session === session && displayed.id === id &&
    displayed.snapshot === snapshot && displayed.context === context ? displayed.score : undefined;

  useEffect(() => {
    setAssetError('');
    setReady(undefined);
    setCurrent(undefined);
    handledPage.current = undefined;
    onPortraits(undefined);
    if (!canvas.current || !project) return;
    const surface = canvas.current;
    surface.getContext('2d')?.clearRect(0, 0, surface.width, surface.height);
    const engine = createProjectPreview(surface, project);
    let disposed = false;
    void engine.loadAssets(project.manifest).then(() => {
      if (!disposed) {
        setReady({project, engine});
        onFontCoverage(project.id, engine.glyphCoverage);
        onPortraits({entries: engine.portraitCatalog(), thumbnail: engine.portraitThumbnail});
      }
    }, error => {
      if (!disposed) {
        setAssetError(cleanError(error));
        onFontCoverage(project.id, null);
      }
    });
    return () => {disposed = true; engine.cancelUpdate();};
  }, [project, onPortraits, onFontCoverage]);

  // Sample controls when work runs. Rate changes must not reset the frame
  // clock, and toggling static mode must not restart an in-flight compile.
  const advanceClock = useEffectEvent((elapsed: number) => {
    clock.current += Math.min(elapsed, 100) * speed;
  });
  const isStatic = useEffectEvent(() => showStatic);

  useEffect(() => {
    if (!active || showStatic || !id) return;
    let handle = 0;
    let last: number | undefined;
    function frame(now: number) {
      if (last !== undefined) advanceClock(now - last);
      active!.render(clock.current, now);
      const next = active!.state();
      if (playback.playing !== next.playing) setPlayback(next);
      last = now;
      if (active!.needsFrame()) handle = requestAnimationFrame(frame);
    }
    if (active.needsFrame()) handle = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(handle);
  }, [active, current, playback, showStatic, id]);

  useLayoutEffect(() => {
    setCompileError('');
    if (!active || !snapshot || !session || !id) return;
    const sameEntry = current?.engine === active && current.session === session && current.id === id;
    let disposed = false;
    const isCurrent = () => !disposed && session.snapshot() === snapshot && other?.session.snapshot() === translatedSnapshot;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const filename = language;
          const parsed = session.language(snapshot);
          const comparison: string[] = [];
          if (other && translatedSnapshot?.getEntry(id)) {
            try {
              const translated = other.session.language(translatedSnapshot);
              comparison.push(...translationNotes(parsed, translated, id, other.label));
              const layout = (await active.layoutDialogue(translated, id, context)).score;
              if (isCurrent()) onLayout({session: other.session, snapshot: translatedSnapshot, id, score: layout, context});
              comparison.push(...[...layout.diagnostics].filter(note => note.startsWith('Missing glyph') ||
                note.startsWith('Unresolved or recursive insert')).map(note => other.label + ' · ' + note));
            } catch (error) {
              comparison.push(other.label + ' · ' + cleanError(error));
            }
          }
          if (!isCurrent()) return;
          const update = await active.updateDialogue(parsed, id, context, isCurrent);
          if (!isCurrent() || !update) return;
          const {score: next, previous: before} = update;
          const page = sameEntry ? Math.min(before.page, next.pages.length - 1) : 0;
          const full = isStatic() || !sameEntry || before.finished;
          active.seek({page, time: full ? next.pages[page].end + 0.125 : before.time}, clock.current);
          if (sameEntry && !full && before.playing) active.play(clock.current);
          for (const note of comparison) next.diagnostics.add(note);
          active.render(clock.current, performance.now());
          setPlayback(active.state());
          setCurrent({engine: active, session, id, snapshot, context, score: next, language: filename});
          onLayout({session, snapshot, id, score: next, context});
        } catch (error) {
          if (isCurrent()) setCompileError(cleanError(error));
        }
      })();
    }, sameEntry ? 100 : 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
      active.cancelUpdate();
    };
  // Playback controls are sampled at commit, without restarting layout.
  }, [active, snapshot, session, id, context, translatedSnapshot, other?.session]);

  useEffect(() => {if (score) onPage(playback.page);}, [score, playback.page, onPage]);
  useEffect(() => {
    if (!requestedPage || requestedPage === handledPage.current) return;
    // Wait only while the target is still open. Returning to an entry later
    // must not replay a click from before the switch.
    const matches = requestedPage.session === session && requestedPage.id === id;
    if (matches && !score) return;
    handledPage.current = requestedPage;
    if (!matches || !score) return;
    const target = score.pages[requestedPage.page];
    if (target && active?.state().page !== requestedPage.page)
      move({page: requestedPage.page, time: target.end + 0.125}, false);
  }, [requestedPage, score, session, id]);

  function move(position: PlaybackPosition, play: boolean) {
    if (!active) return;
    active.pause(clock.current, performance.now());
    active.seek(position, clock.current);
    if (play) active.play(clock.current);
    active.render(clock.current, performance.now());
    setPlayback(active.state());
  }

  function page(index: number) {
    const target = score?.pages[index];
    if (!target) return;
    move({page: index, time: showStatic ? target.end + 0.125 : 0}, !showStatic);
  }

  function start(position: PlaybackPosition) {
    const target = score?.pages[position.page];
    if (target) move(showStatic ? {page: position.page, time: target.end + 0.125} : position, !showStatic);
  }

  function toggle() {
    if (!active || !score) return;
    const state = active.state();
    if (state.playing) active.pause(clock.current, performance.now());
    else if (showStatic || state.finished) start({page: state.page, time: 0});
    else active.play(clock.current);
    setPlayback(active.state());
  }

  function toggleStatic() {
    const target = score?.pages[playback.page];
    if (!target) return;
    setShowStatic(!showStatic);
    move({page: playback.page, time: showStatic ? 0 : target.end + 0.125}, showStatic);
  }

  function fromCursor() {
    const position = score && cursor(score);
    if (position) start(position);
  }

  function click(event: MouseEvent<HTMLCanvasElement>) {
    if (!score || !active) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const hit = active.hitTest((event.clientX - rect.left) * event.currentTarget.width / rect.width,
      (event.clientY - rect.top) * event.currentTarget.height / rect.height);
    if (hit) navigate(hit.origin);
  }

  const problem = assetError || compileError;
  const notes = [...new Set([...(session?.resourceNotes ?? []), ...(displayed?.score.diagnostics ?? [])])];
  if (score && !active?.hasPortraitAssets) notes.push('Portrait assets are unavailable.');
  return <section className="preview panel" aria-label={t("Dialogue preview")}>
    <div className="panel-heading"><h2>{t("Preview")}</h2><span className="panel-meta">{displayed ? `${displayed.language.replace(/\.txt$/i, '')} · ${playback.page + 1} / ${displayed.score.pages.length}` : '–'}</span></div>
    <div className="preview-stage" aria-busy={Boolean(id && !score && !problem)}>
      <canvas ref={canvas} width={1800} height={400} hidden={!displayed} data-preview-entry={displayed?.id} onClick={click} aria-label={t("Rendered dialogue")} />
      {(!displayed || problem) && <div className="empty preview-empty">
        <Icon name="preview" /><strong>{t(problem ? 'Preview unavailable' : id ? 'Preparing preview…' : 'No dialogue to preview')}</strong>
        <span>{problem ? diagnostic(problem) : !id ? t('Choose a dialogue ID to see it in game.') : ''}</span>
      </div>}
    </div>
    <div className="playback">
      <button className="icon-button" title={t("Previous")} aria-label={t("Previous")} disabled={!score || playback.page === 0} onClick={() => page(playback.page - 1)}><Icon name="previous" /></button>
      <button className="icon-button accent-button" title={t(playback.playing ? 'Pause' : 'Play')} aria-label={t(playback.playing ? 'Pause' : 'Play')} disabled={!score} onClick={toggle}><Icon name={playback.playing ? 'pause' : 'play'} /></button>
      <button className="icon-button" title={t("Next")} aria-label={t("Next")} disabled={!score || playback.page + 1 >= score.pages.length} onClick={() => page(playback.page + 1)}><Icon name="next" /></button>
      <button className="button cursor-button" disabled={!score} onClick={fromCursor}><Icon name="cursor" /> {t("From cursor")}</button>
      <select className="speed" aria-label={t("Playback speed")} value={speed} onChange={event => setSpeed(Number(event.target.value))}>
        {[0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
      </select>
      <label className="static-control"><input type="checkbox" checked={showStatic} disabled={!score} onChange={toggleStatic} /> {t("Disable text animation")}</label>
    </div>
    {notes.length > 0 && <details className="diagnostics"><summary>{t(notes.length === 1 ? '{count} preview diagnostic' : '{count} preview diagnostics', {count: notes.length})}</summary><ul>{notes.map(note => <li key={note}>{diagnostic(note)}</li>)}</ul></details>}
  </section>;
}
