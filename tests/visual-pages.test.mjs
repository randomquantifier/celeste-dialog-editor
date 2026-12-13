import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compile, readFont, readLanguage, positionAtSource, originAtGlyph, selectFont} from '../src/core/dialogue.ts';
import {LanguageSession} from '../src/renderer/session.ts';
import {commandSource, moveWidget, pageHeaders, visualPageAtSelection, widgetDropTarget, widgetProperties} from '../src/renderer/widgets.ts';
import {commands, planFormat, validatedShortcuts, migrateShortcuts} from '../src/renderer/format.ts';

import {textRuns} from '../src/renderer/runs.ts';

const font = readFont('<font><info face="Renogare" size="64"/><common lineHeight="64"/><page id="0" file="font.png"/>' +
  [...' abcdefghjklmnopqrstuvwx'].map(c => `<char id="${c.charCodeAt(0)}" page="0" x="0" y="0" width="1" height="1" xoffset="0" yoffset="0" xadvance="300"/>`).join('') +
  '</font>', 'font.fnt');
const makeSession = raw => new LanguageSession({sourceId:'mod/Dialog/English.txt', bytes:Buffer.from(raw), revision:'fixture'});
function apply(text, changes) {
  let output = '', at = 0;
  for (const change of changes) {output += text.slice(at, change.from) + change.insert; at = change.to;}
  return output + text.slice(at);
}

test('compiler page boundaries map to explicit, source-line, and automatic headers without changing the source', () => {
  const source = '\uFEFFENTRY=a{n}b{n}c{n}d{n}e{break}f\r\ng\r\nOTHER=preserve\n';
  const session = makeSession(source);
  const score = compile(session.language(), 'ENTRY', font);
  const span = session.projection('ENTRY');
  const headers = pageHeaders(score, session.document.sourceId, span, span.text);
  assert.deepEqual(headers.map(header => header.kind), ['start','automatic','explicit','source-line']);
  assert.equal(span.text[headers[2].at], 'f');
  assert.equal(span.text[headers[3].at], 'g');
  assert.equal(positionAtSource(score, session.document.sourceId, span.from + span.offsets[headers[3].at]).page, 3);
  assert.equal(Buffer.from(session.document.toBytes()).toString(), source);
  const nested = makeSession('BASE=c{break}d\nENTRY=a{+BASE}b\n');
  const other = nested.projection('ENTRY');
  const hit = pageHeaders(compile(nested.language(), 'ENTRY', font), nested.document.sourceId, other, other.text);
  assert.deepEqual(hit.map(({at, referenced}) => [at, referenced]), [[0, false], [1, true]]);
});

