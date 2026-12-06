import {useEffect, useRef, useState} from 'react';
import {assetPath, createPreview} from '../core/engine.ts';
import type {FontGenerationStatus, FontSourcesBridge, ProjectInfo} from '../shared.ts';
import {t} from './language.ts';
import {cleanError} from './ui.tsx';

export function FontStagePreview({id, stage, project, bridge, face, size, standalone}: {
  id: string; stage: Extract<FontGenerationStatus, {state: 'completed'}>; project: ProjectInfo;
  bridge: FontSourcesBridge; face: string; size: number; standalone: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [sample, setSample] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const element = canvas.current!;
    let current = true;
    const relative = stage.virtualPath.slice('Dialog/'.length);
    const directory = relative.slice(0, relative.lastIndexOf('/') + 1);
    const mounted = standalone ? [] : project.manifest.layers ?? [];
    const routes = new Map([['/layers/' + mounted.length + '/fonts/' + assetPath(relative), stage.virtualPath]]);
    for (const page of stage.pages) routes.set('/font-textures/' + assetPath(directory + page), 'Dialog/' + directory + page);
    const engine = createPreview(element, async route => {
      const path = routes.get(route);
      const bytes = path ? await bridge.readStagedAsset(id, path) : (await bridge.readAsset(project.id, route))?.bytes;
      return bytes ? new Blob([Uint8Array.from(bytes)]) : undefined;
    });
    void engine.loadAssets({content: !standalone && project.manifest.content, fonts: standalone ? [] : project.manifest.fonts,
      layers: [...mounted, {label: t('Staged font'), fonts: [relative], portraits: [], portraitXml: false}]}, true)
      .then(() => current ? engine.renderFontSample(face, size, stage.glyphs, !standalone) : '')
      .then(text => {if (current) setSample(text);}, failure => {if (current) setError(cleanError(failure));});
    return () => {current = false;};
  }, [id, stage, project, bridge, face, size, standalone]);
  return <div className="font-stage-preview">
    <span>{t('Bitmap Preview')}</span>
    <canvas ref={canvas} width={640} height={1} hidden={!sample} role="img" aria-label={t('Bitmap preview of {sample}', {sample})} />
    {error ? <span role="alert" title={error}>{t('Could not render the staged font.')}</span>
      : !sample && <span role="status">{t('Loading bitmap preview…')}</span>}
  </div>;
}
