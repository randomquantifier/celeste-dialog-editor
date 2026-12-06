import {readFile, readdir, realpath, stat} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, relative, sep} from 'node:path';
import {parse} from 'yaml';
import yauzl from 'yauzl';
import type {Entry, ZipFile} from 'yauzl';

type Requirement = {name: string; version?: string};
export type Module = Requirement & {required: Requirement[]; optional: Requirement[]};
export type PackMetadata = {path: string; directory: boolean; modules: Module[]; issue?: string};
export type Pack = PackMetadata & {assets: Map<string, string>; read: (name: string) => Promise<Uint8Array | undefined>};
const describeError = (error: unknown) => String(error);
const maxFile = 80 * 1024 * 1024;
const metadata = /^everest\.ya?ml$/i;
const asset = /^(?:Dialog\/(?:[^/]+\.txt|.+\.(?:fnt|png))|Graphics\/(?:(?:[^/]+\/)*Portraits\.xml|Atlases\/(?:Portraits|Gui\/emoji)\/.+\.png|Atlases\/Gui\/[^/]+\.png))$/i;
export const validAssetName = (name: string) => !/[\\\0:]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..');

export function parseModules(text: string): Module[] {
  const yaml: unknown = parse(text, {maxAliasCount: 0, schema: 'failsafe'});
  function requirement(value: unknown): Requirement | undefined {
    if (!value || typeof value !== 'object' || !('Name' in value) || typeof value.Name !== 'string' || !value.Name.trim()) return;
    const version = 'Version' in value && value.Version !== undefined && value.Version !== null ? String(value.Version) : undefined;
    return {name: value.Name.trim(), version};
  }
  function list(value: unknown) {
    return Array.isArray(value) ? value.flatMap(item => requirement(item) ?? []) : [];
  }
  return (Array.isArray(yaml) ? yaml : [yaml]).flatMap(value => {
    const module = requirement(value);
    return module ? [{...module, required: list(value.Dependencies), optional: list(value.OptionalDependencies)}] : [];
  });
}

function openZip(path: string) {
  return new Promise<ZipFile>((resolve, reject) => yauzl.open(path, {
    lazyEntries: true, autoClose: false, decodeStrings: false, validateEntrySizes: true,
  }, (error, zip) => error ? reject(error) : resolve(zip)));
}

function readZipEntry(zip: ZipFile, entry: Entry, limit: number) {
  if (entry.uncompressedSize > limit) throw new Error('Archive entry exceeds the size limit.');
  return new Promise<NodeJS.ReadableStream>((resolve, reject) =>
    zip.openReadStream(entry, (error, content) => error ? reject(error) : resolve(content)));
}

async function zipBytes(zip: ZipFile, entry: Entry, limit: number) {
  const stream = await readZipEntry(zip, entry, limit);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function scanZip(zip: ZipFile, visit: (name: string, entry: Entry) => boolean | Promise<boolean>) {
  await new Promise<void>((resolve, reject) => {
    zip.once('error', reject);
    zip.once('end', resolve);
    zip.on('entry', (entry: Entry) => {
      void Promise.resolve().then(() => {
        // Some Everest ZIPs contain Windows separators. Normalize before checking every path.
        const name = yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, entry.fileNameRaw, entry.extraFields, false);
        if (!validAssetName(name) || (entry.externalFileAttributes >>> 16 & 0xf000) === 0xa000) return true;
        return visit(name, entry);
      }).then(next => {if (next) zip.readEntry(); else resolve();}).catch(reject);
    });
    zip.readEntry();
  });
}

async function zipAssets(path: string) {
  const zip = await openZip(path);
  const entries = new Map<string, {entry: Entry; name: string}>();
  try {
    await scanZip(zip, (name, entry) => {
      if (asset.test(name) && !entries.has(name.toLowerCase())) entries.set(name.toLowerCase(), {name, entry});
      return true;
    });
  } finally {zip.close();}
  return {
    assets: new Map([...entries].map(([key, file]) => [key, file.name])),
    async read(name: string) {
      const file = entries.get(name.toLowerCase());
      if (!file) return;
      const current = await openZip(path);
      try {return await zipBytes(current, file.entry, maxFile);}
      finally {current.close();}
    },
  };
}

