import assert from 'node:assert/strict';
import {test} from 'node:test';
import {LanguageSession} from '../src/renderer/session.ts';
import {buildRename, planRename} from '../src/renderer/rename.ts';

function session(name, text, unicode = false) {
  return new LanguageSession({sourceId: name, bytes: unicode ? Buffer.from('\uFEFF' + text, 'utf16le') : Buffer.from(text),
    revision: 'saved', vanillaId: 'vanilla'});
}

test('rename edits only entry keys and opted-in references, preserving encoding, comments, and dirty ranges', () => {
  const original = 'LANGUAGE=English\r\n  OLD=  Start  \r\n# leave {+OLD}\nREF=Call {+ old} and {+OLD2} and {+ old }\r\n';
  const english = session('English', original, true);
  english.edit('OLD', [{from: 5, to: 5, text:'   '}], 'Start   ');
  const modified = english.document.text;
  const french = session('French', 'OLD=Début\nREF={+OLD}\n');
  const other = session('Other', 'REF={+OLD}\n');
  const files = new Map([['English', english], ['French', french], ['Other', other]]);
  const plan = planRename(files, new Set(['English', 'French', 'Other']), {from:'OLD', to:'New_Id'});
  assert.deepEqual(plan.map(file => [!!file.key, file.references.length]), [[true, 1], [true, 1], [false, 1]]);
  assert.equal(buildRename(plan, false)[0].after.text, modified.replace('OLD=', 'New_Id='));
  const changes = buildRename(plan, true);
  assert.equal(changes.length, 2);
  const change = changes[0];
  english.applyStructure(change.after, change.forward, change.ids);
  assert.equal(english.projection('New_Id').raw, 'Start   ');
  assert.deepEqual(Buffer.from(english.document.toBytes()),
    Buffer.from('\uFEFF' + modified.replace('OLD=', 'New_Id=').replace('{+ old}', '{+ New_Id}'), 'utf16le'));
  assert.equal(english.saved.text, original);
  english.applyStructure(change.before, change.backward, {from:'New_Id', to:'OLD'});
  assert.equal(english.document.text, modified);
  assert.equal(english.projection('OLD').raw, 'Start   ');
  assert.equal(other.document.text, 'REF={+OLD}\n');
});

test('rename validates every selected language before changes and permits case-only changes', () => {
  const english = session('English', 'OLD=x\n');
  const french = session('French', 'OLD=y\nNew_ID=z\n');
  const files = new Map([['English', english], ['French', french]]);
  const both = new Set(files.keys());
  assert.throws(() => planRename(files, both, {from:'OLD', to:'New_ID'}), /already exists/);
  for (const id of ['', 'two words', 'FONT']) assert.throws(() => planRename(files, both, {from:'OLD', to:id}));
  assert.equal(english.document.text, 'OLD=x\n');
  assert.equal(buildRename(planRename(files, both, {from:'OLD', to:'old'}), true)[0].after.text, 'old=x\n');
  const duplicate = session('Duplicate', 'OLD=x\nold=y\n');
  assert.throws(() => planRename(new Map([['Duplicate', duplicate]]), new Set(['Duplicate']), {from:'OLD', to:'New'}), /more than one entry/);
});
