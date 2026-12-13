import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {crc32, deflateSync} from 'node:zlib';
import {readFont} from '../../src/core/dialogue.ts';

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

function bitmapFont(face, pages, glyphs, size = 64, lineHeight = 65) {
  return `<font><info face="${face}" size="${size}"/><common lineHeight="${lineHeight}"/><pages>` +
    pages.map((file, id) => `<page id="${id}" file="${file}"/>`).join('') + '</pages><chars>' +
    glyphs.map(({character, page = 0, x = 0, width = 8, advance = 24, dx = 0, dy = 15}) =>
      `<char id="${character.codePointAt(0)}" x="${x}" y="0" width="${width}" height="16" xoffset="${dx}" yoffset="${dy}" xadvance="${advance}" page="${page}"/>`
    ).join('') + '</chars></font>';
}

function bitmapPage(visible = true) {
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
  for (let row = 0; row < 16; row++) {
    pixels[row * 65] = 0;
    if (!visible) for (let i = 4; i < 65; i += 4) pixels[row * 65 + i] = 0;
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function addFixtureFont(mod, {name = 'coverage', file = 'fixture', text = '☃𐀀', size = 64, page = true} = {}) {
  const xml = bitmapFont('Renogare', [name + '.png'], [...text].map(character => ({character, width: 16})), size);
  await write(mod, 'Dialog/Fonts/' + file + '.fnt', xml);
  if (page) await write(mod, 'Dialog/Fonts/' + name + '.png', bitmapPage());
}

export async function addFontGeneratorFixture(content, dependency, mod) {
  const face = 'Noto Sans CJK SC Medium';
  const descriptor = 'Dialog/Fonts/chinese.fnt';
  const font = (page, character) => bitmapFont(face, [page], [{character}], 64, 64)
    .replace('lineHeight="64"', 'lineHeight="64" base="51"');
  await Promise.all([
    write(content, descriptor, font('generator-base.png', 'A')),
    write(content, 'Dialog/Fonts/generator-base.png', bitmapPage()),
    write(dependency, descriptor, font('generator-supplement.png', 'V')),
    write(dependency, 'Dialog/Fonts/generator-supplement.png', bitmapPage()),
    write(dependency, 'Dialog/Generator.txt', 'INSERT=𠀀\n'),
    write(mod, 'Dialog/Generator.txt', 'LANGUAGE=generator,Generator\nFONT=' + face + ',64\nFIRST=AV{+INSERT}:fixture:\nSECOND=B\n'),
  ]);
}

export function fixtureZip(entries) {
  const chunks = [], directory = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const filename = Buffer.from(name), bytes = Buffer.from(value);
    const crc = crc32(bytes);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    chunks.push(local, filename, bytes);
    directory.push(central, filename);
    offset += local.length + filename.length + bytes.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, central, end]);
}

export async function addFontCompatibilityFixture(content, mod) {
  const face = 'Fixture Custom';
  const unicode = 'Fixture Unicode';
  const descriptor = 'Dialog/Type/primary.fnt';
  const packed = 'fixture-font.png';
  const gui = 'atlas-page.png';
  const page = bitmapPage();
  const transparent = bitmapPage(false);
  const language = (id, face, body) => `LANGUAGE=${id},${id}\nFONT=${face},64\n${body}\n`;
  await Promise.all([
    write(mod, 'everest.yaml', '- Name: ReviewMod\n  Version: 1.0.0\n  Dependencies:\n' +
      '    - Name: FixtureDependency\n      Version: 1.0.0\n    - Name: FontDependency\n      Version: 1.0.0\n'),
    write(mod, 'Dialog/Font Check.txt', language('font-check', face, 'FONT_CHECK=ABCDEF')),
    write(mod, 'Dialog/Effects Check.txt', language('effects-check', 'Fixture Effects',
      'EFFECTS_CHECK={femto_caseshift}{femto_obfuscated 0}K{/femto_obfuscated}A{/femto_caseshift}')),
    write(mod, 'Dialog/Type/effects.fnt', bitmapFont('Fixture Effects', ['effects.png'], [
      {character: 'K', width: 7, advance: 30}, {character: 'T', width: 7, advance: 42, dx: 3},
      {character: 'A', width: 10, advance: 24},
    ])),
    write(mod, 'Dialog/Type/effects.png', page),
    write(mod, 'Dialog/Unicode Check.txt', 'LANGUAGE=unicode-check,Unicode Check\nFONT=' + unicode + ',40.5\n' +
      'UNICODE_CHECK=A𠀀{big}𐀀{/big}𠮷{break}𠀀A\n'),
    write(mod, 'Dialog/Unicode Inherited.txt', 'FONT=' + unicode + ',48.5\nUNICODE_INHERITED=A𠀀{^ 1.5}𐀀{/^}\n'),
    write(mod, 'Dialog/Type/unicode.png', page),
    write(mod, 'Dialog/Type/unicode32.fnt', bitmapFont(unicode, ['unicode.png'], [{character: 'A'}], 32, 33)),
    write(mod, 'Dialog/Type/unicode64.fnt', bitmapFont(unicode, ['unicode.png'], [
      {character: 'A', advance: 36}, {character: '𠀀', advance: 44, width: 12, dx: 2, dy: 20},
      {character: '𐀀', advance: 20, width: 6, dx: 2, dy: 25},
    ], 64, 64)),
    write(mod, 'Dialog/Type/unicode96.fnt', bitmapFont(unicode, ['unicode.png'], [
      {character: '𐀀', advance: 60, width: 14, dx: 3, dy: 4},
    ], 96, 82)),
    write(join(content, '..', 'Mods'), 'font-dependency.zip', fixtureZip([
      ['everest.yaml', '- Name: FontDependency\n  Version: 1.0.0\n'],
      ['Dialog/Unicode Inherited.txt', 'LANGUAGE=unicode-inherited,Inherited\nFONT=' + unicode + ',32\n'],
      [descriptor, bitmapFont(face, [gui, 'pages/overlay.png', packed, 'pages/second.png'], [
        {character: 'A'}, {character: 'B', page: 1}, {character: 'E', page: 2, x: 24},
        {character: 'F', page: 3},
      ])],
      ['Dialog/Type/alternate.fnt', bitmapFont(face, ['alternate.png'], [{character: 'D'}])],
      ['Dialog/Type/alternate.png', page],
      ['Dialog/Type/' + gui, transparent],
      ['Dialog/Type/' + packed, transparent],
      ['Graphics/Atlases/Gui/' + gui, transparent],
      ['Dialog/Type/pages/overlay.png', transparent],
      ['Dialog/Type/pages/second.png', page],
    ])),
    write(mod, descriptor, bitmapFont(face, ['active.png'], [{character: 'A', advance: 60}, {character: 'C'}])),
    write(mod, 'Graphics/Atlases/Gui/' + gui, page),
    write(mod, 'Dialog/Type/active.png', page),
    write(mod, 'Dialog/Type/pages/overlay.png', page),
    ...['Missing', 'Corrupt', 'Bounds'].flatMap(kind => {
      const name = 'Fixture ' + kind;
      return [
        write(mod, 'Dialog/' + kind + '.txt', language(kind.toLowerCase(), name, 'FONT_' + kind.toUpperCase() + '=Z')),
        write(mod, 'Dialog/Type/' + kind + '.fnt', bitmapFont(name, [kind + '.png'], [
          {character: 'Z', x: kind === 'Bounds' ? 12 : 0},
        ])),
      ];
    }),
    write(mod, 'Graphics/Atlases/Gui/Corrupt.png', 'invalid PNG'),
    write(mod, 'Dialog/Type/Corrupt.png', page),
    write(mod, 'Dialog/Type/Bounds.png', page),
  ]);
}

