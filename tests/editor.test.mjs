import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openProject} from '../src/main/project.ts';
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