test('code-point measurement wraps and paginates with full UTF-16 glyph spans', () => {
  const session = makeSession('LANGUAGE=fixture,Fixture\nFONT=Renogare,48.5\nENTRY=A𠀀{n}A{n}A{n}A 𠀀{#red}𠀁{#}');
  const fnt = readFont('<font><info face="Renogare" size="64"/><common lineHeight="64" base="51"/><page id="0" file="font.png"/>' +
    '<char id="65" x="0" y="0" width="8" height="18" xoffset="1" yoffset="10" xadvance="1100"/>' +
    '<char id="131072" x="8" y="0" width="8" height="17" xoffset="2" yoffset="9" xadvance="250"/>' +
    '<char id="32" x="0" y="0" width="0" height="0" xoffset="0" yoffset="0" xadvance="20"/>' +
    '<kerning first="65" second="131072" amount="-20"/><kerning first="65" second="65" amount="-7"/></font>', 'font.fnt');
  const language = session.language();
  const sizes = [{...fnt, size: 32}, fnt, {...fnt, size: 96}];
  assert.equal(selectFont(sizes, language.face, language.size), fnt);
  assert.equal(selectFont(sizes, language.face, 64), fnt);
  assert.equal(selectFont(sizes, language.face, 64.5).size, 96);
  assert.equal(selectFont(sizes, language.face, 100).size, 96);
  const fractional = readFont('<font><info face="Renogare" size="48.2"/><common lineHeight="32"/><page id="0" file="font.png"/>' +
    '<char id="65" x="0" y="0" width="8" height="18" xoffset="1" yoffset="10" xadvance="20"/></font>', 'fractional.fnt');
  const requested = readLanguage('FONT=Renogare,48.2\nENTRY=A');
  assert.equal(selectFont([...sizes, fractional], requested.face, requested.size), fractional);
  const score = compile(language, 'ENTRY', fnt);
  assert.equal(score.maxWidth, 1333);
  assert.deepEqual(score.pages.map(page => [page.boundary?.kind, page.lines, page.height]),
    [[undefined, 4, 256], ['automatic', 1, 64]]);
  const [first, second] = score.pages[0].glyphs;
  assert.deepEqual([first.character, second.character, second.x, second.y, second.metric.dy],
    ['A', '𠀀', 1093, 0, 9]);
  assert.deepEqual([...score.diagnostics], ['Missing glyph U+20001']);
  const span = session.projection('ENTRY');
  const {sourceId, text} = session.document;
  const headers = pageHeaders(score, sourceId, span, span.text);
  const at = span.text.lastIndexOf('𠀀');
  assert.equal(headers[1].at, at);
  for (const offset of [at, at + 1]) {
    const position = positionAtSource(score, sourceId, span.from + span.offsets[offset]);
    assert.equal(position.page, 1);
    assert.equal(position.glyph, 0);
    assert.equal(visualPageAtSelection(score, headers, position, {head: offset, assoc: 1, empty: true}), 1);
  }
  const {source} = originAtGlyph(score, 1, 0);
  assert.equal(source.to - source.from, 2);
  assert.equal(text.slice(source.from, source.to), '𠀀');
});

test('Visual caret stays on the displayed side of source line boundaries at the captured Windows offsets', () => {
  const session = makeSession('ENTRY=' + 'a'.repeat(55) + '\r\n' + 'b'.repeat(107) + '\n' +
    'c'.repeat(79) + '\r\n d');
  const span = session.projection('ENTRY');
  const {sourceId} = session.document;
  const narrowGlyphs = new Map([...font.glyphs].map(([id, glyph]) => [id, {...glyph, advance: 4}]));
  const score = compile(session.language(), 'ENTRY', {...font, glyphs: narrowGlyphs});
  const headers = pageHeaders(score, sourceId, span, span.text);
  assert.deepEqual(headers.map(header => header.at), [0, 56, 164, 245]);
  const mapping = head => positionAtSource(score, sourceId, span.from + span.offsets[head]);
  for (const [head, next, page] of [[163, 164, 1], [243, 245, 2]]) {
    const position = mapping(head);
    assert.equal(position.page, page + 1);
    assert.equal(score.pages[position.page].boundary.kind, 'source-line');
    assert.equal(visualPageAtSelection(score, headers, position, {head, assoc: -1, empty: true}), page);
    assert.equal(visualPageAtSelection(score, headers, mapping(next), {head: next, assoc: 1, empty: true}), page + 1);
  }
});

