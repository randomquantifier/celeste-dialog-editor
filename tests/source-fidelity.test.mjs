import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolveEntry} from '../src/core/dialogue.ts';
import {missingCharacters} from '../src/core/glyphs.ts';
import {commandWarnings} from '../src/core/structural-diagnostics.ts';
import {LanguageSession} from '../src/renderer/session.ts';
import {planRename, buildRename} from '../src/renderer/rename.ts';
import {commands, planFormat} from '../src/renderer/format.ts';
import {widgetProperties, commandSource} from '../src/renderer/widgets.ts';
import {triggerSequence} from '../src/renderer/localization.ts';

const session = bytes => new LanguageSession({sourceId: 'fixture', bytes, revision: 'saved'});

test('one reference has the same target in Preview, glyphs, Visual, trigger comparison and rename', () => {
  const token = '{+\t 雪_Id}';
  const source = '雪_ID=𠀀{trigger 04 cue}\r\nCALL=# literal ' + token + '\n  # ' + token + '\r  {future x}';
  const file = session(Buffer.from('\uFEFF' + source, 'utf16le').swap16());
  const language = file.language();
  const expanded = resolveEntry(language, 'CALL', new Set());
  assert.ok(expanded.startsWith('# literal 𠀀'), expanded);
  assert.deepEqual(triggerSequence(expanded), ['4']);
  const scan = missingCharacters(language, 'CALL', {emoji: () => false, glyphs: new Set()});
  assert.deepEqual([...scan.references], ['雪_id']);
  const {anchor} = scan.missing.find(item => item.character === '𠀀').occurrences[0];
  assert.equal(source.slice(anchor.from, anchor.to), token);
  const body = file.projection('CALL').text;
  assert.deepEqual(commands(body).filter(t => t.widget).map(t => t.widget), ['↗ 雪_Id']);
  assert.equal(widgetProperties(token).value, '雪_Id');
  assert.deepEqual(commandWarnings('CALL', body), []);
  const plan = planRename(new Map([['en', file]]), new Set(['en']), {from: '雪_ID', to: 'NEW'});
  const [change] = buildRename(plan, true);
  assert.deepEqual(Buffer.from(change.after.toBytes()), Buffer.from('\uFEFF' +
    source.replace('雪_ID=', 'NEW=').replace('雪_Id', 'NEW'), 'utf16le').swap16());
});

test('game lookup skips only leading whitespace and never repairs a broken insert on read or rename', () => {
  const body = '{+ id }{+ID\t}{+ID\u00a0}';
  const bytes = Buffer.from('ID=𠀀\r\nCALL=' + body + '\nGOOD={+\t id}{+\u0085ID}');
  const file = session(bytes);
  const language = file.language();
  const notes = new Set();
  assert.equal(resolveEntry(language, 'CALL', notes), '[XXX][XXX][XXX]');
  assert.deepEqual([...notes], ['id ', 'id\t', 'id\u00a0'].map(key => 'Unresolved or recursive insert: ' + key));
  assert.equal(resolveEntry(language, 'GOOD', notes), '𠀀𠀀');
  const scan = missingCharacters(language, 'CALL', {emoji: () => false, glyphs: new Set()});
  assert.deepEqual(scan.missing, []);
  assert.equal(scan.references.has('id'), false);
  assert.deepEqual(commandWarnings('CALL', body).map(w => [body.slice(w.from, w.to), w.issue]),
    ['{+ id }', '{+ID\t}', '{+ID\u00a0}'].map(raw => [raw, 'reference-padding']));
  assert.deepEqual(commandWarnings('GOOD', '{+\t id}{+\u0085ID}\n # {+ ID }'), []);
  const [change] = buildRename(planRename(new Map([['en', file]]), new Set(['en']), {from:'ID', to:'NEW'}), true);
  assert.equal(change.after.text, 'NEW=𠀀\r\nCALL=' + body + '\nGOOD={+\t NEW}{+\u0085NEW}');
  assert.equal(file.dirty, false);
  assert.deepEqual(Buffer.from(file.document.toBytes()), bytes);
});

