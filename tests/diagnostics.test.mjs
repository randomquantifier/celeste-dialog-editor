import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EditorState, Transaction} from '@codemirror/state';
import {history, undo} from '@codemirror/commands';
import {spacingWarnings} from '../src/core/ascii-spacing.ts';
import {entryFindings, missingCharacterList} from '../src/core/diagnostics.ts';
import {DialogueDocument} from '../src/core/document.ts';
import {compile, mergeFontLayers, readFont, readLanguage, selectFont} from '../src/core/dialogue.ts';
import {createPreview} from '../src/core/engine.ts';
import {missingCharacters} from '../src/core/glyphs.ts';
import {commandWarnings, duplicateFinding, missingTranslation} from '../src/core/structural-diagnostics.ts';
import {applySpacingFix} from '../src/renderer/punctuation.ts';
import {LanguageSession} from '../src/renderer/session.ts';

const spacing = body => spacingWarnings('English.txt', 'DIALOGUE', body);
const coverage = (text, emoji = []) => ({glyphs: new Set([...text].map(item => item.codePointAt(0))), emoji: name => emoji.includes(name)});

test('command validation reports only concrete known vanilla issues at their authored ranges', () => {
  const body = 'Speech {anchor sideways}{s far}{break extra}{savedata}{+}\n' +
    ' # {anchor sideways}\n [madeline {n extra}]{anchor TOP}{s}{s -4}{+OTHER}{savedata customVariable}\n' +
    ' {trigger 0}{silent_trigger 3}{^ X}{/^}{femto_obfuscated X}{femto_caseshift}{femto_caseshift X}' +
    ' {prismatic rainbow}{other {anchor sideways}}{other unexpected}{n';
  const results = commandWarnings('ENTRY', body);
  assert.deepEqual(results.map(({from, to, issue}) => [body.slice(from, to), issue]), [
    ['{anchor sideways}', 'anchor'], ['{s far}', 'space'], ['{break extra}', 'unexpected-arguments'],
    ['{savedata}', 'missing-argument'], ['{+}', 'missing-argument'], ['{^ X}', 'scale-number'], ['{femto_obfuscated X}', 'obfuscation-number'], ['{n', 'unclosed'],
  ]);
  assert.deepEqual(commandWarnings('FONT', '{anchor sideways}'), []);
  assert.deepEqual(commandWarnings('ENTRY', '{unknown {n'), []);
});

test('duplicate ordinals retain exact definitions and preserve last-wins lookup across unsaved body edits', () => {
  const doc = DialogueDocument.fromText('mod', '\uFEFFFIRST=x\r\nName=old\r\n # retained\nNAME=middle\rname=active\r\n');
  assert.deepEqual(doc.duplicateIndices.get('name'), [1, 2, 3]);
  const before = doc.getEntry('name');
  const first = doc.getEntry('FIRST');
  const later = doc.editText([{from: first.body.from, to: first.body.to, text: 'longer\r\nbody'}], 'FIRST');
  assert.equal(later.duplicateIndices, doc.duplicateIndices);
  assert.equal(later.catalogKey, doc.catalogKey);
  assert.ok(later.getEntry('name').key.from > before.key.from);
  assert.equal(later.entryText('name'), 'active');
  const finding = duplicateFinding('English.txt', later, later.duplicateIndices.get('name'));
  assert.deepEqual(finding.indices.map(index => later.entries[index].id), ['Name', 'NAME', 'name']);
  assert.deepEqual(later.toBytes().slice(0, 3), Uint8Array.of(239, 187, 191));
  const renamed = later.editText([{from: later.getEntry('name').key.from, to: later.getEntry('name').key.to, text: 'other'}]);
  assert.deepEqual(renamed.duplicateIndices.get('name'), [1, 2]);
  assert.equal(renamed.entryText('name'), 'middle');
});

test('translation coverage checks authored case-insensitive IDs only, including empty and identical entries', () => {
  const source = DialogueDocument.fromText('english', 'LANGUAGE=English\nINHERITED=Own\nBLANK=Text\nSAME=Same\nSHARED=English');
  const target = DialogueDocument.fromText('french', 'blank=\r\nsame=Same\r\nSHARED=French');
  const dependency = readLanguage('INHERITED=Translation\nLAYER_ONLY=Other');
  assert.equal(readLanguage(target, dependency).entries.has('inherited'), true);
  assert.deepEqual(source.entries.flatMap(entry => missingTranslation('English.txt', entry, 'French.txt', target) ?? [])
    .map(finding => finding.id), ['INHERITED']);
});

