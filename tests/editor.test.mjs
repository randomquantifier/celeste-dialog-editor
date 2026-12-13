import {createPreview} from '../src/core/engine.ts';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openProject} from '../src/main/project.ts';
import {rowHeight, rowTop, rowWindow} from '../src/renderer/virtual-rows.ts';
import {LanguageSession, mapEntry} from '../src/renderer/session.ts';
import {compile, originAtGlyph, positionAtSource, readFont, readLanguage} from '../src/core/dialogue.ts';

test('mixed newlines map editor cursor and isolated changes to raw source offsets', () => {
  const map = mapEntry('a\r\nb\rc\nd');
  assert.equal(map.text, 'a\nb\nc\nd');
  assert.deepEqual(map.offsets, [0, 1, 3, 4, 5, 6, 7, 8]);
  assert.equal(map.editorOffset(2), 1);
  assert.equal(map.editorOffset(3), 2);
  assert.equal(map.editorOffset(8), 7);
});

test('switching IDs retains edited buffers, trailing whitespace, and both original and inserted line endings', () => {
  const source = '\uFEFF# Header\r\n A=  One\r\n    {~}Two{/~}\n  # keep\r\n B=Other  \r\n';
  const session = new LanguageSession({sourceId: 'mod/Dialog/English.txt', bytes: Buffer.from(source), revision: 'initial'});
  const one = session.projection('A');
  assert.equal(one.text, 'One\n    {~}Two{/~}');
  const offset = one.text.indexOf('Two');
  session.edit('A', [{from: offset, to: offset + 3, text: '新  '}], 'One\n    {~}新  {/~}');
  const end = session.projection('B').text.length;
  session.edit('B', [{from: end, to: end, text: ' \nSecond  '}], 'Other \nSecond  ');
  assert.equal(session.projection('B').text, 'Other \nSecond  ');
  assert.ok(session.entryDirty('A') && session.entryDirty('B'));
  assert.equal(session.projection('A').text, 'One\n    {~}新  {/~}');
  assert.equal(session.document.text, '# Header\r\n A=  One\r\n    {~}新  {/~}\n  # keep\r\n B=Other \r\nSecond    \r\n');
  assert.throws(() => session.edit('A', [], 'One\nANOTHER_ID=value'), /New ID/);
  session.add('NEW_ID');
  assert.ok(session.entryDirty('NEW_ID'));
  assert.equal(session.document.entryText('NEW_ID'), '');
  assert.throws(() => session.add('new_id'), /already exists/);
});

test('reordering keeps entry buffers, comments at their original gaps, BOM, and mixed newline sequences', () => {
  const bytes = Buffer.from('\uFEFF# Header\r\nFONT=Renogare,64\r\n A=One  \r\n  # inside A\r  {unknown}two\n# gap\r\nB=Second');
  const session = new LanguageSession({sourceId: 'mod/English', bytes, revision: 'v'});
  const before = session.reorderableIds();
  const raw = session.projection('B').text;
  session.edit('B', [{from: raw.length, to: raw.length, text: '  '}], raw + '  ');
  const original = session.document.toBytes();
  session.reorder(['b', 'a']);
  assert.deepEqual(session.entries().map(entry => entry.id), ['B', 'A']);
  assert.equal(session.document.text, '# Header\r\nFONT=Renogare,64\r\nB=Second  \n# gap\r\n A=One  \r\n  # inside A\r  {unknown}two');
  assert.equal(session.projection('B').text, 'Second  ');
  session.reorder(before);
  assert.deepEqual(session.document.toBytes(), original);
  session.reorder(['b', 'a']);
  session.edit('B', [{from: 0, to: 6, text: 'Draft'}], 'Draft  ');
  session.reorder(before);
  assert.equal(session.projection('B').text, 'Draft  ');
  assert.ok(session.dirty);
});

test('inserting after the selected ID preserves existing separation and open draft offsets', () => {
  const bytes = Buffer.from('A=One\r\n# comment\nB=Two\nB=Effective\r\nC=Three');
  const session = new LanguageSession({sourceId: 'mod/English', bytes, revision: 'v'});
  session.edit('C', [{from: 5, to: 5, text: '  '}], 'Three  ');
  assert.deepEqual(session.reorderableIds(), ['a', 'c']);
  session.add('MIDDLE', 'A');
  assert.equal(session.document.text, 'A=One\r\nMIDDLE=\r\n# comment\nB=Two\nB=Effective\r\nC=Three  ');
  assert.equal(session.projection('C').text, 'Three  ');
  session.add('LAST', 'C');
  assert.equal(session.document.text.slice(-18), 'C=Three  \r\nLAST=\r\n');
  assert.equal(session.projection('C').text, 'Three  ');
  assert.throws(() => session.reorder(['a', 'b']), /no longer available/);
});