export function contains(root: string, candidate: string) {
  const path = relative(root, candidate);
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

async function folderAssets(path: string) {
  const assets = new Map<string, string>();
  async function walk(folder: string, recursive: boolean) {
    const candidate = join(path, folder);
    const canonical = await realpath(candidate).catch(error => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
      throw error;
    });
    if (!canonical || (canonical !== path && !contains(path, canonical))) return;
    const items = await readdir(canonical, {withFileTypes: true});
    for (const item of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = folder ? folder + '/' + item.name : item.name;
      if (!validAssetName(name)) continue;
      if (item.isDirectory() && recursive && name.toLowerCase() !== 'graphics/atlases') await walk(name, true);
      if (item.isFile() && asset.test(name) && !assets.has(name.toLowerCase())) assets.set(name.toLowerCase(), name);
    }
  }
  await Promise.all([walk('Dialog', true), walk('Graphics', true), walk('Graphics/Atlases/Portraits', true),
    walk('Graphics/Atlases/Gui', false), walk('Graphics/Atlases/Gui/emoji', true)]);
  return {assets, async read(name: string) {
    const file = assets.get(name.toLowerCase());
    if (!file) return;
    const canonical = await realpath(join(path, file));
    if (!contains(path, canonical)) throw new Error('Asset is outside its resource pack.');
    if ((await stat(canonical)).size > maxFile) throw new Error('Asset exceeds the size limit.');
    return readFile(canonical);
  }};
}

export async function discoverMetadata(path: string): Promise<PackMetadata> {
  const canonical = await realpath(path);
  const info = await stat(canonical);
  const directory = info.isDirectory();
  if (!directory && (!info.isFile() || !/\.zip$/i.test(canonical))) throw new Error('Select a resource directory or ZIP.');
  try {
    let bytes: Uint8Array | undefined;
    if (directory) {
      const names = await readdir(canonical, {withFileTypes: true});
      const manifest = names.find(name => name.isFile() && metadata.test(name.name));
      if (manifest) {
        const filename = await realpath(join(canonical, manifest.name));
        if (!contains(canonical, filename)) throw new Error('Metadata is outside its resource pack.');
        if ((await stat(filename)).size > 1024 * 1024) throw new Error('Metadata exceeds the size limit.');
        bytes = await readFile(filename);
      }
    } else {
      const zip = await openZip(canonical);
      try {
        await scanZip(zip, async (name, entry) => {
          if (!metadata.test(name)) return true;
          bytes = await zipBytes(zip, entry, 1024 * 1024);
          return false;
        });
      } finally {zip.close();}
    }
    const modules = bytes ? parseModules(new TextDecoder('utf-8', {fatal: true}).decode(bytes)) : [];
    if (bytes && !modules.length) throw new Error('Everest metadata declares no modules.');
    return {path: canonical, directory, modules};
  } catch (error) {
    return {path: canonical, directory, modules: [], issue: basename(canonical) + ' · ' + describeError(error)};
  }
}

async function mountPack(source: PackMetadata): Promise<Pack> {
  const store = source.directory ? await folderAssets(source.path) : await zipAssets(source.path);
  return {...source, ...store};
}

function versionParts(version?: string): number[] {
  const match = version && /^\d+(?:\.\d+){0,3}(?=$|[-+])/.exec(version);
  if (!match) return [];
  return match[0].split('.').map(Number);
}

function compareVersion(a?: string, b?: string) {
  const av = versionParts(a), bv = versionParts(b);
  for (let i = 0; i < 4; i++) if ((av[i] ?? -1) !== (bv[i] ?? -1)) return (av[i] ?? -1) - (bv[i] ?? -1);
  return 0;
}

export function compatible(required?: string, installed?: string) {
  if (!required) return true;
  const wanted = versionParts(required), current = versionParts(installed);
  if (current[0] === 0 && current[1] === 0) return true;
  if (!wanted.length || !current.length) return required === installed;
  return wanted[0] === current[0] && compareVersion(installed, required) >= 0;
}

