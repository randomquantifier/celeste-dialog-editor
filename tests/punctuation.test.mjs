import assert from 'node:assert/strict';
import {test} from 'node:test';
import {EditorSelection, EditorState, Transaction} from '@codemirror/state';
import {history, redo, undo} from '@codemirror/commands';
import {punctuationWarnings} from '../src/core/punctuation.ts';
import {punctuationExtension, punctuationFix} from '../src/renderer/punctuation.ts';
import {LanguageSession} from '../src/renderer/session.ts';

const check = (body, id = 'ENTRY', file = 'English.txt') => punctuationWarnings(file, id, body);

test('suggests explicit ASCII replacements and leaves English typography and other Unicode alone', () => {
  const warnings = check('I’m “ready” — yes–no… Ａ ① é ́ 😀，。！？：；（a）　b、．｡､\nOpen［\nClose】');
  assert.equal(warnings.map(item => item.character).join(''), '，。！？：；（）　、．｡､［】');
  assert.equal(warnings.map(item => item.fix.text).join(''), ',.!?:;() ,..,[]');
  assert.equal(warnings[0].from, 'I’m “ready” — yes–no… Ａ ① é ́ 😀'.length);
  assert.equal(warnings[0].to, warnings[0].from + 1);
});

test('only checks authored display text, excluding comments, metadata, and command and reference arguments', () => {
  const body = '# spoken！{+OTHER？}{savedata NAME；}[MADELINE left sad。]\r\n' +
    '　 # comment！\r  Inline！ # displayed？{trigger 1 label：}{unknown （arg）}{# custom，} :mod/emoji！:\n' +
    '  {unknown arg！\r\ncontinued？} End。 {unclosed！';
  assert.deepEqual(check(body).map(item => [item.character, item.from]), [
    ['！', body.indexOf('！')], ['！', body.indexOf('Inline！') + 6],
    ['？', body.indexOf('displayed？') + 9], ['。', body.indexOf('End。') + 3],
  ]);
  for (const id of ['LANGUAGE', 'FONT', 'SPLIT_REGEX', 'COMMAS', 'PERIODS', 'ICON', 'ORDER', 'BEGIN']) {
    assert.deepEqual(check('（metadata）', id), []);
  }
  assert.deepEqual(check('　Indented！　').map(item => item.character), ['！']);
});

test('paired ASCII brackets could change portrait syntax, so only safe edits are offered', () => {
  const warnings = check('Hi［friend］！\n[MADELINE] Again】？\nOrphan［');
  assert.deepEqual(warnings.map(({replacement, fix}) => [replacement, Boolean(fix)]),
    [['[', false], [']', false], ['!', true], [']', false], ['?', true], ['[', true]]);
});

function fixAll(body) {
  const state = EditorState.create({doc: body});
  return punctuationFix(state, check(body))?.newDoc.toString() ?? body;
}

test('adds ASCII spaces only where needed next to English punctuation', () => {
  const cases = [
    ['Hello，world！', 'Hello, world!'],
    ['Hello， world！', 'Hello, world!'],
    ['Hello，  world！', 'Hello,  world!'],
    ['Hello，　world！', 'Hello, world!'],
    ['Note：first；second。Third', 'Note: first; second. Third'],
    ['（Hello）world', '(Hello) world'],
    ['Hello（world）again', 'Hello (world) again'],
    ['Hello，（world）again', 'Hello, (world) again'],
    ['Hello（world！）', 'Hello (world!)'],
    ['Hello［world', 'Hello [world'],
    ['Hello】world', 'Hello] world'],
    ['Hello［world］！Next', 'Hello［world］! Next'],
    ['“Hello！”Really？', '“Hello!”Really?'],
    ['ASCII,spacing!remains', 'ASCII,spacing!remains'],
  ];
  for (const [body, expected] of cases) assert.equal(fixAll(body), expected, body);
});

test('treats adjacent ASCII and full-width marks as a group for Fix All and individual fixes', () => {
  for (const [body, expected] of [
    ['What？！Really？', 'What?! Really?'],
    ['What？!Really？', 'What?! Really?'],
    ['What？！{~}Really？{/~}', 'What?! {~}Really?{/~}'],
    ['What？！{/~}!Really？', 'What?!{/~}! Really?'],
  ]) {
    assert.equal(fixAll(body), expected, body);
    for (const pick of [warnings => warnings[0], warnings => warnings.at(-1)]) {
      let state = EditorState.create({doc: body});
      for (let warnings; (warnings = check(state.doc.toString())).length;) {
        state = punctuationFix(state, [pick(warnings)]).state;
      }
      assert.equal(state.doc.toString(), expected, body);
    }
  }
});