test('reference catalog reports the winning resource, including empty overrides and authored casing', () => {
  const mod = {sourceId: 'mod', bytes: Buffer.from('Zed=Local\nSHARED=\n'), revision: 'v'};
  const session = new LanguageSession({...mod, vanillaId: 'vanilla', vanilla: Buffer.from('Base=Base\nshared=Base\ndep_ONLY=Base\n'),
    dependencies: [{sourceId: 'dep', label: 'Required Pack', bytes: Buffer.from('DEP_only=Dependency\nShared=Dependency\n')}]});
  assert.deepEqual(session.references(session.language(), 'Active Mod'), [
    {id: 'Base', sourceId: 'vanilla', label: 'Celeste'},
    {id: 'DEP_only', sourceId: 'dep', label: 'Required Pack'},
    {id: 'SHARED', sourceId: 'mod', label: 'Active Mod'},
    {id: 'Zed', sourceId: 'mod', label: 'Active Mod'},
  ]);
});

test('entry offsets reach playback and nested glyphs point to their authored call site', () => {
  const vanilla = Buffer.from('SHARED=Hello\n');
  const bytes = Buffer.from('# Comment\r\nTEST=Intro{n}\r\n  {+SHARED}\r\n');
  const session = new LanguageSession({sourceId: 'mod/Dialog/English.txt', bytes, revision: 'v',
    vanilla, vanillaId: 'vanilla/Dialog/English.txt'});
  const xml = '<font><info face="Renogare" size="64"/><common lineHeight="64"/><page id="0" file="x.png"/>' +
    [...new Set('IntroHello')].map(c => `<char id="${c.charCodeAt(0)}" page="0" x="0" y="0" width="1" height="1" xoffset="0" yoffset="0" xadvance="15"/>`).join('') + '</font>';
  const score = compile(readLanguage(session.document, readLanguage(session.vanilla)), 'TEST', readFont(xml, 'x.fnt'));
  const projection = session.projection('TEST');
  const editor = projection.text.indexOf('{+SHARED}');
  const absolute = projection.from + projection.offsets[editor];
  const position = positionAtSource(score, session.document.sourceId, absolute);
  assert.equal(score.pages[position.page].glyphs[position.glyph].character, 'H');
  const origin = originAtGlyph(score, position.page, position.glyph);
  assert.equal(origin.source.sourceId, session.vanilla.sourceId);
  assert.equal(projection.editorOffset(origin.via[0].source.from - projection.from), editor);
});

test('project writes only the selected mod file, supports reopen and detects external conflicts', async context => {
  const root = await mkdtemp(join(tmpdir(), 'celeste-editor-'));
  context.after(() => rm(root, {recursive: true, force: true}));
  const installation = join(root, 'Celeste');
  const content = join(installation, 'Content');
  const mod = join(root, 'My mod');
  await Promise.all([
    mkdir(join(content, 'Dialog'), {recursive: true}), mkdir(join(content, 'Graphics'), {recursive: true}),
    mkdir(join(mod, 'Dialog'), {recursive: true}),
  ]);
  const english = join(mod, 'Dialog', 'English.txt');
  const vanillaFile = join(content, 'Dialog', 'english.txt');
  const french = join(mod, 'Dialog', 'French.txt');
  const source = '\uFEFF# comment\r\nFIRST=Old  \r\n  # unrelated\r\nSECOND={unknown} exact\n';
  await Promise.all([writeFile(english, source), writeFile(french, 'FIRST=Un\n'), writeFile(vanillaFile, 'BASE=Keep\n')]);
  const project = await openProject({content: installation, mod});
  assert.deepEqual(project.info.languages, ['English.txt', 'French.txt']);
  const initial = await project.readLanguage('english.txt');
  assert.equal(Buffer.from(initial.vanilla).toString(), 'BASE=Keep\n');
  const session = new LanguageSession(initial);
  session.edit('FIRST', [{from: 0, to: 3, text: 'Changed'}], 'Changed');
  const snapshot = session.document;
  const newVersion = await project.saveLanguage('English.txt', session.revision, snapshot.toBytes());
  session.markSaved(snapshot, newVersion.revision);
  assert.equal(session.dirty, false);
  assert.equal(await readFile(english, 'utf8'), source.replace('Old', 'Changed'));
  assert.equal(await readFile(vanillaFile, 'utf8'), 'BASE=Keep\n');
  assert.equal(await readFile(french, 'utf8'), 'FIRST=Un\n');
  assert.deepEqual(await readdir(join(mod, 'Dialog')), ['English.txt', 'French.txt']);
  const reopened = await openProject({content, mod});
  const next = new LanguageSession(await reopened.readLanguage('English.txt'));
  assert.equal(next.projection('FIRST').text, 'Changed');
  await writeFile(english, 'EXTERNAL=still here\n');
  await assert.rejects(reopened.saveLanguage('English.txt', next.revision, next.document.toBytes()), /changed on disk/);
  assert.equal(await readFile(english, 'utf8'), 'EXTERNAL=still here\n');
  assert.throws(() => reopened.saveLanguage('../english.txt', next.revision, next.document.toBytes()), /Only indexed/);
  await assert.rejects(openProject({content, mod: content}), /read-only/);
  await rm(english);
  await symlink(vanillaFile, english);
  await assert.rejects(reopened.saveLanguage('English.txt', next.revision, next.document.toBytes()), /outside|changed on disk/);
  assert.equal(await readFile(vanillaFile, 'utf8'), 'BASE=Keep\n');
});