test('Visual boundary association preserves forward navigation, range selection, and referenced pages', () => {
  const session = makeSession('ENTRY=a{n}b{n}c{n}d{n}e{break}f\ng');
  const span = session.projection('ENTRY');
  const {sourceId} = session.document;
  const score = compile(session.language(), 'ENTRY', font);
  const headers = pageHeaders(score, sourceId, span, span.text);
  for (const {at, page, kind} of headers.slice(1)) {
    const position = positionAtSource(score, sourceId, span.from + span.offsets[at]);
    assert.equal(position.page, page, kind);
    assert.equal(visualPageAtSelection(score, headers, position, {head: at, assoc: -1, empty: true}), page - 1, kind);
    assert.equal(visualPageAtSelection(score, headers, position, {head: at, assoc: 0, empty: true}), page, kind);
    assert.equal(visualPageAtSelection(score, headers, position, {head: at, assoc: -1, empty: false}), page, kind);
  }
  const authored = span.text.indexOf('{break}');
  const authoredPosition = positionAtSource(score, sourceId, span.from + span.offsets[authored]);
  assert.equal(visualPageAtSelection(score, headers, authoredPosition, {head: authored, assoc: -1, empty: true}), 1);
  const inside = makeSession('BASE=c{break}d\nENTRY=a{+BASE}b\n');
  const projection = inside.projection('ENTRY');
  const id = inside.document.sourceId;
  const referencedScore = compile(inside.language(), 'ENTRY', font);
  const referencedHeaders = pageHeaders(referencedScore, id, projection, projection.text);
  const reference = referencedScore.sourcePositions.find(position => position.page === 1);
  assert.ok(referencedHeaders[1].referenced);
  assert.equal(visualPageAtSelection(referencedScore, referencedHeaders, reference, {head: 1, assoc: -1, empty: true}), reference.page);
});

test('atomic command moves keep exact source across pages, snap drops, and preserve neighboring bytes', () => {
  const input = '\uFEFFE=a[MADELINE   left normal]{.50}{break}bc{future tag}d  \r\nF=unchanged\n';
  const session = makeSession(input);
  const {text} = session.projection('E');
  const portrait = commands(text).find(token => token.raw.startsWith('['));
  const wait = commands(text).find(token => token.raw === '{.50}');
  assert.equal(widgetDropTarget(text, text.indexOf('future') + 1), text.indexOf('{future'));
  const moved = moveWidget(text, portrait, text.indexOf('bc') + 1);
  const result = apply(text, moved.changes);
  assert.equal(result.slice(moved.from, moved.to), portrait.raw);
  assert.equal(result, 'a{.50}{break}b[MADELINE   left normal]c{future tag}d');
  session.edit('E', moved.changes.map(change => ({...change, text: change.insert})), result);
  assert.equal(Buffer.from(session.document.toBytes()).toString(), '\uFEFFE=' + result + '  \r\nF=unchanged\n');
  assert.equal(moveWidget(text, wait, wait.from + 2), undefined);
});

test('property edits preserve recognized portrait options and trigger labels', () => {
  const portrait = widgetProperties('[birb right normal flip upsidedown pop]');
  assert.deepEqual(portrait.options, ['flip','upsidedown','pop']);
  assert.equal(commandSource({...portrait, side:'left'}, '[birb right normal flip upsidedown pop]'),
    '[birb left normal flip upsidedown pop]');
  assert.equal(commandSource({...widgetProperties('{silent_trigger 4 description of cue}'), value:'5'}),
    '{silent_trigger 5 description of cue}');
  assert.equal(commandSource({...widgetProperties('{.5}'), value:'1.25'}), '{1.25}');
  assert.equal(commandSource({...widgetProperties('{+OLD}'), value:'NEW'}), '{+NEW}');
  assert.equal(commandSource({kind:'wait', value:'Infinity'}), undefined);
});

test('Visual formatting edits speed across effects and clears a nested color without changing adjacent runs', () => {
  const source = '{~}a{>> 2}b{#red}c{#blue}d{#}e{/~}f{/>>}g{#}';
  const from = source.indexOf('b{');
  const to = source.indexOf('f{') + 1;
  const changeSpeed = value => apply(source, planFormat(source, from, to, 'speed', value, false).changes);
  // The live formatter writes the equivalent {>>} reset.
  assert.equal(changeSpeed('0.5'), source.replace('{>> 2}', '{>> 0.5}').replace('{/>>}', '{>>}'));
  assert.equal(changeSpeed(''), source.replace('{>> 2}', '').replace('{/>>}', ''));

  const blue = textRuns(source).find(run => run.attributes.color === '#0000ff');
  const recolor = value => apply(source, planFormat(source, blue.from, blue.to, 'color', value, false).changes);
  // Restoring the outer color removes the nested tags. Clearing color leaves only d unstyled by color.
  assert.equal(recolor('#ff0000'), source.replace('{#blue}d{#}', 'd'));
  assert.equal(recolor(''), source.replace('{#blue}d{#}', '{#}d{# ff0000}'));
});

