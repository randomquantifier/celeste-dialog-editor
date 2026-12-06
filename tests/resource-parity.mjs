import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

import {dialogueFile, gameContent, MissingPrerequisite, optionalCheck, readable, realResources} from './support/real-resources.mjs';

if (!realResources) {
  console.log('SKIP resource parity: set CELESTE_TEST_REAL=1 to opt in');
  process.exit(0);
}
const baseline = resolve(process.env.CELESTE_ELECTRON_BASELINE || '../celeste-dialog-gui');
const commit = '562365c8b0116e9343427c66e5793314385db49b';
const [contentArg, mod, ...extras] = process.argv.slice(2).map(path => resolve(path));
const content = await optionalCheck('resource parity', async () => {
  const content = await gameContent(contentArg, 'Content argument');
  await dialogueFile(mod);
  await Promise.all(extras.map(path => readable(path)));
  for (const path of ['src/main/project.ts', 'src/main/packs.ts', 'node_modules/yaml/package.json', 'node_modules/yauzl/package.json']) {
    await readable(resolve(baseline, path), 'Pinned Electron checkout: ' + path);
  }
  try {
    execFileSync('git', ['-C', baseline, 'cat-file', '-e', commit + '^{commit}'], {stdio: 'ignore'});
    execFileSync('cargo', ['--version'], {stdio: 'ignore'});
  } catch {throw new MissingPrerequisite('The pinned Electron revision, Git, and Cargo must be available');}
  return content;
});
if (!content) process.exit(0);
for (const path of ['src/main/project.ts', 'src/main/packs.ts']) {
  assert.deepEqual(readFileSync(resolve(baseline, path)), execFileSync('git', ['-C', baseline, 'show', commit + ':' + path]),
    'The Electron oracle must match its pinned revision.');
}
const {openProject} = await import(pathToFileURL(resolve(baseline, 'src/main/project.ts')));
const {discoverPacks} = await import(pathToFileURL(resolve(baseline, 'src/main/packs.ts')));
const runs = Number(process.env.CELESTE_PARITY_RUNS || 3);
assert.ok(Number.isSafeInteger(runs) && runs > 0 && runs <= 30);
const paths = {content, mod, extras};
let electron;
const openMs = [], discoveryMs = [];
for (let i = 0; i < runs; i++) {
  let before = performance.now();
  electron = await openProject(paths);
  openMs.push(performance.now() - before);
  before = performance.now();
  await discoverPacks(electron.info.paths.content, electron.info.paths.mod, extras);
  discoveryMs.push(performance.now() - before);
}
const route = path => path.split('/').map(encodeURIComponent).join('/');
const languages = electron.info.languages;
const routes = electron.info.manifest.layers.flatMap((layer, i) => [
  ...layer.portraits.map(name => 'portraits/' + name),
  ...layer.fonts,
  ...layer.emojis.map(name => 'emoji/' + name),
  ...layer.portraitDefinitions.map(name => 'portrait-definitions/' + name),
  ...(layer.portraitXml ? ['portraits.xml'] : []),
].map(name => '/layers/' + i + '/' + route(layer.fonts.includes(name) ? 'fonts/' + name : name)));
const digest = bytes => bytes ? createHash('sha256').update(bytes).digest('hex') : null;
const assets = [];
for (const path of routes) assets.push(digest(await electron.readAsset(path)));
const languageFiles = [];
for (const filename of languages) {
  const {sourceId, vanillaId, bytes, vanilla, dependencies, resourceNotes} = await electron.readLanguage(filename);
  languageFiles.push({sourceId, vanillaId, digest: digest(bytes), vanillaDigest: digest(vanilla),
    dependencies: dependencies.map(layer => ({sourceId: layer.sourceId, label: layer.label, digest: digest(layer.bytes)})),
    notes: resourceNotes});
}
const output = execFileSync('cargo', ['test', '--release', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
  'oracle_snapshot', '--', '--ignored', '--nocapture'], {
  encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  env: {...process.env, CELESTE_PARITY_REQUEST: JSON.stringify({paths,
    routes: routes.map(path => path.replace(/^(\/layers\/\d+\/fonts\/)/, '$1Fonts/')), languages, runs})},
});
const rust = JSON.parse(output.split('\n').find(line => line.startsWith('ORACLE ')).slice(7));
const {id: _electron, manifest, discoveryLog, ...expected} = electron.info;
const {id: _rust, manifest: rustManifest, discoveryLog: rustLog, ...actual} = rust.info;
assert.deepEqual(actual, expected);
// Folder scanning in Electron can interleave independent subtrees, so compare asset sets within each ordered layer.
const normalize = info => ({...info, layers: info.layers.map(layer => Object.fromEntries(
  Object.entries(layer).map(([key, value]) => [key, Array.isArray(value) ? [...value].sort() : value])))});
const legacyFonts = fonts => fonts.filter(name => /^Fonts\//i.test(name)).map(name => name.slice('Fonts/'.length));
// The pinned oracle only indexed Dialog/Fonts and had no GUI font-page manifest.
const comparableManifest = {...rustManifest, fonts: legacyFonts(rustManifest.fonts),
  layers: rustManifest.layers.map(({guiTextures: _guiTextures, ...layer}) => ({...layer, fonts: legacyFonts(layer.fonts)}))};
assert.deepEqual(normalize(comparableManifest), normalize(manifest));
assert.deepEqual(rust.languages, languageFiles);
assert.deepEqual(rust.assets, assets);
const stats = values => ({samples: values.map(Math.round), median: Math.round([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)])});
console.log(JSON.stringify({
  layers: manifest.layers.map(layer => layer.label), languages: languages.length, assetHashes: assets.length,
  dependencyWarnings: expected.dependencyWarnings,
  electronDiscoveryLog: discoveryLog, rustDiscoveryLog: rustLog,
  electronMs: {open: stats(openMs), discovery: stats(discoveryMs)},
  rustMs: {open: stats(rust.openMs), discovery: stats(rust.discoveryMs)},
}, null, 2));
