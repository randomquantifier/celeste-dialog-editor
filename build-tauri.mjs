import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

await mkdir('dist-tauri', { recursive: true });
await Promise.all([
  build({
    entryPoints: { renderer: 'src/renderer/tauri-entry.ts' },
    outdir: 'dist-tauri', bundle: true, format: 'esm', platform: 'browser',
    target: 'safari17', jsx: 'automatic', metafile: true,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.CELESTE_PROFILE': '"0"' },
  }).then(({metafile}) => {
    const names = Object.keys(metafile.inputs).flatMap(path => {
      const segments = path.split('/');
      const index = segments.lastIndexOf('node_modules') + 1;
      if (!index) return [];
      return [segments.slice(index, index + (segments[index].startsWith('@') ? 2 : 1)).join('/')];
    });
    return writeFile('src-tauri/.renderer-packages.json', JSON.stringify([...new Set(names)].sort()));
  }),
  copyFile('assets/app-icon.png', 'dist-tauri/app-icon.png'),
  readFile('src/renderer/index.html', 'utf8').then(html =>
    writeFile('dist-tauri/index.html', html.replace(/^.*http-equiv="Content-Security-Policy".*\n/m, ''))),
]);