test('virtual row windows have constant mounted size and retain the inline rename height', () => {
  for (const count of [2_000, 10_000]) {
    const view = rowWindow(count, (count - 15) * rowHeight, 310);
    assert.ok(view.last - view.first < 30);
    assert.equal(view.before + view.after + (view.last - view.first) * rowHeight, count * rowHeight);
    assert.equal(rowWindow(count, Infinity, 310).last, count);
    assert.equal(rowWindow(1, view.before, 310).first, 0);
  }
  assert.equal(rowTop(9, 9, 45), 279);
  assert.equal(rowTop(10, 9, 45), 355);
  const expanded = rowWindow(10_000, 295, 310, 9, 45);
  assert.ok(expanded.first <= 9 && expanded.last > 9);
});

test('a warmed dependent layout uses the latest nested reference and resource snapshot', async context => {
  const sourceId = 'mod/english';
  const files = {sourceId, bytes: Buffer.from('ROOT={+MIDDLE}\nMIDDLE={+LEAF}\nLEAF=A\nFALLBACK={+PACK}'), revision: 'v1',
    dependencies: [{sourceId: 'dependency', bytes: Buffer.from('PACK=A')}]};
  const session = new LanguageSession(files);
  const font = '<font><info face="Renogare" size="64"/><common lineHeight="64"/><page id="0" file="test.png"/>' +
    [65, 66, 67].map(id => '<char id="' + id + '" x="0" y="0" width="1" height="1" xoffset="0" yoffset="0" xadvance="10"/>').join('') + '</font>';
  globalThis.createImageBitmap = async () => ({width: 1, height: 1});
  context.after(() => delete globalThis.createImageBitmap);
  const engine = createPreview({getContext: () => ({})}, async path =>
    path === '/fonts/fixture.fnt' ? new Blob([font]) : new Blob(['test pixels']));
  await engine.loadAssets({content: false, fonts: ['fixture.fnt']});
  const original = session.snapshot();
  const word = result => result.score.pages[0].glyphs.map(glyph => glyph.character).join('');
  const warm = await engine.layoutDialogue(session.language(), 'ROOT', {});
  assert.equal(word(warm), 'A');
  warm.score.diagnostics.add('presentation-only warning');
  assert.equal((await engine.layoutDialogue(session.language(), 'ROOT', {})).score.diagnostics.has('presentation-only warning'), false);
  session.edit('LEAF', [{from: 0, to: 1, text: 'BC'}], 'BC');
  const refreshed = await engine.layoutDialogue(session.language(), 'ROOT', {});
  assert.equal(word(refreshed), 'BC');
  assert.equal(word(await engine.layoutDialogue(session.language(original), 'ROOT', {})), 'A');
  assert.deepEqual(refreshed.score.pages[0].glyphs[0].origin.via.map(step => step.name), ['middle', 'leaf']);
  assert.equal(word(await engine.layoutDialogue(session.language(), 'FALLBACK', {})), 'A');
  session.replaceResources({...files, dependencies: [{sourceId: 'dependency', bytes: Buffer.from('PACK=C')}]});
  assert.equal(word(await engine.layoutDialogue(session.language(), 'FALLBACK', {})), 'C');
});

