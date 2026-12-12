import assert from 'node:assert/strict';
import {test} from 'node:test';
import {analyze, commands, planFormat, validatedShortcuts} from '../src/renderer/format.ts';
import {preferredId, translationNotes, triggerSequence} from '../src/renderer/localization.ts';
import {compile, readFont, readLanguage} from '../src/core/dialogue.ts';

function edit(source, start, end, effect, value, toggle) {
  const plan = planFormat(source, start, end, effect, value, toggle);
  if (!plan) return {text: source, anchor: start, head: end};
  let cursor = 0;
  let text = '';
  for (const change of plan.changes) {
    assert.ok(change.from >= cursor);
    text += source.slice(cursor, change.from) + change.insert;
    cursor = change.to;
  }
  return {...plan, text: text + source.slice(cursor)};
}

function selectText(source, word, effect, value) {
  const index = source.indexOf(word);
  return edit(source, index, index + word.length, effect, value);
}

test('whole selection formatting uses the canonical tag pair and removal restores raw source', () => {
  const expected = {wave: ['{~}', '{/~}'], shake: ['{*}', '{/*}'], impact: ['{!}', '{/!}'],
    size: ['{big}', '{/big}'], color: ['{# f94a4a}', '{#}'], speed: ['{>> 2}', '{>>}']};
  for (const [effect, [start, end]] of Object.entries(expected)) {
    const result = edit('Hello', 5, 0, effect);
    assert.equal(result.text, start + 'Hello' + end);
    assert.ok(result.anchor > result.head);
    assert.equal(edit(result.text, result.anchor, result.head, effect).text, 'Hello');
  }
});

test('partial clear and overlaps preserve outside state and unrelated raw tags', () => {
  const source = '{~}a{*}bc{/*}d{/~}e{unknown 2}f';
  const cleared = selectText(source, 'bc', 'wave');
  assert.ok(cleared.text.includes('{*}') && cleared.text.includes('{/*}') && cleared.text.includes('{unknown 2}'));
  const cursor = analyze(cleared.text).at;
  assert.equal(cursor(cleared.text.indexOf('bc')).shake, true);
  assert.equal(cursor(cleared.text.indexOf('bc')).wave, false);
  assert.equal(cursor(cleared.text.indexOf('a')).wave, true);
  assert.equal(cursor(cleared.text.indexOf('d')).wave, true);
  const mixed = selectText('a{~}b{/~}cd', 'b{/~}c', 'wave');
  assert.equal(mixed.text, 'a{~}bc{/~}d');
  assert.equal(mixed.text.slice(mixed.anchor, mixed.head), 'bc');
});

test('nested colors restore the original stack after a partial clear', () => {
  const input = '{#red}a{# blue}bc{#}d{#}e';
  const b = input.indexOf('bc');
  const output = edit(input, b, b + 1, 'color', '').text;
  const at = analyze(output).at;
  assert.deepEqual(at(output.indexOf('b', output.indexOf('a') + 1)).color, []);
  assert.deepEqual(at(output.indexOf('c')).color, ['#ff0000', '#0000ff']);
  assert.deepEqual(at(output.lastIndexOf('d')).color, ['#ff0000']);
  assert.deepEqual(at(output.lastIndexOf('e')).color, []);
  const replaced = selectText(input, 'bc', 'color', '#88ccff').text;
  assert.deepEqual(analyze(replaced).at(replaced.indexOf('bc')).color, ['#ff0000', '#88ccff']);
});

test('caret formatting affects later typing and leaves suffix unformatted', () => {
  const active = edit('abcd', 2, 2, 'wave');
  const typed = active.text.slice(0, active.head) + '中' + active.text.slice(active.head);
  assert.equal(analyze(typed).at(typed.indexOf('中')).wave, true);
  assert.equal(analyze(typed).at(typed.indexOf('cd')).wave, false);
  assert.equal(edit(active.text, active.head, active.head, 'wave').text, 'abcd');
  const inactive = edit('{*}abcd{/*}', 5, 5, 'shake');
  assert.equal(analyze(inactive.text).at(inactive.head).shake, false);
  assert.equal(analyze(inactive.text).at(inactive.text.indexOf('cd')).shake, true);
});

