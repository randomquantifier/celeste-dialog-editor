import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {compile, mergeFontLayers, originAtGlyph, portraitAt, positionAtSource, positionsAtSource, readFont, readLanguage, resolveEntry, selectFont} from '../src/core/dialogue.ts';
import {DialogueDocument} from '../src/core/document.ts';
import {animationFrames, decodeData, readAtlas} from '../src/core/atlas.ts';

import {gameContent, MissingPrerequisite, readable, realResources, testPrerequisites} from './support/real-resources.mjs';

const root = process.env.CELESTE_DIALOG_DIR;
const content = process.env.CELESTE_CONTENT_DIR;
const fixtureFont = {
  file: 'fixture.fnt', size: 64, lineHeight: 64, face: 'Renogare', pages: new Map(),
  glyphs: new Map([...new Set('ABCMadeline .#=')].map(character => {
    const id = character.charCodeAt(0);
    return [id, {id, advance: 20, kerning: new Map()}];
  })),
};

test('page and character seek retain layout, portrait, color, effects and wait timing', () => {
  const source = '\uFEFFLANGUAGE=english,English\r\nFONT=Renogare,64\r\n' +
    '  # comment\r\nINSERT=A=B\r\nENTRY=\r\n  [MADELINE left normal]\r\n' +
    '  {~}{# ff0000}A{n}\r\n  {*}{0.5}B{/*}{break}\r\n  C{/~}{#}{n}{+INSERT}\r\n';
  const language = readLanguage(source);
  assert.equal(resolveEntry(language, 'entry', new Set()), '{portrait MADELINE left normal}{~}{# ff0000}A{n}{*}{0.5}B{/*}{break}C{/~}{#}{n}A=B');
  const {pages} = compile(language, 'entry', fixtureFont);
  assert.equal(pages.length, 2);
  const [a, b] = pages[0].glyphs;
  assert.deepEqual([a.x, a.y, b.x, b.y], [0, 0, 0, 64]);
  assert.equal(a.at, 0);
  assert.ok(b.at >= 0.5);
  assert.equal(b.color, '#ff0000');
  assert.equal(b.shake, true);
  assert.equal(portraitAt(pages[0], b.at).portrait.sprite, 'madeline');
  assert.equal(portraitAt(pages[1], 0).portrait.sprite, 'madeline');
  assert.equal(pages[1].glyphs[0].wave, true);
  assert.equal(pages[1].glyphs[1].wave, false);
  assert.equal(pages[1].glyphs[1].color, '#d3d3d3');
  assert.deepEqual([pages[0].width, pages[0].height], [20, 128]);
});

test('inline emoji renders as one glyph with a source span through dialogue references', () => {
  const source = 'ENTRY=A{~}{+INNER}{/~}B\nINNER=:phone:\n';
  const language = readLanguage(source);
  language.split = /([\s{}:])/;
  const score = compile(language, 'ENTRY', fixtureFont, undefined, {}, name =>
    name === 'phone' ? {width: 199, height: 199} : undefined);
  const [a, image, b] = score.pages[0].glyphs;
  assert.equal(image.emoji, 'phone');
  assert.equal(image.wave, true);
  assert.equal(image.x, a.metric.advance);
  assert.equal(b.x, image.x + fixtureFont.lineHeight);
  assert.equal(b.wave, false);
  assert.equal(source.slice(image.origin.source.from, image.origin.source.to), ':phone:');
  const [call] = image.origin.via;
  assert.equal(source.slice(call.source.from, call.source.to), '{+INNER}');
  const fromCursor = positionAtSource(score, call.source.sourceId, call.source.from + 2);
  assert.equal(fromCursor.glyph, 1);
  assert.equal(score.diagnostics.size, 0);
});

