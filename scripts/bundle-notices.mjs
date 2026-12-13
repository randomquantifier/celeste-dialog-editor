import {execFileSync} from 'node:child_process';
import {cp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join, normalize} from 'node:path';

const target = process.env.TAURI_ENV_TARGET_TRIPLE || process.argv[2];
if (!target) throw new Error('A Cargo target triple is required to collect distribution notices.');
const graph = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked',
  '--manifest-path', 'src-tauri/Cargo.toml', '--filter-platform', target], {maxBuffer: 64 * 1024 * 1024}));
const crates = new Map(graph.packages.map(item => [item.id, item]));
const nodes = new Map(graph.resolve.nodes.map(item => [item.id, item]));
const seen = new Set([graph.resolve.root]);
const todo = [graph.resolve.root];
for (const id of todo) {
  for (const dep of nodes.get(id).deps) {
    if (dep.dep_kinds.some(kind => kind.kind === null) && !seen.has(dep.pkg)) {
      seen.add(dep.pkg);
      todo.push(dep.pkg);
    }
  }
}

const output = 'src-tauri/generated-licenses';
await rm(output, {recursive: true, force: true});
await mkdir(output, {recursive: true});

// Reviewed upstream files omitted from crate archives. Keep matches version-specific
// so a dependency update cannot silently inherit another version's notice.
const objc2 = ['objc2-LICENSE.md', 'objc2-MIT.txt'];
const supplements = {
  'alloc-stdlib-0.3.0': ['alloc-stdlib-BSD.txt'],
  'selectors-0.41.0': ['MPL-2.0.txt'],
  'block2-0.6.2': objc2,
  'dispatch2-0.3.1': objc2,
  'objc2-0.6.5': objc2,
  'objc2-encode-4.1.0': objc2,
  'objc2-exception-helper-0.1.1': objc2,
  'objc2-app-kit-0.3.2': objc2,
  'objc2-core-foundation-0.3.2': objc2,
  'objc2-core-graphics-0.3.2': objc2,
  'objc2-foundation-0.3.2': objc2,
  'objc2-io-surface-0.3.2': objc2,
  'objc2-quartz-core-0.3.2': objc2,
  'objc2-uniform-type-identifiers-0.3.2': objc2,
  'objc2-web-kit-0.3.2': objc2,
  'dlopen2-0.8.2': ['dlopen2-MIT.txt'],
  'dlopen2_derive-0.4.3': ['dlopen2-MIT.txt'],
  'libappindicator-sys-0.10.0': ['libappindicator-MIT.txt'],
  'webview2-com-0.39.1': ['webview2-rs-MIT.txt'],
  'webview2-com-macros-0.8.1': ['webview2-rs-MIT.txt'],
  'webview2-com-sys-0.39.1': ['webview2-rs-MIT.txt', 'WebView2Loader-LICENSE.txt', 'WebView2Loader-NOTICE.txt'],
};

async function collect(kind, name, version, license, source, folder, licenseFile) {
  const destination = join(output, kind, name.replaceAll('/', '__') + '-' + version);
  const files = new Set((await readdir(folder, {withFileTypes: true})).filter(item =>
    (item.isFile() || item.isDirectory()) && /^(licen[cs]es?|copying|notice|copyright|third[_-]party)(?:[._-]|$)|[-_]licen[cs]e(?:[._-]|$)/i.test(item.name))
    .map(item => item.name));
  if (licenseFile) files.add(licenseFile);
  if (kind === 'rust' && name === 'regex-syntax') files.add('src/unicode_tables/LICENSE-UNICODE');
  if (kind === 'rust' && name === 'tracing-core') files.add('src/spin/LICENSE');
  for (const file of files) {
    const relative = normalize(file).replaceAll('\\', '/');
    if (isAbsolute(file) || relative === '..' || relative.startsWith('../')) {
      throw new Error(`Package notice is outside ${name}: ${file}`);
    }
    await mkdir(dirname(join(destination, file)), {recursive: true});
    await cp(join(folder, file), join(destination, file), {recursive: true, dereference: true});
  }
  if (kind === 'rust') {
    for (const file of supplements[name + '-' + version] ?? []) {
      await mkdir(destination, {recursive: true});
      await cp(join('src-tauri/notices', file), join(destination, file));
      files.add(file);
    }
    if (!files.size) throw new Error('Review missing upstream notice for ' + name + ' ' + version);
  }
  const revision = kind === 'rust'
    ? await readFile(join(folder, '.cargo_vcs_info.json'), 'utf8').then(text => JSON.parse(text).git?.sha1,
        error => { if (error.code !== 'ENOENT') throw error; })
    : undefined;
  const sourceArchive = kind === 'rust' && license === 'MPL-2.0'
    ? 'https://static.crates.io/crates/' + name + '/' + name + '-' + version + '.crate' : undefined;
  return {name, version, license, source, revision, sourceArchive, files: [...files].sort()};
}
const rust = [];
for (const id of todo.slice(1)) {
  const pkg = crates.get(id);
  rust.push(await collect('rust', pkg.name, pkg.version, pkg.license, pkg.repository,
    dirname(pkg.manifest_path), pkg.license_file));
}
const npm = [];
for (const name of JSON.parse(await readFile('src-tauri/.renderer-packages.json', 'utf8'))) {
  const root = join('node_modules', name);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  npm.push(await collect('npm', name, pkg.version, pkg.license, pkg.repository, root));
}
const freetype = 'src-tauri/native/freetype';
const pin = JSON.parse(await readFile(join(freetype, 'source.json'), 'utf8'));
const freetypeNotice = await collect('native', 'freetype', pin.version, 'FTL', pin.archive, freetype, 'FTL.TXT');
const native = [{...freetypeNotice, sha256: pin.sha256}];
rust.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
await writeFile(join(output, 'inventory.json'), JSON.stringify({target, rust, npm, native}, null, 2) + '\n');
console.log(`Collected notices for ${rust.length} Rust crates, ${npm.length} bundled JavaScript packages, and FreeType (${target}).`);