test('batch deletion preserves unrelated bytes and restores draft ranges and duplicate locations on undo', () => {
  const bytes = Buffer.from('\uFEFF# start\r\nA=One\r\nB=Two\nC=Three\r\n# gap\nName=shadowed\rname=active', 'utf16le');
  const session = new LanguageSession({sourceId: 'English.txt', bytes, revision: '1'});
  session.edit('B', [{from: 3, to: 3, text: '  '}], 'Two  ');
  const before = session.document.toBytes();
  const plan = session.planDeletion(['b', 'c']);
  assert.throws(() => session.planDeletion(['a', 'NAME']), /unique authored/);
  assert.throws(() => session.planDeletion(['INHERITED']), /unique authored/);
  assert.equal(plan.after.text, '# start\r\nA=One\r\n# gap\nName=shadowed\rname=active');
  assert.equal(plan.after.editText(plan.backward).text, plan.before.text);
  session.applyStructure(plan.after, plan.forward);
  assert.deepEqual(session.entryIds(), ['A', 'name']);
  session.applyStructure(plan.before, plan.backward, undefined, plan.ranges);
  assert.deepEqual(session.document.toBytes(), before);
  assert.equal(session.projection('B').text, 'Two  ');
  assert.deepEqual(session.document.duplicateIndices.get('name'), [3, 4]);
});

test('ASCII spacing is a separate English rule and places edits around formatting tags', () => {
  const body = 'Hi ,friend!!{~}Next{/~}{n}{big}Word!{/big}{#red}Hello{#}.';
  const warnings = spacing(body);
  assert.deepEqual(warnings.map(item => [item.rule, item.kind, item.character]), [
    ['ascii-punctuation-spacing', 'before', ','], ['ascii-punctuation-spacing', 'after', ','],
    ['ascii-punctuation-spacing', 'after', '!'], ['ascii-punctuation-spacing', 'after', '!'],
  ]);
  assert.equal(warnings[2].fix.from, body.indexOf('{~}'));
  assert.equal(warnings[3].fix.from, body.indexOf('{#red}'));
  assert.deepEqual(spacingWarnings('Chinese.txt', 'DIALOGUE', 'Hi,friend'), []);
  assert.deepEqual(spacingWarnings('English.txt', 'FONT', 'Renogare,64'), []);
  assert.deepEqual(spacing('Hi，!friend'), []);
});

test('ASCII spacing omits numerics, URLs, abbreviations, uncertain periods and command boundaries', () => {
  for (const source of [
    '3.14 1,000 12:30 1 ,000 v1.2.3',
    'https://example.com/a,b?q=x!y mailto:example@domain.test www.example.com',
    'user@domain.test lib.png FILE.COM',
    'Dr.Smith e.g.example U.S.A. A.B. NOTE.Text',
    'Wait...Now Wait…Now',
    'Hello,{break}World!{n}Again,\r\nNext',
    'Hi,{custom X,Y}there, {+REF}done!',
    '[MADELINE odd,arg]Hello:fixture:there.',
    'Hi!\r\n  # Hidden,comment',
  ]) assert.deepEqual(spacing(source), [], source);
  assert.equal(spacing('Hello.World')[0].kind, 'after');
  const [ambiguous] = spacing('Hello {~} ,world');
  assert.equal(ambiguous.kind, 'before');
  assert.equal(ambiguous.fix, undefined);
});

test('ASCII fixes use editor transactions and keep UTF-16 BOM, mixed newlines and undo', () => {
  const source = '\uFEFFEN=Hi,friend\r\n  Still okay.\nOTHER=Hi，friend\r\n';
  const sourceBytes = Buffer.from(source, 'utf16le');
  const session = new LanguageSession({sourceId: 'English.txt', revision: '1', bytes: sourceBytes});
  const view = {
    state: EditorState.create({doc: session.projection('EN').text, extensions: [history()]}),
    dispatch(transaction) {
      if (!(transaction instanceof Transaction)) transaction = view.state.update(transaction);
      const edits = [];
      transaction.changes.iterChanges((from, to, _a, _b, text) => edits.push({from, to, text: text.toString()}));
      session.edit('EN', edits, transaction.newDoc.toString());
      view.state = transaction.state;
    },
  };
  applySpacingFix(view, spacing(view.state.doc.toString())[0]);
  assert.deepEqual(Buffer.from(session.document.toBytes()), Buffer.from(source.replace('Hi,friend', 'Hi, friend'), 'utf16le'));
  assert.equal(undo(view), true);
  assert.deepEqual(Buffer.from(session.document.toBytes()), sourceBytes);
});

test('missing glyph groups use Unicode scalars and preserve source and insert call sites', () => {
  const base = readLanguage(DialogueDocument.fromText('base', 'BASE=雪𠀀\nLOOP={+LOOP}\n'));
  const doc = DialogueDocument.fromText('mod', 'TEST=A𠀀𠀀 [雪] {unknown 雪} :art: {+BASE} {+BASE}{+LOOP}\r\n # 雪\r\n  A\u200D\uFE0F\n');
  const result = missingCharacters(readLanguage(doc, base), 'TEST', coverage('A', ['art']));
  assert.deepEqual(result.missing.map(({character, occurrences}) => [character, occurrences.length]), [['𠀀', 4], ['雪', 2]]);
  assert.deepEqual([...result.references], ['base', 'loop']);
  const [, snow] = result.missing;
  assert.ok(snow.occurrences.every(({anchor, source}) => source.sourceId === 'base' &&
    doc.text.slice(anchor.from, anchor.to) === '{+BASE}'));
  assert.equal(doc.text.slice(result.missing[0].occurrences[0].source.from, result.missing[0].occurrences[0].source.to), '𠀀');
  assert.deepEqual(missingCharacters(readLanguage(doc, base), 'TEST', coverage('A𠀀雪', ['art'])).missing, []);
});