test('supplementary glyphs retain insert, formatting, emoji, and runtime source positions', () => {
  const raw = 'FILE_DEFAULT=A\nENTRY={~}{+INNER}{/~}:phone:{savedata name}\nINNER=𠀀';
  const language = readLanguage(raw);
  const id = '𠀀'.codePointAt(0);
  const font = {...fixtureFont, glyphs: new Map([...fixtureFont.glyphs, [id, {id, advance: 20, kerning: new Map()}]])};
  const score = compile(language, 'ENTRY', font, undefined, {playerName: '𠀀'},
    name => name === 'phone' ? {width: 12, height: 16} : undefined);
  const [insert, emoji, runtime] = score.pages[0].glyphs;
  assert.deepEqual([insert.character, insert.wave, emoji.emoji, runtime.character, runtime.wave],
    ['𠀀', true, 'phone', '𠀀', false]);
  const source = origin => raw.slice(origin.from, origin.to);
  assert.equal(source(insert.origin.source), '𠀀');
  assert.equal(source(insert.origin.via[0].source), '{+INNER}');
  assert.equal(source(runtime.origin.via[0].source), '{savedata name}');
  assert.deepEqual([...score.diagnostics], []);
});

test('font sprites use sequence repetitions and packed RGBA data', () => {
  assert.deepEqual(animationFrames('0-2,4*2,9'), [0, 1, 2, 4, 4, 9]);
  const bytes = Uint8Array.of(3, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 2, 128, 0, 32, 128);
  const data = decodeData(bytes);
  assert.deepEqual([...data.rgba], [0, 0, 0, 0, 255, 64, 0, 128, 255, 64, 0, 128]);
  assert.throws(() => decodeData(bytes.slice(0, -1)), /Truncated/);
});

function readExport(bytes) {
  let offset = 0;
  function string() {
    let length = 0;
    for (let shift = 0; ; shift += 7) {
      if (offset >= bytes.length || shift >= 28) throw new Error('Invalid export string');
      const byte = bytes[offset++];
      length |= (byte & 127) << shift;
      if (byte < 128) break;
    }
    if (offset + length > bytes.length) throw new Error('Truncated export string');
    const value = bytes.toString('utf8', offset, offset + length);
    offset += length;
    return value;
  }
  const id = string();
  string(); // Label
  string(); // Icon
  offset += 4; // Order
  const face = string();
  const size = bytes.readFloatLE(offset);
  offset += 4;
  const split = string(), commas = string(), periods = string();
  offset += 8; // Line and word counts
  const count = bytes.readInt32LE(offset);
  offset += 4;
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    entries.set(string().toLowerCase(), string());
    string(); // Cleaned text
  }
  return {id, face, size, split, commas, periods, entries};
}