export function resolvePacks(active: PackMetadata, available: PackMetadata[], extras: PackMetadata[] = []) {
  const index = new Map<string, {pack: PackMetadata; module: Module}[]>();
  const diagnostics = new Set<string>();
  const mounted = new Set<PackMetadata>();
  const selected = new Map<string, {pack: PackMetadata; module: Module}>();
  const stack: PackMetadata[] = [];
  const layers: PackMetadata[] = [];
  for (const source of new Set([active, ...available, ...extras])) {
    for (const module of source.modules) {
      const candidates = index.get(module.name) ?? [];
      candidates.push({pack: source, module});
      index.set(module.name, candidates);
    }
  }
  function visit(source: PackMetadata) {
    if (stack.includes(source)) {
      diagnostics.add('Dependency cycle · ' + [...stack.slice(stack.indexOf(source)), source]
        .map(item => item.modules[0]?.name ?? basename(item.path)).join(' → '));
      return;
    }
    if (mounted.has(source)) return;
    stack.push(source);
    for (const module of source.modules) {
      if (!selected.has(module.name)) selected.set(module.name, {pack: source, module});
      for (const [requirements, optional] of [[module.required, false], [module.optional, true]] as const) {
        for (const requirement of requirements) {
          if (source.modules.some(item => item.name === requirement.name) || ['Celeste', 'Everest', 'EverestCore'].includes(requirement.name)) continue;
          const candidates = index.get(requirement.name) ?? [];
          const previous = selected.get(requirement.name);
          const matches = candidates.filter(item => compatible(requirement.version, item.module.version))
            .sort((a, b) => compareVersion(b.module.version, a.module.version) || a.pack.path.localeCompare(b.pack.path));
          const match = previous ?? matches[0];
          const owner = module.name + (optional ? ' optional' : '');
          if (!candidates.length) {
            if (!optional) diagnostics.add(owner + ' · Missing dependency ' + requirement.name + (requirement.version ? ' ' + requirement.version : ''));
          } else if (!match || !compatible(requirement.version, match.module.version)) {
            diagnostics.add(owner + ' · ' + requirement.name + ' requires ' + requirement.version + ', found ' +
              (previous ? previous.module.version ?? 'unknown version' : candidates.map(item => item.module.version ?? 'unknown version').join(', ')));
          } else {
            if (candidates.length > 1) diagnostics.add('Duplicate module ' + requirement.name + ' · using ' + basename(match.pack.path) + ' ' + (match.module.version ?? ''));
            visit(match.pack);
          }
        }
      }
    }
    stack.pop();
    mounted.add(source);
    layers.push(source);
  }
  visit(active);
  for (const extra of extras) visit(extra);
  const explicit = new Set([...extras, active]);
  return {layers: [...layers.filter(layer => !explicit.has(layer)), ...new Set(extras.filter(extra => extra !== active)), active],
    diagnostics: [...diagnostics]};
}

async function mapLimited<T, R>(items: readonly T[], concurrency: number, action: (item: T) => Promise<R>) {
  const results: R[] = [];
  let cursor = 0;
  await Promise.all(Array.from({length: Math.min(items.length, concurrency)}, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await action(items[index]);
    }
  }));
  return results;
}

export async function discoverPacks(content: string, activePath: string, extras: string[] = []) {
  const mods = join(dirname(content), 'Mods');
  const names = await readdir(mods, {withFileTypes: true}).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const active = await discoverMetadata(activePath);
  const warnings: string[] = active.issue ? [active.issue] : [];
  const discoveryLog: string[] = [];
  const manual: PackMetadata[] = [];
  const known = new Set([active.path]);
  for (const path of extras) {
    try {
      const item = await discoverMetadata(path);
      if (known.has(item.path)) continue;
      known.add(item.path);
      if (item.issue) warnings.push(item.issue);
      manual.push(item);
    } catch (error) {warnings.push(basename(path) + ' · ' + describeError(error));}
  }

  const available: PackMetadata[] = [];
  const candidates = names
    .filter(name => name.isDirectory() || (name.isFile() && /\.zip$/i.test(name.name)))
    .sort((a, b) => a.name.localeCompare(b.name)).map(name => join(mods, name.name))
    .filter(path => !known.has(path));
  const discovered = await mapLimited(candidates, 16, async path => {
    try {return {item: await discoverMetadata(path)};}
    catch (error) {return {issue: basename(path) + ' · ' + describeError(error)};}
  });
  for (const {item, issue} of discovered) {
    if (issue) discoveryLog.push(issue);
    if (!item) continue;
    if (item.issue) discoveryLog.push(item.issue);
    if (item.modules.length && !known.has(item.path)) {
      known.add(item.path);
      available.push(item);
    }
  }

  const plan = resolvePacks(active, available, manual);
  const mounted = await mapLimited(plan.layers, 6, async source => {
    try {return {pack: await mountPack(source)};}
    catch (error) {
      const warning = basename(source.path) + ' · Asset indexing failed · ' + describeError(error);
      const pack = source === active ? {...source, assets: new Map<string, string>(), read: async () => undefined} : undefined;
      return {warning, pack};
    }
  });
  const layers: Pack[] = [];
  for (const {pack, warning} of mounted) {
    if (warning) warnings.push(warning);
    if (pack) layers.push(pack);
  }
  return {layers, warnings: [...plan.diagnostics, ...warnings], discoveryLog,
    manual: await Promise.all(extras.map(path => realpath(path).catch(() => path)))};
}
