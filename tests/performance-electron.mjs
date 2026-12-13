import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {setTimeout as wait} from 'node:timers/promises';

import {benchmarkDialogue, createContent} from './support/fixtures.mjs';
import {processClosed, stopProcess} from './support/process.mjs';
import {dialogueFile, gameContent, optionalCheck, realResources, requireDialogueIds} from './support/real-resources.mjs';

const probe = process.argv.includes('--background-probe');
if (probe && (process.argv.includes('--foreground') || realResources)) throw new Error('Hidden probes require generated fixtures only.');
if (probe && ['BENCH_STRESS', 'BENCH_EFFECTS', 'BENCH_PROBLEMS', 'BENCH_WARNING_FIXTURE', 'BENCH_CPU_PROFILE']
  .some(key => process.env[key])) throw new Error('Only BENCH_IDS applies to the background probe.');
if (!probe && !process.argv.includes('--foreground')) {
  throw new Error('Benchmarks require foreground approval. Run npm run bench -- --foreground for comparable timing.');
}

const realMod = realResources && process.env.BENCH_MOD_DIR;
const realContent = realMod && await optionalCheck('real-project benchmark', async () => {
  const content = await gameContent(process.env.CELESTE_CONTENT_DIR);
  await requireDialogueIds(await dialogueFile(realMod),
    [process.env.BENCH_SHORT_ID, process.env.BENCH_LONG_ID || 'SSC2025_corkr900_cs_pirateship']);
  return content;
});
if (realMod && !realContent) process.exit(0);
const count = Number(process.env.BENCH_IDS || 2000);
const problems = process.env.BENCH_PROBLEMS;
const warningFixture = problems === 'scan' || process.env.BENCH_WARNING_FIXTURE === '1';
const denseEffects = !realMod && process.env.BENCH_EFFECTS === '1';
const stress = !realMod && process.env.BENCH_STRESS === '1';
if (stress && count < 100) throw new Error('BENCH_STRESS requires at least 100 synthetic entries.');
const folder = await mkdtemp(join(tmpdir(), 'celeste-performance-'));
const mod = realMod || join(folder, probe ? 'Review Mod' : 'Synthetic');
const profile = join(folder, 'profile');
const alternate = join(folder, 'Alternate');
let processHandle;
let closed;
let socket;
async function benchmark() {
  const content = realContent || await createContent(folder);
  await mkdir(profile);
  if (!realMod) {
    await mkdir(join(mod, 'Dialog'), {recursive: true});
    const source = benchmarkDialogue(count, denseEffects, warningFixture);
    const references = stress ? '\r\nREFERENCE_PROBE={+REFERENCE_MIDDLE}\r\nREFERENCE_MIDDLE={+ENTRY_0}' : '';
    await Promise.all(['English', 'French'].map(lang => writeFile(join(mod, 'Dialog', lang + '.txt'), source + references)));
    if (stress || probe) {
      await mkdir(join(alternate, 'Dialog'), {recursive: true});
      await writeFile(join(alternate, 'Dialog', 'English.txt'), 'ALTERNATE=The other project.');
    }
  }
  const recent = (stress || probe ? [mod, alternate] : [mod]).map(mod => ({content: resolve(content), mod: resolve(mod)}));
  await writeFile(join(profile, 'editor-preferences.json'), JSON.stringify({recent, context: {}}));
  const electron = createRequire(import.meta.url)('electron');
  const start = performance.now();
  processHandle = spawn(electron, ['--remote-debugging-port=0', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--user-data-dir=' + profile, process.cwd(),
    ...(process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [])],
    {env: {...process.env, CELESTE_SMOKE_BACKGROUND: probe ? '1' : '0'}});
  closed = processClosed(processHandle);
  let launchError;
  processHandle.on('error', error => {launchError = error;});
  let log = '';
  processHandle.stderr.on('data', data => {log += data;});
  async function until(check) {
    const deadline = performance.now() + 120000;
    while (performance.now() < deadline) {
      const result = await check();
      if (result) return result;
      await wait(15);
    }
    throw new Error('Benchmark timed out. ' + log.slice(-1200));
  }
  const address = await until(() => {
    if (launchError) throw launchError;
    if (processHandle.exitCode !== null) throw new Error('Electron exited before DevTools started: ' + log);
    return log.match(/DevTools listening on ws:\/\/([^/]+)\//)?.[1];
  });
  const target = await until(async () => (await fetch('http://' + address + '/json/list').then(response => response.json()))
    .find(item => item.type === 'page' && item.url.endsWith('/index.html')));
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {socket.onopen = resolve; socket.onerror = reject;});
  let serial = 0;
  let dragData;
  const pending = new Map();
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Input.dragIntercepted') dragData = message.params.data;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  };
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      pending.set(++serial, {resolve, reject});
      socket.send(JSON.stringify({id: serial, method, params}));
    });
  }
  async function run(expression) {
    const result = await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  const view = "document.querySelector('.source-pane .cm-content').cmTile.root.view";
  const keyboard = async (key, code, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await call('Input.dispatchKeyEvent', {type, key, code, modifiers});
  };
  const waitForPaint = () => run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  if (probe) {
    const script = await readFile(new URL('./support/background-probe.js', import.meta.url), 'utf8');
    await until(() => run("Boolean(document.querySelector('.entry.selected'))"));
    const timings = await run(script + '\nbackgroundProbe().then(probe => (window.probe = probe).timings)');
    const cycles = [];
    for (let i = 0; i < 8; i++) {
      await run('window.probe.cycle()');
      await call('HeapProfiler.collectGarbage');
      cycles.push({heap: (await call('Runtime.getHeapUsage')).usedSize, ...await run('window.probe.snapshot()')});
    }
    console.log(JSON.stringify({runtime: 'hidden Chromium', count, timings, cycles}));
    return;
  }
  await call('Page.bringToFront');
  await call('Performance.enable');
  if (process.env.BENCH_CPU_PROFILE) {await call('Profiler.enable'); await call('Profiler.start');}
  await until(() => run("Boolean(document.querySelector('.entry.selected') && !document.querySelector('.preview canvas')?.hidden)"));
  const opening = performance.now() - start;
  const startup = await run('window.__benchProfile ?? []');
  if (problems) await run("document.querySelector('.problems-toggle').click()");
  const inspect = async () => Object.fromEntries((await call('Performance.getMetrics')).metrics
    .filter(item => ['JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes', 'TaskDuration', 'ScriptDuration', 'LayoutDuration'].includes(item.name))
    .map(item => [item.name, item.value]));
  const before = await inspect();
  const initial = await run("document.querySelector('.entry.selected').dataset.entryId");
  const short = (realMod && process.env.BENCH_SHORT_ID) || initial;
  const longer = (realMod && process.env.BENCH_LONG_ID) || (realMod ? 'SSC2025_corkr900_cs_pirateship' : 'ENTRY_1');
  async function field(selector, value) {
    await run(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      const cls = element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(cls.prototype, 'value').set.call(element, ${JSON.stringify(value)});
      element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', {bubbles:true}));
    })()`);
  }
  const filter = query => field('input[aria-label="Search dialogue IDs"]', query);
  async function select(id) {
    await filter(id);
    const idString = JSON.stringify(id);
    await until(() => run(`Boolean([...document.querySelectorAll('.entry')].find(row => row.dataset.entryId?.toLowerCase() === ${idString}.toLowerCase()))`));
    const at = performance.now();
    await run(`[...document.querySelectorAll('.entry')].find(row => row.dataset.entryId?.toLowerCase() === ${idString}.toLowerCase()).click()`);
    await until(() => run(`document.querySelector('.source-pane .panel-heading code')?.textContent?.toLowerCase() === (${idString} + '=').toLowerCase()`));
    await run(`(() => {const view = ${view}; view.dom.closest('.source-pane').dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})); view.focus();})()`);
    await waitForPaint();
    const editorMs = performance.now() - at;
    await until(() => run("!document.querySelector('.preview canvas').hidden && document.querySelector('.preview-stage').getAttribute('aria-busy') !== 'true'"));
    return {editorMs, previewMs: performance.now() - at};
  }
  const stats = values => {
    const sorted = [...values].sort((a,b) => a-b);
    return {median: +sorted[Math.floor(sorted.length / 2)].toFixed(1), p95: +sorted[Math.ceil(sorted.length * .95) - 1].toFixed(1)};
  };
  await run(`window.__benchMutations = {rows: 0, editor: 0};
    new MutationObserver(records => window.__benchMutations.rows += records.length).observe(document.querySelector('.entry-list'), {subtree:true,childList:true,attributes:true});`);
  const stages = [];
  async function stage(mode, id, filtered, localized = false) {
    await select(id);
    if (!filtered) await filter('');
    await run(`(() => {const view = ${view}; view.dom.closest('.source-pane').dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})); view.focus();})()`);
    await run(`[...document.querySelectorAll('.segmented button')].find(button => button.textContent === '${mode}').click()`);
    await wait(420);
    await run(`(() => {const view = ${view}; view.dispatch({selection:{anchor:Math.min(2, view.state.doc.length)}}); view.focus();
      window.__benchMutations.rows = 0; window.__benchProfile?.splice(0); })()`);
    const caret = [], typing = [];
    for (let i = 0; i < 10; i++) {
      const at = performance.now();
      await keyboard(i % 2 ? 'ArrowLeft' : 'ArrowRight', i % 2 ? 'ArrowLeft' : 'ArrowRight', i < 5 ? 0 : 8);
      await waitForPaint();
      caret.push(performance.now() - at);
    }
    if (problems === 'scan' && stages.length === 0) await field('select[aria-label="Scan scope"]', 'mod');
    for (let i = 0; i < 10; i++) {
      const at = performance.now();
      await call('Input.insertText', {text: 'x'});
      await waitForPaint();
      typing.push(performance.now() - at);
    }
    await wait(450);
    const detail = await run(`({rows:window.__benchMutations.rows, profile: window.__benchProfile ?? [],
      mountedRows: document.querySelectorAll('.entry-list .entry').length})`);
    stages.push({mode, entry: id === longer ? 'long' : 'short', filtered, localized, caret: stats(caret), typing: stats(typing),
      mountedRows:detail.mountedRows, rowMutations:detail.rows,
      timings: Object.fromEntries([...new Set(detail.profile.map(item => item[0]))].map(label => {
        const times = detail.profile.filter(item => item[0] === label).map(item => item[1]);
        return [label,{calls: times.length, total: +times.reduce((a,b)=>a+b,0).toFixed(1), ...stats(times)}];
      }))});
    await keyboard('z', 'KeyZ', process.platform === 'darwin' ? 4 : 2);
    await wait(250);
  }
  await stage('Source', short, false);
  if (problems === 'scan' && !realMod) {
    await until(() => run(`document.querySelector('.problems-toggle').getAttribute('aria-label').includes('${count * 2} warnings')`));
    assert.ok(await run("document.querySelectorAll('.problem-row').length < 50"));
  }
  await stage('Source', short, true);
  await stage('Visual', longer, false);
  await stage('Visual', longer, true);
  let effectFrames;
  if (denseEffects) {
    await stage('Visual', 'ENTRY_2', false);
    stages.at(-1).entry = 'dense effects';
    // Observe the real paint loop on this disposable canvas. Count unique
    // drawn tiles without retaining the tiles, and restore the methods afterward.
    effectFrames = await run(`(async () => {
      const editor = ${view}, doc = editor.state.doc, canvas = document.querySelector('.preview canvas');
      const ctx = canvas.getContext('2d'), seen = new WeakSet(), durations = [], tiles = [];
      const original = {clearRect: ctx.clearRect, save: ctx.save, restore: ctx.restore, drawImage: ctx.drawImage};
      let start = 0, depth = 0, bytes = 0, count = 0, editorMutations = 0;
      const observer = new MutationObserver(records => editorMutations += records.length);
      observer.observe(editor.contentDOM, {childList: true, subtree: true, characterData: true});
      ctx.clearRect = function(...args) {start = performance.now(); return original.clearRect.apply(this, args);};
      ctx.save = function() {depth++; return original.save.call(this);};
      ctx.restore = function() {
        original.restore.call(this);
        if (--depth === 0 && start) {durations.push(performance.now() - start); tiles.push(count);}
      };
      ctx.drawImage = function(image, ...args) {
        if (image instanceof HTMLCanvasElement && !seen.has(image)) {seen.add(image); bytes += image.width * image.height * 4; count++;}
        return original.drawImage.call(this, image, ...args);
      };
      try {
        await new Promise(resolve => setTimeout(resolve, 2200));
        return {durations, warmTiles: tiles[Math.floor(tiles.length / 2)], tiles: count, bytes,
          stableDocument: editor.state.doc === doc, editorMutations};
      } finally {Object.assign(ctx, original); observer.disconnect();}
    })()`);
    assert.ok(effectFrames.stableDocument && effectFrames.durations.length > 10 && effectFrames.editorMutations === 0);
    const {durations, ...counts} = effectFrames;
    effectFrames = {...counts, frames: durations.length, paintMs: stats(durations)};
  }
  const second = await run(`[...document.querySelectorAll('select[aria-label="Second language"] option')].at(-1)?.value`);
  if (second) {
    await field('select[aria-label="Second language"]', second);
    await until(() => run("document.querySelectorAll('.source-pane').length === 2"));
    await stage('Visual', longer, false, true);
    await field('select[aria-label="Second language"]', '');
  }
  const switching = [];
  for (let i = 0; i < 8; i++) {
    switching.push(await select(i % 2 ? short : longer));
    await wait(280);
  }
  let virtualChecks;
  if (!realMod) {
    const last = 'ENTRY_' + (count - 1);
    await select(last);
    await filter('');
    await run("document.querySelector('.entry-list').scrollTop = 0");
    await until(() => run(`!document.querySelector('[data-entry-id="${last}"]')`));
    await run(`document.querySelector('button[aria-label="Locate Current Dialogue"]').click()`);
    await until(() => run(`document.activeElement.dataset.entryId === '${last}'`));
    const explorer = await run("document.querySelectorAll('.entry-list .entry').length");
    await run("[...document.querySelectorAll('.format-toolbar button')].find(button => button.textContent === 'Reference').click()");
    await until(() => run("Boolean(document.querySelector('.reference-picker[open] .reference-result'))"));
    const picker = await run("document.querySelectorAll('.reference-result').length");
    if (explorer > 60 || picker > 60) throw new Error('The large lists mounted too many rows.');
    virtualChecks = {explorer, picker, located: last};
    if (stress) {
      await until(() => run('document.activeElement.matches(".reference-picker input[type=search]")'));
      for (let index = 0; index < 28; index++) {
        await keyboard('ArrowDown', 'ArrowDown');
        await until(() => run(`document.activeElement.dataset.referenceIndex === '${index}'`));
      }
      assert.ok(await run("document.querySelector('.reference-results').scrollTop > 0"));
    }
    await run(`document.querySelector('button[aria-label="Close picker"]').click()`);
  }
  let stressChecks;
  if (stress) {
    await select('REFERENCE_PROBE');
    const preview = "document.querySelector('.preview canvas').toDataURL()";
    const original = await run(preview);
    await select('ENTRY_0');
    await run(`(() => {const editor = ${view}; editor.dispatch({changes: {from: 0, to: editor.state.doc.length, insert:'Changed nested text.'}});})()`);
    await select('REFERENCE_PROBE');
    assert.notEqual(await run(preview), original, 'dependent preview must redraw after a nested edit');

    const last = 'ENTRY_' + (count - 1);
    await select(last);
    await filter('');
    await run('document.querySelector(".entry-list").scrollTop = 0');
    await until(() => run(`!document.querySelector('[data-entry-id="${last}"]')`));
    await run(`document.querySelector('button[aria-label="Locate Current Dialogue"]').click()`);
    await until(() => run(`document.activeElement.dataset.entryId === '${last}'`));
    await keyboard('Home', 'Home');
    await until(() => run("document.activeElement.dataset.entryId === 'ENTRY_0'"));
    await keyboard('ArrowDown', 'ArrowDown');
    await until(() => run("document.activeElement.dataset.entryId === 'ENTRY_1'"));
    await keyboard('Enter', 'Enter');
    await until(() => run(`document.activeElement.getAttribute('aria-label') === 'Rename dialogue ID'`));
    await field('input[aria-label="Rename dialogue ID"]', 'RENAMED_STRESS');
    await keyboard('Enter', 'Enter');
    await until(() => run("document.activeElement.dataset.entryId === 'RENAMED_STRESS'"));
    await keyboard('End', 'End');
    await until(() => run("document.activeElement.dataset.entryId === 'REFERENCE_MIDDLE'"));

    await call('Input.setInterceptDrags', {enabled: true});
    const start = await run(`(() => {
      const el = document.querySelector('[data-entry-id="REFERENCE_MIDDLE"]');
      const r = el.getBoundingClientRect();
      window.dragFixture = el;
      return {x: r.left + 24, y: r.top + r.height / 2};
    })()`);
    await call('Input.dispatchMouseEvent', {type: 'mousePressed', ...start, button: 'left', clickCount: 1});
    await call('Input.dispatchMouseEvent', {type: 'mouseMoved', ...start, y: start.y - 9, button: 'left', buttons: 1});
    const data = await until(() => dragData);
    await run('document.querySelector(".entry-list").scrollTop = 0');
    await until(() => run("Boolean(document.querySelector('[data-entry-id=ENTRY_0]')) && window.dragFixture.style.position === 'absolute'"));
    assert.equal(await run('window.dragFixture.isConnected'), true, 'native drag source must survive crossing the virtual window');
    const target = await run(`(() => {
      const r = document.querySelector('[data-entry-id="ENTRY_0"]').getBoundingClientRect();
      return {x: r.left + 24, y: r.top + 6};
    })()`);
    for (const type of ['dragEnter', 'dragOver', 'drop']) await call('Input.dispatchDragEvent', {type, ...target, data});
    await call('Input.dispatchMouseEvent', {type: 'mouseReleased', ...target, button: 'left', clickCount: 1});
    await call('Input.setInterceptDrags', {enabled: false});
    await until(() => run("document.querySelector('.entry-list .entry')?.dataset.entryId === 'REFERENCE_MIDDLE'"));
    await run('delete window.dragFixture');

    const save = async () => {
      await run(`document.querySelector('.file-menu > summary').click();
        [...document.querySelectorAll('.file-dropdown button')].find(button => button.textContent.includes('Save All')).click();`);
      await until(() => run("document.querySelector('.statusbar').textContent.includes('No unsaved changes')"));
    };
    const openRecent = async (path, id) => {
      await run(`document.querySelector('.file-menu > summary').click();
        document.querySelector('.recent-projects > summary').click();
        [...document.querySelectorAll('.recent-projects button')].find(button => button.title === ${JSON.stringify(path)}).click();`);
      await until(() => run(`document.querySelector('.preview canvas').dataset.previewEntry === ${JSON.stringify(id)} &&
        document.querySelector('.preview-stage').getAttribute('aria-busy') === 'false'`));
    };
    await save();
    const heap = [];
    for (let cycle = 0; cycle < 6; cycle++) {
      await select('ENTRY_0');
      for (let burst = 0; burst < 4; burst++) {
        await run(`(() => {
          const editor = ${view};
          for (let edit = 0; edit < 40; edit++) {
            const end = editor.state.doc.length;
            editor.dispatch({changes: edit % 2 ? {from: end - 1, to: end} : {from: end, insert: 'x'}});
          }
        })()`);
        await until(() => run("document.querySelector('.preview-stage').getAttribute('aria-busy') === 'false'"));
      }
      await openRecent(alternate, 'ALTERNATE');
      await openRecent(mod, 'REFERENCE_MIDDLE');
      await call('HeapProfiler.collectGarbage');
      heap.push((await call('Runtime.getHeapUsage')).usedSize);
    }
    assert.ok(Math.max(...heap.slice(1)) - heap[1] < 8 * 1024 * 1024, 'retained JS heap grew after repeated project switches');
    stressChecks = {nestedReference: true, offscreenRename: true, offscreenReorder: true, projectSwitches: 12, edits: 960, heap};
  }
  let problemsChecks;
  if (problems === 'scan' && !realMod) {
    await run("[...document.querySelectorAll('.problems-filters button')].find(button => button.textContent === 'Scan again').click()");
    await until(() => run(`(() => {
      const cancel = [...document.querySelectorAll('.problems-filters button')].find(button => button.textContent === 'Cancel scan');
      if (!cancel) return false;
      cancel.click();
      return true;
    })()`));
    await wait(550);
    assert.match(await run("document.querySelector('.problems-note[role=status]').textContent"), /Scan cancelled/);
    problemsChecks = {findings: count * 2, virtualized: true, cancellation: true};
  }
  if (process.env.BENCH_CPU_PROFILE) await writeFile(process.env.BENCH_CPU_PROFILE, JSON.stringify((await call('Profiler.stop')).profile));
  const after = await inspect();
  const heapBeforeCollection = await call('Runtime.getHeapUsage');
  await call('HeapProfiler.collectGarbage');
  const heapAfterCollection = await call('Runtime.getHeapUsage');
  console.log(JSON.stringify({openingMs: +opening.toFixed(1), switchingMs: stats(switching.map(item => item.editorMs)), previewSwitchingMs: stats(switching.map(item => item.previewMs)), startup, stages, effectFrames, virtualChecks, stressChecks, problemsChecks, before, after,
    heapBeforeCollection, heapAfterCollection}, null, 2));
}

try {
  await benchmark();
} finally {
  socket?.close();
  try { await stopProcess(processHandle, closed); }
  finally { await rm(folder, {force: true, recursive: true, maxRetries: 3}); }
}