test('supplied corpus matches shipped exports and compiles against each language’s bitmap metrics', {skip: !realResources && 'Set CELESTE_TEST_REAL=1 to opt in'}, async context => {
  const input = await testPrerequisites(context, async () => {
    await readable(root, 'CELESTE_DIALOG_DIR');
    const fontsDir = join(root, 'Fonts');
    await readable(fontsDir);
    const files = (await readdir(root)).filter(file => file.endsWith('.txt'));
    const fonts = (await readdir(fontsDir)).filter(file => file.endsWith('.fnt'));
    if (!fonts.length || files.length < 10) throw new MissingPrerequisite('The corpus needs ten dialogue files and bitmap font definitions');
    await Promise.all(files.flatMap(file => [readable(join(root, file)), readable(join(root, file + '.export'))]));
    await Promise.all(fonts.map(file => readable(join(fontsDir, file))));
    return {fontsDir, files, fonts};
  });
  if (!input) return;
  const {fontsDir, files} = input;
  const fonts = await Promise.all(input.fonts.map(async file =>
    readFont(await readFile(join(fontsDir, file), 'utf8'), file)));
  assert.equal(files.length, 10);
  let total = 0;
  let glyphs = 0;
  let pages = 0;
  for (const file of files) {
    const source = await readFile(join(root, file));
    const document = DialogueDocument.fromBytes(file, source);
    assert.deepEqual(document.toBytes(), Uint8Array.from(source), file);
    const language = readLanguage(document);
    const font = selectFont(fonts, language.face, language.size);
    const exported = readExport(await readFile(join(root, file + '.export')));
    assert.deepEqual(
      [language.id, language.face, language.size, language.split.source, language.commas, language.periods],
      [exported.id, exported.face, exported.size, new RegExp(exported.split).source, exported.commas, exported.periods],
      file,
    );
    assert.equal(language.entries.size, exported.entries.size, file);
    for (const [id, text] of exported.entries) {
      assert.equal(resolveEntry(language, id, new Set()), text, file + ' ' + id);
    }
    let hadDiagnostics = 0;
    for (const id of language.entries.keys()) {
      const compiled = compile(language, id, font);
      hadDiagnostics += Number(compiled.diagnostics.size > 0);
      for (const page of compiled.pages) {
        assert.ok(Number.isFinite(page.end) && page.end >= 0, file + ' ' + id);
        assert.ok(Number.isFinite(page.width) && Number.isFinite(page.height), file + ' ' + id);
        let previous = -1;
        for (const glyph of page.glyphs) {
          assert.ok(glyph.at >= previous && glyph.at <= page.end, file + ' ' + id);
          assert.ok(Number.isFinite(glyph.x) && Number.isFinite(glyph.y), file + ' ' + id);
          assert.equal(font.glyphs.get(glyph.metric.id), glyph.metric);
          previous = glyph.at;
        }
        glyphs += page.glyphs.length;
      }
      pages += compiled.pages.length;
      total++;
    }
    const granny = compile(language, 'CH0_GRANNY', font);
    assert.ok(granny.pages.length >= 8 && granny.pages[0].glyphs.length > 5, file);
    assert.equal(portraitAt(granny.pages[0], 0).portrait.sprite, 'madeline', file);
    context.diagnostic(file + ' · ' + language.entries.size + ' IDs · ' + hadDiagnostics + ' with diagnostics');
  }
  context.diagnostic(total + ' entries, ' + pages + ' pages, ' + glyphs + ' glyph nodes');
});

test('installed atlas contains usable Renogare pages and vanilla portrait/textbox pixels', {skip: !realResources && 'Set CELESTE_TEST_REAL=1 to opt in'}, async context => {
  const root = await testPrerequisites(context, () => gameContent(content));
  if (!root) return;
  const directory = join(root, 'Graphics', 'Atlases');
  const gui = readAtlas(await readFile(join(directory, 'Gui.meta')), true);
  const guiPage = gui.get('renogare64_0');
  assert.ok(guiPage && gui.has('renogare192_0'));
  if (!await testPrerequisites(context, async () => {await readable(join(directory, guiPage.file)); return true;})) return;
  const guiPixels = decodeData(await readFile(join(directory, guiPage.file)));
  assert.ok(guiPage.x + guiPage.width <= guiPixels.width);
  assert.ok(guiPage.y + guiPage.height <= guiPixels.height);
  const portraits = readAtlas(await readFile(join(directory, 'Portraits.meta')), false);
  for (const key of ['madeline/normal00', 'madeline/normal04', 'textbox/madeline', 'textbox/default']) {
    const region = portraits.get(key);
    assert.ok(region, key);
    if (!await testPrerequisites(context, async () => {await readable(join(directory, region.file)); return true;})) return;
    const texture = decodeData(await readFile(join(directory, region.file)));
    assert.equal(texture.width, region.width, key);
    assert.equal(texture.height, region.height, key);
    assert.ok(texture.rgba.some((value, index) => index % 4 === 3 && value > 0), key);
  }
});

