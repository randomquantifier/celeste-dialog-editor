import {createHash, randomUUID} from 'node:crypto';
import {lstat, open, readFile, readdir, realpath, rename, stat, unlink} from 'node:fs/promises';
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {discoverPacks} from './packs.ts';
import type {LanguageFiles, ProjectInfo, ProjectPaths} from '../shared.ts';

function within(root: string, path: string) {
  const part = relative(root, path);
  return part !== '' && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

async function checkedFile(root: string, path: string) {
  const raw = resolve(root, path);
  if (!within(root, raw)) throw new Error('Asset path is outside the selected directory.');
  const canonical = await realpath(raw);
  if (!within(root, canonical) || !(await stat(canonical)).isFile()) throw new Error('Asset path is outside the selected directory.');
  return canonical;
}

async function directory(path: string) {
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isDirectory()) throw new Error('Select a folder.');
  return canonical;
}

export async function findContent(path: string) {
  const selected = await directory(path);
  for (const suffix of ['', 'Content', 'Contents/Resources/Content', 'Celeste.app/Contents/Resources/Content']) {
    const root = join(selected, suffix);
    const found = await Promise.all(['Dialog', 'Graphics'].map(folder =>
      stat(join(root, folder)).then(info => info.isDirectory(), () => false)));
    if (found.every(Boolean)) return realpath(root);
  }
  throw new Error('Select a Celeste installation, Celeste.app, or Content folder with Dialog and Graphics.');
}

async function indexFiles(root: string, subdirectory: string, pattern: RegExp, recursive = false) {
  const files = new Map<string, string>();
  async function walk(path: string) {
    const folder = join(root, subdirectory, path);
    const canonical = await realpath(folder).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!canonical || !within(root, canonical)) return;
    const entries = await readdir(canonical, {withFileTypes: true});
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = path ? path + '/' + entry.name : entry.name;
      if (entry.isDirectory() && recursive) await walk(name);
      if (entry.isFile() && pattern.test(entry.name) && !files.has(name.toLowerCase())) files.set(name.toLowerCase(), name);
    }
  }
  await walk('');
  return files;
}

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const hasErrorCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException | undefined)?.code === code;
const conflict = () => new Error('This dialogue file changed on disk. Your edits are still open. Copy them before reopening the project.');

