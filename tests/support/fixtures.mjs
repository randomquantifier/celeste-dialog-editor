import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {crc32, deflateSync} from 'node:zlib';

async function write(root, path, data) {
  const file = join(root, path);
  await mkdir(dirname(file), {recursive: true});
  await writeFile(file, data);
}

function atlas(sheet, regions) {
  const string = text => Buffer.concat([Buffer.from([Buffer.byteLength(text)]), Buffer.from(text)]);
  const shorts = values => {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => bytes.writeInt16LE(value, index * 2));
    return bytes;
  };
  return Buffer.concat([Buffer.alloc(9), shorts([1]), string(sheet), shorts([regions.length]),
    ...regions.flatMap(([key, x, width, height]) => [string(key), shorts([x, 0, width, height, 0, 0, width, height])])]);
}

function texture(width, height, pixel) {
  const header = Buffer.alloc(9);
  header.writeInt32LE(width, 0);
  header.writeInt32LE(height, 4);
  header[8] = 1;
  const runs = [];
  let color;
  let count = 0;
  const flush = () => {
    if (count) runs.push(count, color[3], ...(color[3] ? [color[2], color[1], color[0]] : []));
  };
  for (let index = 0; index < width * height; index++) {
    const next = pixel(index % width, Math.floor(index / width));
    if (count === 255 || next !== color) {
      flush();
      color = next;
      count = 0;
    }
    count++;
  }
  flush();
  return Buffer.concat([header, Buffer.from(runs)]);
}

const white = [255, 255, 255, 255];
const clear = [0, 0, 0, 0];
const red = [219, 44, 70, 255];
const purple = [47, 31, 63, 255];
const green = [45, 180, 117, 255];

function sprite(name) {
  return `<portrait_${name} path="${name}/"><Center/><Loop id="idle_normal" path="normal" frames="0"/></portrait_${name}>`;
}

export async function createContent(root) {
  // These game-format fixtures are generated from geometric shapes and invented metrics.
  // The directory name and the asset keys exercise the same discovery and decoding path as the game.
  const installation = join(root, 'Fixture Game');
  const content = join(installation, 'Content');
  const mods = join(installation, 'Mods');
  const letters = [...new Set(Array.from({length: 224}, (_, index) => String.fromCodePoint(index + 32))
    .concat([...'中文，！？”“。😀']))];
  const advance = character => character === ' ' ? 13 : /[ilI.,!'’]/.test(character) ? 13 : /[A-Z]/.test(character) ? 29 : 25;
  const font = '<font><info face="Renogare" size="64"/><common lineHeight="65"/>' +
    '<pages><page id="0" file="fixture-font.png"/></pages><chars>' + letters.map((character, index) =>
      `<char id="${character.codePointAt(0)}" x="${index * 24}" y="0" width="12" height="30" xoffset="0" yoffset="15" xadvance="${advance(character)}" page="0"/>`
    ).join('') + '</chars></font>';
  const solid = (width, height, color) => texture(width, height, () => color);
  await Promise.all([
    write(content, 'Dialog/english.txt', 'LANGUAGE=english,English\nFONT=Renogare,64\nFILE_DEFAULT=Player\n'),
    write(content, 'Dialog/french.txt', 'LANGUAGE=french,French\nFONT=Renogare,64\nFILE_DEFAULT=Personne\n'),
    write(content, 'Dialog/spanish.txt', 'LANGUAGE=spanish,Spanish\nFONT=Renogare,64\n'),
    write(content, 'Dialog/Fonts/fixture.fnt', font),
    write(content, 'Graphics/Atlases/Gui.meta', atlas('Gui0', [
      ['fixture-font', 0, letters.length * 24, 32], ['emoji/fixture', letters.length * 24, 18, 18],
    ])),
    write(content, 'Graphics/Atlases/Gui0.data', texture(letters.length * 24 + 18, 32, (x, y) => {
      if (x >= letters.length * 24) return green;
      const index = Math.floor(x / 24), local = x % 24;
      return letters[index] !== ' ' && local < 12 && y < 28 && (local < 3 || y < 4 || y > 23 ||
        ((index >> (Math.floor(y / 5) % 5)) & 1) && local > 7) ? white : clear;
    })),
    write(content, 'Graphics/Portraits.xml', '<Sprites>' + sprite('madeline') + '</Sprites>'),
    write(content, 'Graphics/Atlases/Portraits.meta', atlas('Portraits', [
      ['madeline/normal0', 0, 144, 144], ['textbox/default', 0, 1688, 272],
    ])),
    write(content, 'Graphics/Atlases/Portraits/madeline/normal0.data',
      texture(144, 144, (x, y) => (x - 72) ** 2 + (y - 72) ** 2 < 70 ** 2 ? red : clear)),
    write(content, 'Graphics/Atlases/Portraits/textbox/default.data', solid(1688, 272, purple)),
    write(mods, 'FixtureDependency/everest.yaml', '- Name: FixtureDependency\n  Version: 1.0.0\n'),
    write(mods, 'FixtureDependency/Dialog/English.txt', 'FIXTURE_GREETING=Dependency text :fixture:\n'),
  ]);
  return content;
}

export async function createMod(root, name, files, dependencies = []) {
  const mod = join(root, name);
  const metadata = '- Name: ' + name.replaceAll(' ', '') + '\n  Version: 1.0.0\n' +
    (dependencies.length ? '  Dependencies:\n' + dependencies.map(id => '    - Name: ' + id + '\n      Version: 1.0.0\n').join('') : '');
  await Promise.all([
    write(mod, 'everest.yaml', metadata),
    ...Object.entries(files).map(([file, source]) => write(mod, 'Dialog/' + file, source)),
  ]);
  return mod;
}

export async function addFixtureFont(mod, {name = 'coverage', text = '☃𐀀', size = 64, page = true} = {}) {
  const xml = '<font><info face="Renogare" size="' + size + '"/><common lineHeight="65"/>' +
    '<pages><page id="0" file="' + name + '.png"/></pages><chars>' + [...text].map(character =>
      `<char id="${character.codePointAt(0)}" x="0" y="0" width="16" height="16" xoffset="0" yoffset="15" xadvance="24" page="0"/>`
    ).join('') + '</chars></font>';
  await write(mod, 'Dialog/Fonts/' + name + '.fnt', xml);
  if (!page) return;
  function chunk(type, bytes) {
    const body = Buffer.concat([Buffer.from(type), bytes]);
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(16);
  header.writeUInt32BE(16, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc(16 * 65, 255);
  for (let row = 0; row < 16; row++) pixels[row * 65] = 0;
  await write(mod, 'Dialog/Fonts/' + name + '.png', Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]));
}
