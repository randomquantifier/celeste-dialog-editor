import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readLanguage} from '../src/core/dialogue.ts';
import {obfuscation} from '../src/core/dialogue-syntax.ts';
import {replacementIssues, SubstitutionBucket} from '../src/core/text-substitution.ts';
import {createPreview} from '../src/core/engine.ts';

const metric = (id, width, advance) => ({id, width, advance, x: 0, y: 0, dx: 0, dy: 0, height: 8, page: 0, kerning: new Map()});
const a = metric(65, 4, 8), lower = metric(97, 6, 10), b = metric(66, 4, 14);
const astral = metric(0x10041, 4, 30), privateUse = metric(0xe001, 4, 10);
const font = {glyphs: new Map([a, lower, b, astral, privateUse].map(m => [m.id, m])), size: 64};
const bucket = new SubstitutionBucket(font, new Map());

test('width groups, original exclusion, full pool and UTF-16 Char measurements', () => {
  const options = {kind: 'obfuscate', allowOriginal: 0, full: false};
  const g = {metric: a, substitution: options};
  const choose = (r1, r2) => {
    const sequence = [r1, r2];
    return bucket.choose(g, () => sequence.shift());
  };
  assert.equal(choose(0, 0), b);
  assert.equal(choose(0, .99), privateUse);
  g.substitution = {...options, allowOriginal: 1};
  assert.equal(choose(0, 0), a);
  g.substitution = {...options, full: true};
  assert.equal(choose(0, 0), lower);
  assert.equal(choose(0, .99), b);
  g.metric = metric(67, 8, 20);
  assert.equal(choose(0, 0), a, 'full can replace an original absent in the draw bucket');
  g.substitution = options;
  assert.equal(choose(0, 0), undefined);
  g.metric = lower;
  assert.equal(bucket.missing(g), 'pool');
  assert.equal(choose(0, 0), undefined);
  g.substitution = {...options, allowOriginal: 1};
  assert.equal(bucket.missing(g), undefined);
  assert.equal(choose(0, 0), lower);
  g.metric = astral;
  assert.equal(bucket.changeCase(g, true), lower);
  assert.equal(bucket.advanceDifference(g, lower), lower.advance - a.advance);
  assert.deepEqual(obfuscation(['full']), {percent: 50, full: false, invalid: true});
  assert.deepEqual(obfuscation(['bad', 'FULL', 'extra']), {percent: 50, full: true, invalid: true});
});

// Capture the actual source crop and destination passed by the bitmap renderer.
test('draw timing, source hits and fallback stay independent of substituted ink', async t => {
  const draws = [];
  const paint = {save() {}, restore() {}, clearRect() {}, translate() {}, beginPath() {}, roundRect() {}, fill() {},
    fillRect() {}, drawImage(image, x, y, width) { draws.push({crop: image.crop, x, y, width}); }};
  const canvas = {width: 1800, height: 400, getContext: () => paint, ownerDocument: {createElement() {
    const tile = {getContext: () => ({fillRect() {}, drawImage(_page, x) {tile.crop = x;}})};
    return tile;
  }}};
  const previous = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({width: 64, height: 16});
  t.after(() => {
    if (previous) globalThis.createImageBitmap = previous;
    else delete globalThis.createImageBitmap;
  });
  const xml = '<font><info face="Test" size="64"/><common lineHeight="64"/><pages><page id="0" file="page.png"/></pages>' +
    [a, lower, b].map((m, index) => `<char id="${m.id}" x="${index * 10}" y="0" width="${m.width}" height="8" xoffset="0" yoffset="0" xadvance="${m.advance}"/>`).join('') + '</font>';
  const random = [];
  const engine = createPreview(canvas, async path => new Blob([path.endsWith('.fnt') ? xml : 'pixels']), () => {
    assert.ok(random.length, 'unexpected random draw');
    return random.shift();
  });
  await engine.loadAssets({fonts: ['test.fnt'], content: false});
  const language = readLanguage('FONT=Test,64\nCASE={femto_caseshift}A\nOBF={femto_obfuscated 0}A\nFAIL={femto_caseshift}B');
  const end = async id => {
    const {score} = await engine.updateDialogue(language, id);
    engine.seek({page: 0, time: score.pages[0].end + .125}, 0);
    return score;
  };
  const frame = raw => {draws.length = 0; engine.render(raw, raw); return draws[0];};
  const pages = readLanguage('FONT=Test,64\nP=A{break}B');
  await engine.updateDialogue(pages, 'P');
  const refreshing = engine.updateDialogue(pages, 'P');
  engine.seek({page: 1, time: 0}, 0);
  engine.play(0);
  const navigated = engine.state();
  assert.equal(navigated.page, 1);
  assert.deepEqual((await refreshing).previous, navigated, 'layout retains navigation made while preparing a replacement');
  const stale = engine.updateDialogue(pages, 'P');
  engine.cancelUpdate();
  assert.equal(await stale, undefined);
  const score = await end('CASE');
  const positions = structuredClone(score.sourcePositions);
  const initial = frame(0);
  assert.equal(initial.crop, 0);
  assert.deepEqual(frame(49), initial);
  random.push(.25);
  const changed = frame(50);
  assert.deepEqual([changed.crop, changed.x, changed.width], [10, initial.x - 1, 6]);
  assert.deepEqual(frame(99), changed);
  assert.deepEqual(engine.hitTest(initial.x + 57, initial.y + 65).origin, score.pages[0].glyphs[0].origin);
  assert.equal(engine.hitTest(changed.x + 56, changed.y + 65), undefined);
  assert.deepEqual(score.sourcePositions, positions);
  assert.equal(score.pages[0].glyphs[0].character, 'A');
  await end('OBF');
  random.push(0, .5, .9, .1);
  assert.equal(frame(0).crop, 20);
  assert.equal(frame(1).crop, 20);
  const failed = await end('FAIL');
  frame(0);
  random.push(.25);
  assert.equal(frame(50).crop, 20);
  assert.equal(failed.diagnostics.size, 1);
  assert.equal(random.length, 0);
});

test('four-line Impact diagnostics examine transient draw buckets and retain the exact source', () => {
  const high = {size: 96, glyphs: new Map([[65, a]])};
  const buckets = new Map([[font, bucket], [high, new SubstitutionBucket(high, new Map())]]);
  const origin = {source: {sourceId: 'test', from: 3, to: 4}, via: []};
  const glyph = {character: 'A', metric: a, origin, scale: 1.25, impact: true, substitution: {kind: 'case'}};
  const page = {lines: 4, glyphs: [glyph]};
  assert.deepEqual(replacementIssues([page], [font, high], 64, f => buckets.get(f)), [{character: 'A', origin, cause: 'case'}]);
  assert.deepEqual(replacementIssues([{...page, glyphs: [{...glyph, impact: false}]}], [font, high], 64, f => buckets.get(f)), []);
});