test('old DevTools binding migrates and both platform aliases participate in conflict checks', () => {
  assert.equal(migrateShortcuts({impact:'Mod-Alt-i', shake:'Mod-Alt-j'}).impact,'Mod-b');
  assert.throws(() => validatedShortcuts({impact:'Cmd-Alt-i'}), /Developer Tools/);
  assert.throws(() => validatedShortcuts({impact:'Ctrl-Shift-i'}), /Developer Tools/);
  assert.throws(() => validatedShortcuts({impact:'Mod-v'}), /reserved/);
  assert.throws(() => validatedShortcuts({impact:'Cmd-i'}), /distinct/);
  assert.throws(() => validatedShortcuts({impact:'Ctrl-i'}), /distinct/);
});

test('derived runs merge equivalent effective attributes across hidden tag boundaries', () => {
  const source = '{big}Alpha bravo charlie{/big}';
  const start = source.indexOf('bravo');
  const wave = planFormat(source, start, start + 'bravo'.length, 'wave');
  const styled = apply(source, wave.changes);
  const runs = textRuns(styled);
  assert.deepEqual(runs.map(({from, to, attributes}) => [styled.slice(from, to), attributes]), [
    ['Alpha ', {size:true}], ['bravo', {wave:true, size:true}], [' charlie', {size:true}],
  ]);
  const {from, to} = runs[1];
  const removed = apply(styled, planFormat(styled, from, to, 'wave', false, false).changes);
  assert.equal(removed, source);
  assert.equal(textRuns(removed).length, 1);
  const equivalent = '{#red}A{#ff0000}B{#}C{#}{n}{#red}D{#}{+BASE}{#red}E{#}';
  assert.deepEqual(textRuns(equivalent).map(({from, to, attributes}) => [equivalent.slice(from, to), attributes]), [
    ['A{#ff0000}B{#}C', {color:'#ff0000'}], ['D', {color:'#ff0000'}], ['E', {color:'#ff0000'}],
  ]);
});

test('removing one run attribute keeps the original attribute on the surrounding runs', () => {
  const raw = '\uFEFFENTRY={big}Alpha {~}bravo{/~} charlie{/big}  \r\nNEIGHBOR={future tag} Keep\n';
  const session = makeSession(raw);
  const {text} = session.projection('ENTRY');
  const middle = textRuns(text)[1];
  const clear = planFormat(text, middle.from, middle.to, 'size', false, false);
  const result = apply(text, clear.changes);
  assert.deepEqual(textRuns(result).map(run => run.attributes), [{size:true}, {wave:true}, {size:true}]);
  session.edit('ENTRY', clear.changes.map(({from, to, insert}) => ({from, to, text:insert})), result);
  const saved = Buffer.from(session.document.toBytes()).toString();
  assert.equal(saved, '\uFEFFENTRY={big}Alpha {~}{/big}bravo{big}{/~} charlie{/big}  \r\nNEIGHBOR={future tag} Keep\n');
});

test('anchor widget edits the three named game positions and reads case-insensitive arguments', () => {
  for (const value of ['top', 'middle', 'bottom']) {
    const properties = widgetProperties('{anchor ' + value.toUpperCase() + '}');
    assert.deepEqual(properties, {kind: 'anchor', value});
    assert.equal(commandSource(properties), '{anchor ' + value + '}');
  }
  assert.equal(commandSource({kind: 'anchor', value: 'left'}), undefined);
});