test('no-op bytes and isolated edits preserve encoding, BOM, mixed newlines and neighboring source', () => {
  const source = '  # Keep this\r\n A=  Alpha  \r\n  # inside\n\t{unknown tag} tail  \r' +
    '\n# between\n B=🍓 unchanged\r\n a=duplicate\n';
  const cases = [
    Buffer.from(source), Buffer.from('\uFEFF' + source),
    Buffer.from('\uFEFF' + source, 'utf16le'),
    Buffer.from('\uFEFF' + source, 'utf16le').swap16(),
  ];
  for (const bytes of cases) {
    const document = DialogueDocument.fromBytes('fixture.txt', bytes);
    assert.deepEqual(document.toBytes(), Uint8Array.from(bytes));
    assert.equal(document.updateEntry('B', document.entryText('B')), document);
    assert.equal(document.entryText('A'), 'duplicate');
    assert.deepEqual(document.entries.map(entry => entry.id), ['A', 'B', 'a']);
    const updated = document.editEntry('B', [{from: 3, to: 12, text: 'editée'}]);
    assert.equal(updated.text, source.replace('unchanged', 'editée'));
    const reopened = DialogueDocument.fromBytes('fixture.txt', updated.toBytes());
    assert.equal(reopened.encoding, document.encoding);
    assert.equal(reopened.hasBom, document.hasBom);
    assert.equal(reopened.entryText('B'), '🍓 editée');
    assert.equal(reopened.entryText('A'), 'duplicate');
    assert.equal(document.entryText('B'), '🍓 unchanged');
    assert.throws(() => document.editEntry('B', [{from: 0, to: 1, text: ''}]), /invalid Unicode/);
  }
  const document = DialogueDocument.fromText('comments.txt', 'ONE=  First  \r\n  # keep\r\n  {unknown} Last  \r\nTWO=Keep');
  const one = document.entryText('ONE');
  const from = one.indexOf('Last');
  assert.equal(document.editEntry('ONE', [{from, to: from + 4, text: 'New'}]).text,
    'ONE=  First  \r\n  # keep\r\n  {unknown} New  \r\nTWO=Keep');
  assert.throws(() => document.editEntry('ONE', [{from: 0, to: one.length + 1, text: ''}]), /within/);
  assert.throws(() => DialogueDocument.fromBytes('invalid.txt', Uint8Array.of(0xff)), /encoding|encoded/i);
});

test('savedata uses localized defaults, a case-insensitive substring collision and explicit overrides', () => {
  const language = readLanguage('FILE_DEFAULT=Celeste\nTHEO_SISTER_NAME=Alex\nTHEO_SISTER_ALT_NAME=Maddy\n' +
    'ALEX={savedata TheoSisterName}\nD={savedata Name}{n}{+ALEX}');
  const chars = 'CelesteAlexMadyRoNr';
  const glyphs = new Map([...chars].map(char => [char.charCodeAt(0), {id: char.charCodeAt(0), advance: 20, kerning: new Map()}]));
  const font = {...fixtureFont, glyphs};
  const renderText = context => compile(language, 'D', font, undefined, context).pages
    .flatMap(page => page.glyphs).map(glyph => glyph.character).join('');
  assert.equal(renderText({}), 'CelesteAlex');
  assert.equal(renderText({playerName: 'xxaLeX'}), 'CelesteMaddy');
  assert.equal(renderText({playerName: 'Alex', theoSisterAlternateName: 'Rose'}), 'AlexRose');
  assert.equal(renderText({playerName: 'Alex', theoSisterName: 'Nora'}), 'AlexNora');
});