test('established vanilla language headers win while mounted text headers apply in order', () => {
  const session = (active, vanilla, ...dependencies) => new LanguageSession({
    sourceId: 'mod/Dialog/Custom.txt', bytes: Buffer.from(active), revision: 'fixture',
    vanillaId: 'vanilla/Dialog/Custom.txt', vanilla: vanilla === undefined ? undefined : Buffer.from(vanilla),
    dependencies: dependencies.map((text, index) => ({sourceId: 'layer/' + index, bytes: Buffer.from(text)})),
  }).language();
  const base = 'LANGUAGE=custom,Original\nFONT=Original Face,64\nBASE=Vanilla';
  const dependencies = ['LANGUAGE=custom,Dependency\nFONT=Dependency Face,32\nLAYER=First',
    'FONT=Second Face,47.5\nLAYER=Later'];
  const active = 'FONT=Active Face,48.5\nENTRY=Authored';
  for (const header of [base, base.replace('custom,Original', 'custom') + '\nICON=icon.png']) {
    const language = session(active, header, ...dependencies);
    assert.deepEqual([language.face, language.size, language.entries.get('layer')], ['Original Face', 64, 'Later']);
  }
  const inherited = session('ENTRY=Authored', undefined, ...dependencies);
  assert.deepEqual([inherited.face, inherited.size, inherited.label], ['Second Face', 47.5, 'Dependency']);
  const authored = session(active, base.replace('custom,Original', 'custom'), ...dependencies);
  assert.deepEqual([authored.face, authored.size, authored.entries.get('base')], ['Active Face', 48.5, 'Vanilla']);
  const reset = session('FONT=Earlier,32\nLANGUAGE=custom,Authored\nENTRY=Authored', undefined, ...dependencies);
  assert.deepEqual([reset.face, reset.size, reset.label], ['Renogare', 64, 'Authored']);
  const reordered = session('FONT=Earlier,32\nLANGUAGE=custom,Authored\nFONT=Final,48.2\nENTRY=Authored');
  assert.deepEqual([reordered.face, reordered.size], ['Final', Math.fround(48.2)]);
});

test('failed resource decoding or header parsing retains the entire previous resource snapshot', () => {
  const files = {sourceId: 'mod', bytes: Buffer.from('ENTRY=x'), revision: 'saved',
    vanillaId: 'base', vanilla: Buffer.from('BASE=old'), resourceRevision: 'old',
    resourceNotes: ['original'], dependencies: [{sourceId: 'dep', bytes: Buffer.from('DEP=old')}]};
  const session = new LanguageSession(files);
  session.edit('ENTRY', [{from: 1, to: 1, text: '!'}], 'x!');
  const draft = session.document;
  const previous = session.language();
  for (const vanilla of [Buffer.from([0xff]), Buffer.from('FONT=broken,zero')]) {
    assert.throws(() => session.replaceResources({...files, vanilla, resourceRevision: 'bad',
      dependencies: [], resourceNotes: ['bad']}));
    assert.equal(session.resourceRevision, 'old');
    assert.equal(session.vanilla.text, 'BASE=old');
    assert.equal(session.dependencies[0].text, 'DEP=old');
    assert.deepEqual(session.resourceNotes, ['original']);
    assert.equal(session.language(), previous);
  }
  session.replaceResources({...files, resourceRevision: 'new', vanilla: Buffer.from('BASE=new')});
  assert.equal(session.resourceRevision, 'new');
  assert.equal(session.language().entries.get('base'), 'new');
  assert.equal(session.document, draft);
  assert.equal(session.dirty, true);
});

test('a delayed save acknowledges only the submitted document and revision', () => {
  const session = new LanguageSession({sourceId: 'mod', bytes: Buffer.from('ENTRY=x'), revision: 'v1'});
  session.edit('ENTRY', [{from: 1, to: 1, text: 'y'}], 'xy');
  const submitted = session.document;
  session.edit('ENTRY', [{from: 2, to: 2, text: 'z'}], 'xyz');
  session.markSaved(submitted, 'v2');
  assert.equal(session.revision, 'v2');
  assert.equal(session.saved.entryText('ENTRY'), 'xy');
  assert.equal(session.projection('ENTRY').text, 'xyz');
  assert.ok(session.dirty && session.entryDirty('ENTRY'));
});
