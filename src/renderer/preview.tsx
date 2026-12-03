import {diagnostic, t} from './language.ts';
import {useEffect, useRef, useState} from 'react';
import type {MouseEvent} from 'react';
import {positionAtSource} from '../core/dialogue.ts';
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

export type PreviewLayout = {session: LanguageSession; snapshot: DialogueDocument; id: string; score: Score};

export function PreviewPane({project, session, id, snapshot, context, cursor, navigate, other, language, onPortraits, onLayout, onPage, requestedPage}: {
  project?: ProjectInfo; session?: LanguageSession; id: string; snapshot?: DialogueDocument;
  other?: {session: LanguageSession; snapshot: DialogueDocument; label: string}; language: string;
  onLayout: (layout: PreviewLayout) => void; onPage: (page: number) => void;
  requestedPage?: {page: number; session: LanguageSession; id: string};
  onPortraits: (library: PortraitLibrary | undefined) => void;
  context: PreviewContext; cursor: () => number | undefined; navigate: (origin: Origin) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState<Ready>();
  const [current, setCurrent] = useState<{session: LanguageSession; id: string; snapshot: DialogueDocument; context: PreviewContext; score: Score}>();
  const [assetError, setAssetError] = useState('');
  const [compileError, setCompileError] = useState('');
  const [showStatic, setShowStatic] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [playback, setPlayback] = useState(emptyState);
  const clock = useRef(0);
  const handledPage = useRef<typeof requestedPage>(undefined);
  const staticMode = useRef(false);
  const speedRef = useRef(1);
  const active = ready?.project === project ? ready?.engine : undefined;
  const score = active && current?.id === id && current.snapshot === snapshot && current.context === context ? current.score : undefined;

  useEffect(() => {
    setAssetError('');
    onPortraits(undefined);
    if (!canvas.current || !project) return;
    const surface = canvas.current;
    surface.getContext('2d')?.clearRect(0, 0, surface.width, surface.height);
    const engine = createPreview(surface, async path => {
      const bytes = await window.editor.readAsset(project.id, path);
      return bytes && new Blob([Uint8Array.from(bytes)]);
    });
    let disposed = false;
    void engine.loadAssets(project.manifest).then(() => {
      if (!disposed) {
        setReady({project, engine});
        onPortraits({entries: engine.portraitCatalog(), thumbnail: engine.portraitThumbnail});
      }
    }, error => { if (!disposed) setAssetError(cleanError(error)); });
    return () => {disposed = true; engine.cancelUpdate();};
  }, [project, onPortraits]);

  useEffect(() => {
    if (!active) return;
    let handle = 0;
    let last: number | undefined;
    function frame(now: number) {
      if (!staticMode.current) {
        if (last !== undefined) clock.current += Math.min(now - last, 100) * speedRef.current;
        active!.render(clock.current);
        const next = active!.state();
        setPlayback(previous => previous.page === next.page && previous.playing === next.playing &&
          previous.finished === next.finished ? previous : next);
      }
      last = now;
      handle = requestAnimationFrame(frame);
    }
    handle = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(handle);
  }, [active]);

  useEffect(() => {
    setCompileError('');
    if (!active || !snapshot || !session || !id) return;
    const sameEntry = current?.session === session && current.id === id;
    let disposed = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const language = session.language(snapshot);
          const before = active.state();
          const comparison: string[] = [];
          if (other?.snapshot.getEntry(id)) {
            try {
              const translated = other.session.language(other.snapshot);
              comparison.push(...translationNotes(language, translated, id, other.label));
              const layout = active.layoutDialogue(translated, id, context).score;
              if (!disposed) onLayout({session: other.session, snapshot: other.snapshot, id, score: layout});
              comparison.push(...[...layout.diagnostics].filter(note => note.startsWith('Missing glyph') ||
                note.startsWith('Unresolved or recursive insert')).map(note => other.label + ' · ' + note));
            } catch (error) {
              comparison.push(other.label + ' · ' + cleanError(error));
            }
          }
          const next = await active.updateDialogue(language, id, context);
          if (disposed || !next) return;
          const page = sameEntry ? Math.min(before.page, next.pages.length - 1) : 0;
          const full = staticMode.current || !sameEntry || before.finished;
          active.seek({page, time: full ? next.pages[page].end + 0.125 : before.time}, clock.current);
          if (sameEntry && !full && before.playing) active.play(clock.current);
          for (const note of comparison) next.diagnostics.add(note);
          active.render(clock.current);
          setPlayback(active.state());
          setCurrent({session, id, snapshot, context, score: next});
          onLayout({session, snapshot, id, score: next});
        } catch (error) {
          if (!disposed) setCompileError(cleanError(error));
        }
      })();
    }, 150);
    return () => {
      disposed = true;
      clearTimeout(timer);
      active.cancelUpdate();
    };
  // Playback and presentation state are sampled when the source revision changes.
  }, [active, snapshot, session, id, context, other?.snapshot]);

  useEffect(() => {if (score) onPage(playback.page);}, [score, playback.page, onPage]);
  useEffect(() => {
    if (!requestedPage || requestedPage === handledPage.current || requestedPage.session !== session || requestedPage.id !== id || !score) return;
    handledPage.current = requestedPage;
    const target = score.pages[requestedPage.page];
    if (target && active?.state().page !== requestedPage.page)
      move({page: requestedPage.page, time: target.end + 0.125}, false);
  }, [requestedPage, score, session, id]);

  function move(position: PlaybackPosition, play: boolean) {
    if (!active) return;
    active.pause(clock.current);
    active.seek(position, clock.current);
    if (play) active.play(clock.current);
    active.render(clock.current);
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
    if (state.playing) active.pause(clock.current);
    else if (showStatic || state.finished) start({page: state.page, time: 0});
    else active.play(clock.current);
    setPlayback(active.state());
  }

  function toggleStatic() {
    const target = score?.pages[playback.page];
    if (!target) return;
    staticMode.current = !showStatic;
    setShowStatic(!showStatic);
    move({page: playback.page, time: showStatic ? 0 : target.end + 0.125}, showStatic);
  }

  function fromCursor() {
    const offset = cursor();
    if (offset === undefined || !score || !snapshot) return;
    const position = positionAtSource(score, snapshot.sourceId, offset);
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
  const notes = [...new Set([...(session?.resourceNotes ?? []), ...(score?.diagnostics ?? [])])];
  if (score && !active?.hasPortraitAssets) notes.push('Portrait assets are unavailable.');
  return <section className="preview panel" aria-label={t("Dialogue preview")}>
    <div className="panel-heading"><h2>{t("Preview")}</h2><span className="panel-meta">{score ? `${language.replace(/\.txt$/i, '')} · ${playback.page + 1} / ${score.pages.length}` : '–'}</span></div>
    <div className="preview-stage">
      <canvas ref={canvas} width={1800} height={400} hidden={!score} onClick={click} aria-label={t("Rendered dialogue")} />
      {!score && <div className="empty preview-empty">
        <Icon name="preview" /><strong>{t(problem ? 'Preview unavailable' : id ? 'Preparing preview…' : 'No dialogue to preview')}</strong>
        <span>{problem ? diagnostic(problem) : !id ? t('Choose a dialogue ID to see it in game.') : ''}</span>
      </div>}
    </div>
    <div className="playback">
      <button className="icon-button" title={t("Previous")} aria-label={t("Previous")} disabled={!score || playback.page === 0} onClick={() => page(playback.page - 1)}><Icon name="previous" /></button>
      <button className="icon-button accent-button" title={t(playback.playing ? 'Pause' : 'Play')} aria-label={t(playback.playing ? 'Pause' : 'Play')} disabled={!score} onClick={toggle}><Icon name={playback.playing ? 'pause' : 'play'} /></button>
      <button className="icon-button" title={t("Next")} aria-label={t("Next")} disabled={!score || playback.page + 1 >= score.pages.length} onClick={() => page(playback.page + 1)}><Icon name="next" /></button>
      <button className="button cursor-button" disabled={!score} onClick={fromCursor}><Icon name="cursor" /> {t("From cursor")}</button>
      <select className="speed" aria-label={t("Playback speed")} value={speed} onChange={event => {
        speedRef.current = Number(event.target.value); setSpeed(speedRef.current);
      }}>
        {[0.5, 0.75, 1, 1.25, 1.5, 2].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
      </select>
      <label className="static-control"><input type="checkbox" checked={showStatic} disabled={!score} onChange={toggleStatic} /> {t("Disable text animation")}</label>
    </div>
    {notes.length > 0 && <details className="diagnostics"><summary>{t(notes.length === 1 ? '{count} preview diagnostic' : '{count} preview diagnostics', {count: notes.length})}</summary><ul>{notes.map(note => <li key={note}>{diagnostic(note)}</li>)}</ul></details>}
  </section>;
}