test('legacy language split rules cannot divide a supplementary glyph finding', () => {
  const language = readLanguage('SPLIT_REGEX=(.)\nTEST=𠀀𐀀\u200d\uFE0F\u{E0100}');
  const font = readFont('<font><info face="Renogare" size="64"/><common lineHeight="64"/><page id="0" file="font.png"/>' +
    '<char id="65536" x="0" y="0" width="8" height="16" xoffset="0" yoffset="0" xadvance="12"/></font>', 'font.fnt');
  const {missing} = missingCharacters(language, 'TEST', {glyphs: font.glyphs, emoji: () => false});
  assert.deepEqual(missing.map(({character}) => character), ['𠀀']);
  assert.equal(missing[0].occurrences[0].source.to - missing[0].occurrences[0].source.from, 2);
  const score = compile(language, 'TEST', font);
  assert.deepEqual([...score.diagnostics], ['Missing glyph U+20000']);
  assert.deepEqual(score.pages[0].glyphs.map(glyph => [glyph.character, glyph.origin.source.to - glyph.origin.source.from]), [['𐀀', 2]]);
});

test('font coverage follows loaded layers and the selected face size', () => {
  const fnt = (name, size, chars) => readFont(`<font><info face="Fixture" size="${size}"/><common lineHeight="20"/><pages><page id="0" file="${name}.png"/></pages>` +
    [...chars].map(c => `<char id="${c.codePointAt(0)}" x="0" y="0" width="10" height="10" xoffset="0" yoffset="0" xadvance="10" page="0"/>`).join('') + '</font>', name);
  const fonts = mergeFontLayers([fnt('base', 16, 'a')], [fnt('base', 16, '雪'), fnt('mod', 32, '星')]);
  const language = readLanguage('TEST=a雪星𠀀');
  const font = selectFont(fonts, 'Fixture', 16);
  assert.deepEqual([...font.glyphs.keys()], ['a'.codePointAt(0), '雪'.codePointAt(0)]);
  const missing = missingCharacters(language, 'TEST', {glyphs: font.glyphs, emoji: () => false}).missing;
  assert.deepEqual(missing.map(item => item.character), ['星', '𠀀']);
  assert.throws(() => selectFont(fonts, 'Unavailable', 16), /Missing bitmap font/);
  const warnings = missing.map(item => ({rule: 'missing-glyph', severity: 'warning', character: item.character, from: 0, to: 1, occurrences: []}));
  const findings = entryFindings('Chinese.txt', 'TEST', 'a雪星𠀀', [...warnings, ...warnings]);
  assert.equal(missingCharacterList(findings), '星𠀀');
});

test('preview asset coverage checks bitmap pages and suppresses findings after failed font loads', async () => {
  const assets = new Map();
  const font = (page, code) => '<font><info face="Fixture" size="64"/><common lineHeight="65"/>' +
    `<pages><page id="0" file="${page}"/></pages><char id="${code}" page="0" x="0" y="0" width="8" height="8" xoffset="0" yoffset="0" xadvance="8"/></font>`;
  assets.set('/fonts/base.fnt', font('base.png', 65));
  assets.set('/font-textures/base.png', 'base pixels');
  assets.set('/layers/0/fonts/base.fnt', font('layer.png', 9731));
  assets.set('/font-textures/layer.png', 'layer pixels');
  const manifest = {content: false, fonts: ['base.fnt'],
    layers: [{label: 'Dependency', fonts: ['base.fnt'], portraits: [], portraitXml: false}]};
  const fromFixture = () => createPreview({getContext: () => ({})}, async path =>
    assets.has(path) ? new Blob([assets.get(path)]) : undefined);
  const createImage = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({width: 8, height: 8});
  try {
    const available = fromFixture();
    await available.loadAssets(manifest);
    const selected = {face: 'Fixture', size: 64};
    const coverage = await available.glyphCoverage(selected);
    assert.ok(coverage.glyphs.has(65) && coverage.glyphs.has(9731));
    assert.equal(await available.glyphCoverage({face: 'Absent', size: 64}), undefined);
    assets.delete('/font-textures/layer.png');
    const missingPage = fromFixture();
    await missingPage.loadAssets(manifest);
    assert.equal(await missingPage.glyphCoverage(selected), undefined);
    assets.delete('/layers/0/fonts/base.fnt');
    const missingLayer = fromFixture();
    await missingLayer.loadAssets(manifest);
    assert.equal(await missingLayer.glyphCoverage(selected), undefined);
  } finally {
    if (createImage === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = createImage;
  }
});
