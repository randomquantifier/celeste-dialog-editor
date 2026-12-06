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

async function collect(kind, name, version, license, source, folder, licenseFile) {
  const destination = join(output, kind, name.replaceAll('/', '__') + '-' + version);
  const files = new Set((await readdir(folder, {withFileTypes: true})).filter(item =>
    (item.isFile() || item.isDirectory()) && /^(licen[cs]es?|copying|notice|copyright)(?:[._-]|$)|[-_]licen[cs]e(?:[._-]|$)/i.test(item.name))
    .map(item => item.name));
  if (licenseFile) files.add(licenseFile);
  for (const file of files) {
    const relative = normalize(file).replaceAll('\\', '/');
    if (isAbsolute(file) || relative === '..' || relative.startsWith('../')) {
      throw new Error(`Package notice is outside ${name}: ${file}`);
    }
    await mkdir(dirname(join(destination, file)), {recursive: true});
    await cp(join(folder, file), join(destination, file), {recursive: true, dereference: true});
  }
  const revision = kind === 'rust'
    ? await readFile(join(folder, '.cargo_vcs_info.json'), 'utf8').then(text => JSON.parse(text).git?.sha1,
        error => { if (error.code !== 'ENOENT') throw error; })
    : undefined;
  return {name, version, license, source, revision, files: [...files].sort()};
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
