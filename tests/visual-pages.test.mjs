import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compile, readFont, positionAtSource} from '../src/core/dialogue.ts';
import {LanguageSession} from '../src/renderer/session.ts';
import {commandSource, editEffect, effectRanges, moveWidget, pageHeaders, widgetDropTarget, widgetProperties} from '../src/renderer/widgets.ts';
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

test('range marker editing removes only its own tags and keeps crossing and nested effects', () => {
  const source = '{~}a{>> 2}b{#red}c{#blue}d{#}e{/~}f{/>>}g{#}';
  const ranges = effectRanges(source);
  const speed = ranges.find(range => range.effect === 'speed');
  assert.equal(source.slice(speed.body.from, speed.body.to), 'b{#red}c{#blue}d{#}e{/~}f');
  assert.equal(apply(source, editEffect(speed, '0.5')), source.replace('{>> 2}', '{>> 0.5}'));
  assert.equal(apply(source, editEffect(speed)), source.replace('{>> 2}', '').replace('{/>>}', ''));
  const blue = ranges.find(range => range.value === '#0000ff');
  assert.equal(apply(source, editEffect(blue)), source.replace('{#blue}d{#}', 'd'));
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