test('lexer protects comments and unknown commands and recognizes the vanilla variants', () => {
  const source = '# literal inline\n  # note {~}\n{#ff1144}a{#}{>> .3}b{/>>}[MADELINE right normal]{0.5}{trigger 1 name}{future w}';
  const tokens = commands(source);
  assert.equal(tokens.filter(token => token.comment).length, 1);
  assert.equal(tokens.find(token => token.raw === '{#ff1144}').format.value, '#ff1144');
  assert.equal(tokens.find(token => token.raw === '{>> .3}').format.value, '0.3');
  assert.equal(tokens.find(token => token.raw === '{future w}').widget, undefined);
  assert.equal(tokens.find(token => token.widget === 'Trigger 1').raw, '{trigger 1 name}');
  const result = edit('a\n # comment {~}\nb', 0, 2, 'wave');
  assert.equal(result.text, '{~}a{/~}\n # comment {~}\nb');
});

test('the real compiler renders generated syntax including overlapping wave, shake and color', () => {
  const font = readFont('<font><info face="Renogare" size="64"/><common lineHeight="64"/><page id="0" file="x.png"/>' +
    [65, 66, 67].map(id => `<char id="${id}" page="0" x="0" y="0" width="1" height="1" xoffset="0" yoffset="0" xadvance="15"/>`).join('') + '</font>', 'x.fnt');
  const raw = '{~}AB{/~}C';
  const combined = selectText(selectText(raw, 'B{/~}C', 'shake').text, 'B', 'color', '#55ccee').text;
  const score = compile(readLanguage('M=' + combined), 'M', font);
  assert.deepEqual(score.pages[0].glyphs.map(({character, wave, shake, color}) => [character, wave, shake, color]),
    [['A', true, false, '#d3d3d3'], ['B', true, true, '#55ccee'], ['C', false, true, '#d3d3d3']]);
});

test('localization matches the selected ID before falling back and compares trigger semantics', () => {
  assert.equal(preferredId(['FIRST', 'same'], 'SAME'), 'same');
  assert.equal(preferredId(['FIRST', 'SAME'], 'missing'), 'FIRST');
  const a = readLanguage('SHARED={trigger 0002 labels}\nD={+SHARED}{n}{silent_trigger 4}');
  const b = readLanguage('D={trigger 2 other label}{silent_trigger 4}{break}');
  assert.deepEqual(triggerSequence('{trigger 0002 text}{silent_trigger 4}'), ['2', 'silent 4']);
  assert.deepEqual(translationNotes(a, b, 'D', 'French'), []);
  const different = readLanguage('D={trigger 2}{trigger 4}{+MISSING}');
  assert.equal(translationNotes(a, different, 'D', 'French').length, 2);
});

test('formatting shortcuts can be changed or disabled while reserved save keys are protected', () => {
  assert.equal(validatedShortcuts({wave: 'Ctrl-Shift-G', shake: ''}).wave, 'Ctrl-Shift-g');
  assert.equal(validatedShortcuts({shake: ''}).shake, '');
  assert.throws(() => validatedShortcuts({wave: 'Mod-s'}), /reserved/);
  assert.throws(() => validatedShortcuts({wave: 'Shift-w'}), /modifiers/);
  assert.throws(() => validatedShortcuts({wave: 'Mod-Alt-g'}), /distinct/);
});

test('size assignments restore the surrounding multiplier and keep vanilla edits vanilla', () => {
  const body = '{^ 2}A𠀀B{/^}';
  const middle = selectText(body, '𠀀', 'size', '0.5');
  assert.equal(middle.text, '{^ 2}A{^ 0.5}𠀀{^ 2}B{/^}');
  assert.equal(middle.text.slice(middle.anchor, middle.head), '𠀀');
  assert.equal(edit('A', 0, 1, 'size', true).text, '{big}A{/big}');
  assert.equal(selectText('{^ -1}A{/^}', 'A', 'size', false).text, 'A');
});

test('Femto attributes preserve the authored selection and restore overlapping values', () => {
  const body = '{femto_obfuscated 0 full}A𠀀B{/femto_obfuscated}';
  const middle = selectText(body, '𠀀', 'obfuscate', '25');
  assert.equal(middle.text, '{femto_obfuscated 0 full}A{femto_obfuscated 25}𠀀{femto_obfuscated 0 full}B{/femto_obfuscated}');
  const both = selectText(body, '𠀀', 'caseshift');
  assert.equal(both.text.slice(both.anchor, both.head), '𠀀');
  assert.equal(analyze(both.text).at(both.head).obfuscate, '0 full');
  assert.equal(edit(both.text, both.anchor, both.head, 'caseshift').text, body);
  assert.ok(!commands('{prismatic rainbow}')[0].format);
});