test('only a literal {+ opener expands, malformed targets retain compiler diagnostics', () => {
  const file = session(Buffer.from('X=ok\nD={+X}{+ X}{ +X}{+X extra}{+}{future X}'));
  const notes = new Set();
  assert.equal(resolveEntry(file.language(), 'D', notes), 'okok{ +X}[XXX][XXX]{future X}');
  assert.ok(notes.has('Unresolved or recursive insert: x extra'));
  assert.equal(commands('{ +X}')[0].widget, undefined);
  assert.notEqual(widgetProperties('{ +X}').kind, 'reference');
  assert.deepEqual(commandWarnings('D', '{+}{ +}{+ X}').map(w => w.from), [0]);
});

test('unchanged widget properties keep the authored spelling and defaults', () => {
  for (const raw of ['{.50}', '{anchor TOP}', '{s}', '{+ old }', '{savedata}', '{trigger 004   cue   label }',
    '[bird]', '[BIRD  flip right normal extra]', '{ portrait bird right pop }', '{portrait none}']) {
    assert.equal(commandSource(widgetProperties(raw), raw), raw);
  }
});

test('property edits patch only requested fields', () => {
  const change = (raw, patch) => commandSource({...widgetProperties(raw), ...patch}, raw);
  assert.equal(change('{.50}', {value: '0.5'}), '{.50}');
  assert.equal(change('{+ old}', {value: 'OLD'}), '{+ old}');
  assert.equal(change('{+ old }', {value: 'NEW'}), '{+ NEW}');
  assert.equal(change('{anchor  TOP future }', {value: 'middle'}), '{anchor  middle future }');
  assert.equal(change('{trigger 004   cue   label }', {silent: true}), '{silent_trigger 004   cue   label }');
  assert.equal(change('{trigger 004   cue   label }', {value: '5'}), '{trigger 5   cue   label }');
  assert.equal(change('{ portrait BIRD   flip right normal extra }', {side: 'left'}),
    '{ portrait BIRD   flip left normal extra }');
  assert.equal(change('[BIRD flip]', {expression: 'happy'}), '[BIRD flip happy]');
  assert.equal(change('[BIRD  right normal future]', {options: ['pop']}), '[BIRD  right normal future pop]');
});

test('explicitly reapplying effective formatting produces no edit plan', () => {
  for (const [raw, effect, value] of [['{#red}abc{#}', 'color', '#ff0000'], ['{>> 2.00}abc{/>>}', 'speed', '2'],
    ['{^ 1.50}abc{/^}', 'size', '1.5'], ['{femto_obfuscated 50 FULL}abc{/femto_obfuscated}', 'obfuscate', '50 full']]) {
    const at = raw.indexOf('abc');
    assert.equal(planFormat(raw, at, at + 3, effect, value, false), undefined);
  }
});

test('edits to a bracketed attribute retain argument separators, unrelated options and closing aliases', () => {
  for (const [raw, effect, value, old, replacement] of [
    ['{>>   2.00}abc{/>>}', 'speed', '3', '2.00', '3'],
    ['{#red}abc{#}', 'color', '#aabbcc', 'red', 'aabbcc'],
    ['{^  1.50}abc{/^}', 'size', '2', '1.50', '2'],
    ['{femto_obfuscated 50 FULL extra}abc{/femto_obfuscated}', 'obfuscate', '20 full', '50', '20'],
  ]) {
    const at = raw.indexOf('abc');
    const plan = planFormat(raw, at + 3, at, effect, value, false);
    const start = raw.indexOf(old);
    assert.deepEqual(plan.changes, [{from: start, to: start + old.length, insert: replacement}]);
    assert.equal(raw.replace(old, replacement).slice(plan.head, plan.anchor), 'abc');
  }
});

test('a no-op preserves the same document and mixed line endings with a dirty neighbor', () => {
  const file = session(Buffer.from('\uFEFFABC={.50}\r\n # comment\rB\nLAST=text'));
  file.edit('LAST', [{from: 0, to: 0, text: '!'}], '!text');
  const before = file.document;
  const {text} = file.projection('ABC');
  file.edit('ABC', [{from: 0, to: text.length, text}], text);
  assert.equal(file.document, before);
  assert.ok(file.dirty && !file.entryDirty('ABC'));
});
