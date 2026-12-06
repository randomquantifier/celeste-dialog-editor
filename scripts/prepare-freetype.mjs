import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const pin = JSON.parse(await readFile(new URL('../src-tauri/native/freetype/source.json', import.meta.url)));
const cache = new URL('../src-tauri/native-cache/', import.meta.url);
const name = `freetype-${pin.version}.tar.gz`;
const destination = new URL(name, cache);
const limit = 8 * 1024 * 1024;

function verified(bytes) {
  return bytes.length <= limit && createHash('sha256').update(bytes).digest('hex') === pin.sha256;
}

async function localArchive(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > limit) throw new Error('Invalid FreeType source archive size');
  return readFile(path);
}

async function download() {
  const response = await fetch(pin.archive, {redirect: 'error', signal: AbortSignal.timeout(60_000)});
  if (!response.ok) throw new Error(`FreeType source download failed (${response.status})`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error('FreeType source archive exceeds the size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

const cached = await localArchive(destination).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (!cached || !verified(cached)) {
  const local = process.env.CELESTE_FREETYPE_ARCHIVE;
  const bytes = await (local ? localArchive(local) : download());
  if (!verified(bytes)) throw new Error(`FreeType ${pin.version} source SHA-256 mismatch`);
  await mkdir(cache, {recursive: true});
  const temporary = await mkdtemp(new URL('.freetype-', cache));
  try {
    const path = join(temporary, name);
    await writeFile(path, bytes, {flag: 'wx'});
    await rename(path, destination);
  } finally {
    await rm(temporary, {recursive: true});
  }
}
console.log(`Verified FreeType ${pin.version} source (${pin.sha256})`);