export async function openProject(paths: ProjectPaths) {
  const [content, mod] = await Promise.all([findContent(paths.content), directory(paths.mod)]);
  if (mod === content || within(content, mod) || within(mod, content)) {
    throw new Error('Choose a separate unpacked mod folder. The game Content folder is read-only.');
  }
  const modDialogs = await indexFiles(mod, 'Dialog', /\.txt$/i);
  if (!modDialogs.size && !(await readdir(mod, {withFileTypes: true})).some(entry =>
    entry.isFile() && /^everest\.ya?ml$/i.test(entry.name))) {
    throw new Error('Choose an unpacked mod folder containing everest.yaml or Dialog files.');
  }
  const [vanillaDialogs, fonts, resources, maps, collabId] = await Promise.all([
    indexFiles(content, 'Dialog', /\.txt$/i),
    indexFiles(content, 'Dialog', /\.(?:fnt|png)$/i, true),
    discoverPacks(content, mod, paths.extras),
    indexFiles(mod, 'Maps', /\.bin$/i, true).catch(() => new Map<string, string>()),
    checkedFile(mod, 'CollabUtils2CollabID.txt').then(async path => {
      const file = await open(path, 'r');
      try {
        const bytes = Buffer.alloc(4097);
        const {bytesRead} = await file.read(bytes);
        return bytesRead <= 4096 ? bytes.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '').trim() : undefined;
      } finally {
        await file.close();
      }
    }).catch(() => undefined),
  ]);
  const info: ProjectInfo = {
    id: randomUUID(),
    paths: {content, mod, extras: resources.manual},
    languages: [...modDialogs.values()],
    dependencyWarnings: resources.warnings,
    discoveryLog: resources.discoveryLog,
    idTemplateSuggestions: {mapPaths: [...maps.values()], collabId},
    manifest: {
      content: true, fonts: [...fonts.values()].filter(file => /\.fnt$/i.test(file)),
      layers: resources.layers.map(layer => {
        const paths = [...layer.assets.values()];
        return {
          label: layer.modules[0]?.name ?? basename(layer.path),
          fonts: paths.filter(file => /^Dialog\/.+\.fnt$/i.test(file)).map(file => file.slice('Dialog/'.length)),
          guiTextures: paths.filter(file => /^Graphics\/Atlases\/Gui\/[^/]+\.png$/i.test(file))
            .map(file => file.slice('Graphics/Atlases/Gui/'.length)),
          portraits: paths.filter(file => /^Graphics\/Atlases\/Portraits\/.+\.png$/i.test(file))
            .map(file => file.slice('Graphics/Atlases/Portraits/'.length)),
          portraitXml: layer.assets.has('graphics/portraits.xml'),
          portraitDefinitions: paths.filter(file => /^Graphics\/(?:[^/]+\/)+Portraits\.xml$/i.test(file)),
          emojis: paths.filter(file => /^Graphics\/Atlases\/Gui\/emoji\/.+\.png$/i.test(file))
            .map(file => file.slice('Graphics/Atlases/Gui/emoji/'.length)),
        };
      }),
    },
  };

  function modFilename(filename: string) {
    const file = modDialogs.get(filename.toLowerCase());
    if (!file) throw new Error('Only indexed dialogue files in the active mod can be edited.');
    return file;
  }

  async function readLanguage(filename: string): Promise<LanguageFiles> {
    const file = modFilename(filename);
    const base = vanillaDialogs.get(file.toLowerCase());
    const [bytes, vanilla, dependencies] = await Promise.all([
      readFile(await checkedFile(mod, 'Dialog/' + file)),
      base ? checkedFile(content, 'Dialog/' + base).then(path => readFile(path)) : undefined,
      Promise.all(resources.layers.slice(0, -1).map(async (layer, index) => {
        try {
          const source = await layer.read('Dialog/' + file);
          return source ? {sourceId: 'dependency/' + index + '/Dialog/' + file, label: layer.modules[0]?.name ?? basename(layer.path), bytes: source} : undefined;
        } catch (error) {
          return {issue: (layer.modules[0]?.name ?? basename(layer.path)) + ' · Cannot read ' + file + ' · ' + String(error)};
        }
      })),
    ]);
    return {sourceId: 'mod/Dialog/' + file, bytes, revision: hash(bytes), vanilla, vanillaId: 'vanilla/Dialog/' + (base ?? file), dependencies: dependencies.flatMap(item => item?.bytes ? [{sourceId: item.sourceId, label: item.label, bytes: item.bytes}] : []),
      resourceNotes: dependencies.flatMap(item => item?.issue ? [item.issue] : [])};
  }

  async function readAsset(encoded: string): Promise<Uint8Array | undefined> {
    const route = decodeURIComponent(encoded);
    if (/[\\\0:]/.test(route) || route.slice(1).split('/').some(part => !part || part === '..' || part === '.')) return undefined;
    const definition = /^\/layers\/(\d+)\/portrait-definitions\/(Graphics\/(?:[^/]+\/)+Portraits\.xml)$/i.exec(route);
    if (definition) return resources.layers[Number(definition[1])]?.read(definition[2]);
    const emoji = /^\/layers\/(\d+)\/emoji\/(.+\.png)$/i.exec(route);
    if (emoji) return resources.layers[Number(emoji[1])]?.read('Graphics/Atlases/Gui/emoji/' + emoji[2]);
    const gui = /^\/layers\/(\d+)\/gui\/([^/]+\.png)$/i.exec(route);
    if (gui) return resources.layers[Number(gui[1])]?.read('Graphics/Atlases/Gui/' + gui[2]);
    const layer = /^\/layers\/(\d+)\/(portraits\.xml|fonts\/(.+\.fnt)|portraits\/(.+))$/i.exec(route);
    if (layer) {
      const source = resources.layers[Number(layer[1])];
      if (!source) return undefined;
      return source.read(layer[2] === 'portraits.xml' ? 'Graphics/Portraits.xml'
        : layer[3] ? 'Dialog/' + layer[3] : 'Graphics/Atlases/Portraits/' + layer[4]);
    }
    let path: string | undefined;
    if (route === '/portraits') path = 'Graphics/Portraits.xml';
    else if (/^\/atlas\/(?:Gui(?:\d+\.data|\.meta)|Portraits(?:\.meta|\/[\w /.-]+\.data))$/.test(route)) {
      path = 'Graphics/Atlases/' + route.slice('/atlas/'.length);
    } else if (/^\/fonts\/.+\.fnt$/i.test(route)) {
      const file = fonts.get(route.slice(7).toLowerCase());
      if (file) path = 'Dialog/' + file;
    } else if (/^\/font-textures\/.+\.png$/i.test(route)) {
      const name = route.slice('/font-textures/'.length);
      const virtualPath = 'Dialog/' + name;
      const key = virtualPath.toLowerCase();
      const pack = resources.layers.findLast(layer => layer.assets.has(key));
      if (pack) return pack.read(virtualPath);
      const file = fonts.get(name.toLowerCase());
      if (file) path = 'Dialog/' + file;
    }
    if (!path) return undefined;
    try {
      const file = await checkedFile(content, path);
      if ((await stat(file)).size > 80 * 1024 * 1024) throw new Error('Asset exceeds the preview size limit.');
      return await readFile(file);
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return undefined;
      throw error;
    }
  }

  let saveQueue: Promise<unknown> = Promise.resolve();
  function saveLanguage(filename: string, revision: string, bytes: Uint8Array) {
    const file = modFilename(filename);
    const task = saveQueue.then(async () => {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > 16 * 1024 * 1024) throw new Error('Invalid dialogue data.');
      const target = join(mod, 'Dialog', file);
      async function current() {
        try {
          if ((await checkedFile(mod, 'Dialog/' + file)) !== target || !(await lstat(target)).isFile()) throw conflict();
          const existing = await readFile(target);
          if (hash(existing) !== revision) throw conflict();
          return existing;
        } catch (error) {
          if (hasErrorCode(error, 'ENOENT')) throw conflict();
          throw error;
        }
      }
      const existing = await current();
      const nextRevision = hash(bytes);
      if (nextRevision === hash(existing)) return {revision};
      const temporary = join(mod, 'Dialog', '.' + file + '.' + randomUUID() + '.tmp');
      const handle = await open(temporary, 'wx', (await stat(target)).mode & 0o777);
      try {
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await current();
        await rename(temporary, target);
      } finally {
        await unlink(temporary).catch(() => {});
      }
      return {revision: nextRevision};
    });
    saveQueue = task.catch(() => {});
    return task;
  }

  return {info, readLanguage, readAsset, saveLanguage};
}