test('keeps numeric expressions and initials together', () => {
  assert.equal(fixAll('3。14 1，000 12：30 1；2 2（3）4 -。5 （。5） A。B。 Example'),
    '3.14 1,000 12:30 1;2 2(3)4 -.5 (.5) A.B. Example');
});

test('places spaces at inline formatting boundaries and respects line breaks and opaque commands', () => {
  const cases = [
    ['Hello，{~}world{/~}', 'Hello, {~}world{/~}'],
    ['{~}Hello，{/~}{#red}world{#}', '{~}Hello,{/~} {#red}world{#}'],
    ['{big}Hello{/big}{~}（world）{/~}again', '{big}Hello{/big} {~}(world){/~} again'],
    ['{~}3。{/~}14', '{~}3.{/~}14'],
    ['Hello，{~} world{/~}', 'Hello,{~} world{/~}'],
    ['Hello！{/~}{n}World？{break}Next；\n  Physical。', 'Hello!{/~}{n}World?{break}Next;\n  Physical.'],
    ['Hello，{+REF}world！{savedata name}Next？{#}', 'Hello,{+REF}world!{savedata name}Next?{#}'],
  ];
  for (const [body, expected] of cases) assert.equal(fixAll(body), expected, body);
});

test('entry diagnoses and fixes work in either bilingual pane and preserve UTF-16 source bytes and undo history', () => {
  const original = ' # top！\r\nFONT=Font，64\rTEST=  😀 Hi，friend{+REFER}\r\n  Bye？！Next？\n' +
    '  # keep。\r\nREFER=Referenced！\nOTHER=Unrelated？';
  const french = 'TEST= Bonjour！ Ami？\r\n';
  const makeSession = (file, source) => new LanguageSession({sourceId: 'mod/' + file,
    bytes: Buffer.concat([Buffer.from([255, 254]), Buffer.from(source, 'utf16le')]), revision: 'v1'});
  const sessions = [makeSession('French.txt', french), makeSession('ENGLISH.TXT', original)];
  const fields = ['French.txt', 'ENGLISH.TXT'].map(file => punctuationExtension(file, 'TEST'));
  const views = sessions.map((session, index) => {
    const doc = session.projection('TEST').text;
    const view = {
      state: EditorState.create({doc, extensions: [history(), fields[index]],
        selection: index === 0 ? EditorSelection.single(0) : EditorSelection.single(doc.indexOf('friend') + 6, doc.indexOf('friend'))}),
      dispatch(transaction) {
        const edits = [];
        transaction.changes.iterChanges((from, to, _newFrom, _newTo, insert) => edits.push({from, to, text: insert.toString()}));
        session.edit('TEST', edits, transaction.newDoc.toString());
        view.state = transaction.state;
      },
    };
    return view;
  });
  assert.deepEqual(views[0].state.field(fields[0]).warnings, []);
  const view = views[1];
  const warnings = () => view.state.field(fields[1]).warnings;
  assert.equal(warnings().length, 4);
  const selection = view.state.selection;
  view.dispatch(punctuationFix(view.state, [warnings()[0]]));
  assert.equal(warnings().length, 3);
  const mappedSelection = EditorSelection.single(selection.main.anchor + 1, selection.main.head + 1);
  assert.ok(view.state.selection.eq(mappedSelection));
  const afterSingle = original.replace('Hi，', 'Hi, ');
  assert.equal(sessions[1].document.text, afterSingle);
  view.dispatch(punctuationFix(view.state, warnings()));
  assert.equal(warnings().length, 0);
  const afterAll = afterSingle.replace('Bye？！Next？', 'Bye?! Next?');
  assert.deepEqual(Buffer.from(sessions[1].document.toBytes()), Buffer.concat([Buffer.from([255, 254]), Buffer.from(afterAll, 'utf16le')]));
  assert.equal(sessions[0].document.text, french);
  assert.ok(view.state.selection.eq(mappedSelection));
  assert.ok(undo(view));
  assert.equal(sessions[1].document.text, afterSingle);
  assert.ok(undo(view));
  assert.equal(sessions[1].document.text, original);
  assert.ok(view.state.selection.eq(selection));
  assert.ok(redo(view) && redo(view));
  assert.equal(sessions[1].document.text, afterAll);
  const end = view.state.doc.length;
  view.dispatch(view.state.update({changes: {from: end, insert: '。'}, annotations: Transaction.userEvent.of('input.type')}));
  assert.deepEqual(warnings().map(item => item.from), [end]);
});