export async function addFontLabFixture(results, content, mod) {
  const path = 'Dialog/Fonts/font-lab.fnt';
  async function resources(folder, virtual = path) {
    const descriptor = await readFile(join(results, folder, path));
    const font = readFont(descriptor.toString(), path);
    const pages = [...font.pages.values()];
    if (!pages.every(name => /^(?:font-lab|fontlab-[0-9a-f]{24})_\d+\.png$/.test(name))) {
      throw new Error('Expected font-lab test atlas pages in ' + folder);
    }
    return [[virtual, descriptor], ...await Promise.all(pages.map(async name =>
      [dirname(virtual) + '/' + name, await readFile(join(results, folder, dirname(path), name))]))];
  }
  const [base, first, second, standalone] = await Promise.all([
    resources('base'), resources('round1'), resources('round2'), resources('otc-face-1', 'Dialog/FontLab/font-lab.fnt'),
  ]);
  await Promise.all([
    ...base.map(([name, bytes]) => write(content, name, bytes)),
    ...[...second, ...standalone].map(([name, bytes]) => write(mod, name, bytes)),
    write(join(content, '..', 'Mods'), 'FontLab.zip', fixtureZip([
      ['everest.yaml', '- Name: FontLabSupplement\n  Version: 1.0.0\n'], ...first,
    ])),
    write(mod, 'everest.yaml', '- Name: ReviewMod\n  Version: 1.0.0\n  Dependencies:\n    - Name: FontLabSupplement\n      Version: 1.0.0\n'),
    write(mod, 'Dialog/Font Lab.txt', 'LANGUAGE=font-lab,Font Lab\nFONT=Celeste Lab,64\n' +
      'LAB_EFFECT=AVÁ Toé jg {big}𠀀🙂{/big}\nLAB_MISSING=A' + String.fromCodePoint(0x10fffd) + '\n'),
    write(mod, 'Dialog/Font Lab Standalone.txt', 'LANGUAGE=font-lab-standalone,Font Lab Standalone\n' +
      'FONT=Celeste Lab Alternate,64\nLAB_STANDALONE=A🙂\n'),
  ]);
}

export function benchmarkDialogue(count, denseEffects = false, warningFixture = false) {
  const longText = '[MADELINE left normal]{~}' + 'A longer line of dialogue and text.{n}'.repeat(35) + '{/~}';
  const effectText = ('{^ .75}{~}{femto_obfuscated 40 full}A longer line of text. ' +
    '{/femto_obfuscated}{femto_caseshift}More words and characters.{/femto_caseshift}{/~}{/^}{n}').repeat(35);
  return Array.from({length: count}, (_, i) => 'ENTRY_' + i + '=' +
    (i === 1 ? longText : i === 2 && denseEffects ? effectText : 'Some short text.') +
    (warningFixture ? ' Hello，friend！' : '')).join('\r\n');
}
