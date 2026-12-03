import {build} from 'esbuild';
import {mkdir, copyFile} from 'node:fs/promises';

await mkdir('dist', {recursive: true});
await Promise.all([
  build({entryPoints: {'main': 'src/main/main.ts', 'preload': 'src/main/preload.ts'}, outdir: 'dist',
    outExtension: {'.js': '.cjs'}, bundle: true, external: ['electron'], platform: 'node', format: 'cjs', target: 'node24'}),
  build({entryPoints: {renderer: 'src/renderer/index.tsx'}, outdir: 'dist',
    bundle: true, platform: 'browser', format: 'esm', target: 'chrome140', jsx: 'automatic',
    define: {'process.env.NODE_ENV': '"production"'}}),
  copyFile('src/renderer/index.html', 'dist/index.html'),
  copyFile('assets/app-icon.png', 'dist/app-icon.png'),
]);