test('source mapping follows nested inserts, repeated references, runtime values and explicit pages', () => {
  const base = DialogueDocument.fromText('base/english.txt',
    'FILE_DEFAULT=Madeline\nLEAF={savedata Name}\nPARENT={+LEAF}');
  const mod = DialogueDocument.fromText('mod/english.txt',
    'ENTRY=  {+PARENT}{break}{+PARENT}\n# ignored');
  const score = compile(readLanguage(mod, readLanguage(base)), 'ENTRY', fixtureFont);
  assert.equal(score.pages.length, 2);
  const first = originAtGlyph(score, 0, 0);
  assert.equal(base.text.slice(first.source.from, first.source.to), 'M');
  assert.deepEqual(first.via.map(step => [step.kind, step.name, step.source.sourceId]), [
    ['insert', 'parent', mod.sourceId],
    ['insert', 'leaf', base.sourceId],
    ['runtime', 'name', base.sourceId],
  ]);
  assert.deepEqual([...new Set(positionsAtSource(score, base.sourceId, base.text.indexOf('{savedata')).map(hit => hit.page))], [0, 1]);
  assert.equal(positionAtSource(score, mod.sourceId, mod.text.lastIndexOf('{+PARENT}')).page, 1);
  assert.equal(positionAtSource(score, mod.sourceId, mod.text.indexOf('{break}')).page, 1);
  assert.equal(positionAtSource(score, mod.sourceId, mod.text.indexOf('  ')).glyph, 0);
  const override = compile(readLanguage(mod, readLanguage(base)), 'ENTRY', fixtureFont, undefined, {playerName: 'ABC'});
  assert.equal(originAtGlyph(override, 0, 2).source.from, base.text.indexOf('{savedata'));
  assert.equal(positionsAtSource(override, base.sourceId, base.text.indexOf('Madeline')).length, 0);
});

test('one mod layer overrides dialogue and extends bitmap faces with distinct page sources', () => {
  const modDoc = DialogueDocument.fromText('mod/english.txt', 'NEW=Custom\nKEEP=Replaced');
  const language = readLanguage(modDoc, readLanguage('KEEP=Base\nORIGINAL=Fallback'));
  assert.equal(language.entries.get('original'), 'Fallback');
  assert.equal(language.entries.get('keep'), 'Replaced');
  assert.equal(language.entries.get('new'), 'Custom');
  const base = {...fixtureFont, pages: new Map([[0, 'shared.png']]),
    glyphs: new Map([[65, {id: 65, page: 0, advance: 20}]])};
  const mod = {...base, pages: new Map([[0, '/mod/fonts/shared.png']]),
    glyphs: new Map([[65, {id: 65, page: 0, advance: 30}], [66, {id: 66, page: 0, advance: 36}]])};
  const unrelated = {...mod, file: 'another.fnt', glyphs: new Map([[67, {id: 67, page: 0, advance: 10}]])};
  const [merged] = mergeFontLayers([base], [mod, unrelated]);
  assert.equal(merged.glyphs.get(65).advance, 20);
  assert.equal(merged.pages.get(merged.glyphs.get(66).page), '/mod/fonts/shared.png');
  assert.equal(merged.glyphs.has(67), false);
  assert.equal(base.glyphs.has(66), false);
});

test('incremental edit preserves last-definition lookup, lossless source, and absolute offsets', () => {
  const text = '\uFEFF# preface\r\nDUP=First\r dup=Second\n# interior\r\n tail\r\nLAST=Unaffected\n';
  let document = DialogueDocument.fromBytes('fixture', Buffer.from(text));
  assert.equal(document.getEntry('DUp').id, 'dup');
  for (const inserted of ['繁體中文', '😀 ', '\r\n# retained\r extra', '', '\n']) {
    const entry = document.getEntry('dup');
    const edit = {from: entry.body.from, to: entry.body.to, text: inserted};
    const updated = document.editText([edit], 'DUP');
    const full = DialogueDocument.fromBytes('fixture', updated.toBytes());
    assert.deepEqual(updated.entries, full.entries);
    assert.equal(updated.entryText('last'), 'Unaffected');
    assert.equal(updated.catalogKey, document.catalogKey);
    document = updated;
  }
  const from = document.getEntry('dup').body.from;
  const changed = document.editText([{from, to: from, text: 'Test\nNEW=New'}], 'dup');
  assert.notEqual(changed.catalogKey, document.catalogKey);
  assert.equal(changed.getEntry('NEW').id, 'NEW');
});

test('lazy language catalogs share structural metadata while sources move after an edit', () => {
  const before = DialogueDocument.fromText('mod', 'FIRST=# literal\r\nREF={+FIRST}\nTAIL=Before');
  const language = readLanguage(before);
  assert.equal(resolveEntry(language, 'ref', new Set()), '# literal');
  const entry = before.getEntry('FIRST');
  const after = before.editText([{from: entry.body.from, to: entry.body.to, text: 'ABC'}], 'FIRST');
  const refreshed = readLanguage(after);
  assert.equal(refreshed.definitions, language.definitions);
  assert.equal(resolveEntry(refreshed, 'ref', new Set()), 'ABC');
  assert.equal(resolveEntry(language, 'ref', new Set()), '# literal');
  const origin = compile(refreshed, 'ref', fixtureFont).pages[0].glyphs[0].origin;
  assert.equal(after.text.slice(origin.source.from, origin.source.to), 'A');
  assert.equal(after.text.slice(origin.via[0].source.from, origin.via[0].source.to), '{+FIRST}');
});

test('size assigns the vanilla scale across lines, pages and reset commands', () => {
  const body = '{^ .5}A{n}B{^ 2}C{big}A{/big}B{s 2}{^ 0}C{n}{^ -1}A{break}B{/^ ignored}C';
  const score = compile(readLanguage('ENTRY=' + body), 'ENTRY', fixtureFont);
  const [first, second] = score.pages;
  assert.deepEqual(first.glyphs.map(g => [g.scale, g.x, g.y]), [
    [.5, 0, 0], [.5, 0, 32], [2, 10, 32], [1.5, 50, 32], [1, 80, 32], [0, 110, 32], [-1, 0, 160],
  ]);
  assert.deepEqual(second.glyphs.map(g => [g.scale, g.x]), [[-1, 0], [1, -20]]);
  const odd = compile(readLanguage('ENTRY={^}A{^ bad}B{^ 2e99}C{^ +2e0 extra}A'), 'ENTRY', fixtureFont);
  assert.deepEqual(odd.pages[0].glyphs.map(g => g.scale), [1, 0, 1, 2]);
  assert.equal(odd.diagnostics.size, 2);
  const wrapped = compile(readLanguage('ENTRY=A{^ 40}BB{n}A{n}A{n}A'), 'ENTRY', fixtureFont);
  assert.equal(wrapped.pages[0].lines, 4);
  assert.ok(wrapped.pages[0].glyphs[1].y > 0);
  assert.equal(wrapped.pages[1].glyphs[0].scale, 40);
});

test('Femto snapshots independent state across inserts, pages, repeated assignments and closers', () => {
  const language = readLanguage('INNER=𠀀\nENTRY={femto_caseshift}A{femto_obfuscated}B{break}{~}' +
    '{femto_obfuscated -5 FuLL extra}{+INNER}{/femto_obfuscated}{savedata Name}{/femto_caseshift}C');
  const metric = {...fixtureFont.glyphs.get(65), id: 0x20000};
  const font = {...fixtureFont, glyphs: new Map([...fixtureFont.glyphs, [metric.id, metric]])};
  const score = compile(language, 'ENTRY', font, undefined, {playerName: 'B'});
  const [a, b, supplementary, name, c] = score.pages.flatMap(page => page.glyphs);
  assert.equal(a.substitution.kind, 'case');
  assert.deepEqual(b.substitution, {kind: 'obfuscate', allowOriginal: .5, full: false});
  assert.equal(supplementary.substitution.allowOriginal, Math.fround(-.05));
  assert.equal(supplementary.substitution.full, true);
  assert.equal(supplementary.wave, true);
  assert.equal(supplementary.origin.source.to - supplementary.origin.source.from, 2);
  assert.equal(supplementary.origin.via[0].kind, 'insert');
  assert.equal(name.origin.via.at(-1).kind, 'runtime');
  assert.equal(name.substitution.kind, 'case');
  assert.equal(c.substitution, undefined);
  const reverse = compile(readLanguage('D={femto_obfuscated 120}{femto_caseshift}A{/femto_caseshift}B{/femto_obfuscated}C'), 'D', font);
  assert.deepEqual(reverse.pages[0].glyphs.map(g => g.substitution?.kind), ['obfuscate', 'obfuscate', undefined]);
});
