import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {builtinThemes} from '../src/theme.ts';
import {setTimeout as wait} from 'node:timers/promises';

import {addFixtureFont, createContent, createMod} from './support/fixtures.mjs';
import {processClosed, stopProcess} from './support/process.mjs';
import {dialogueFile, gameContent, MissingPrerequisite, optionalCheck, readable, realResources, requireDialogueIds} from './support/real-resources.mjs';

const electron = createRequire(import.meta.url)('electron');
const root = await mkdtemp(join(tmpdir(), 'celeste-editor-smoke-'));
const profile = join(root, 'profile');
const mod = join(root, 'Example Mod');
const sourceFile = join(mod, 'Dialog', 'English.txt');
const frenchPath = join(mod, 'Dialog', 'French.txt');
const frenchSource = '# untouched French\r\nFR_ONLY=Autre\r\nMOD_FIRST=Bonjour{trigger 2}\r\n' +
  'RENAME_ME=Avant\r\nRENAME_REF={+RENAME_ME}\r\nPUNCTUATION=Salut，ami！\r\n';
const spanishPath = join(mod, 'Dialog', 'Spanish.txt');
const spanishSource = 'RENAME_ME=Antes\r\nRENAME_REF={+RENAME_ME}\r\n';
const source = '\uFEFF# untouched\r\nMOD_FIRST=[MADELINE left normal]{+SHARED}{n}Tail{.50}{>> 2}swift{>>}{break}Second page{trigger 1}\r\n' +
  'MOD_SECOND=Unrelated {~}dialogue{/~}\nSHARED=Hello there\r\n' +
  'VISUAL_RUNS={big}Alpha bravo charlie{/big} {#red}{>> 2}{*}{!}{~}{big}X{/big}{/~}{/!}{/*}{>>}{#}{n}Next {+SHARED}{.25}' +
  '{break}[MADELINE left normal]Second{n}{~}' + 'long wrapped dialogue '.repeat(7).trimEnd() + '{/~}\r\n' +
  'RENAME_ME=Before\r\n# retain comment {+RENAME_ME}\nRENAME_REF={+ RENAME_ME}\r\n' +
  'VISUAL_BOUNDARY=First card ends here.\n  Second card ends here.\r\n   Third card starts here.\r\n' +
  'PUNCTUATION=Hi，friend！{~}Next{/~}{break}Again？{+SHARED}\r\n' +
  'OTHER_PUNCTUATION=One line.\r\n  Another，line.\r\n';
const retiredTheme = {...builtinThemes[0].theme, name: 'Retired custom theme'};
const retiredAppearance = {selected: 'custom-00000000-0000-0000-0000-000000000001',
  presets: [{id: 'custom-00000000-0000-0000-0000-000000000001', theme: retiredTheme}]};
const portraitFolder = join(mod, 'Graphics', 'Atlases', 'Portraits', 'probe');

let processHandle;
let closed;
let launchError;
let socket;
const uncaught = [];

async function eventually(check, error) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await check();
    if (result) return result;
    await wait(75);
  }
  throw new Error(typeof error === 'function' ? await error() : error);
}

const foreground = process.argv.includes('--foreground');
async function launch(expected = 'MOD_FIRST') {
  let log = '';
  // Keep the render clock running when the test window is occluded by the desktop.
  processHandle = spawn(electron, ['--remote-debugging-port=0', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    '--user-data-dir=' + profile, process.cwd(),
    ...(process.platform === 'darwin' ? ['-ApplePersistenceIgnoreState', 'YES'] : [])],
    {stdio: ['ignore', 'ignore', 'pipe'], env: {...process.env, CELESTE_SMOKE_BACKGROUND: foreground ? '0' : '1'}});
  launchError = undefined;
  processHandle.on('error', error => {launchError = error;});
  closed = processClosed(processHandle);
  processHandle.stderr.setEncoding('utf8').on('data', text => { log += text; });
  const address = await eventually(() => {
    if (launchError) throw launchError;
    if (processHandle.exitCode !== null) throw new Error('Electron exited before DevTools started: ' + log);
    return log.match(/DevTools listening on ws:\/\/([^/]+)\//)?.[1];
  }, () => log);
  const target = await eventually(async () => {
    const list = await fetch('http://' + address + '/json/list').then(response => response.json()).catch(() => []);
    return list.find(item => item.type === 'page' && item.url.endsWith('/index.html'));
  }, () => log);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', reject, {once: true});
  });
  const requests = new Map();
  let dragData;
  let id = 0;
  socket.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Input.dragIntercepted') dragData = message.params.data;
    if (message.method === 'Runtime.exceptionThrown') uncaught.push(message.params.exceptionDetails);
    if (!message.id) return;
    const request = requests.get(message.id);
    requests.delete(message.id);
    if (message.error) request.reject(new Error(request.operation + ': ' + JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of requests.values()) request.reject(new Error('DevTools connection closed. ' + log.slice(-1200)));
    requests.clear();
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    requests.set(++id, {resolve, reject, operation: params.expression ?? method});
    socket.send(JSON.stringify({id, method, params}));
  });
  await call('Runtime.enable');
  if (foreground) await call('Page.bringToFront');
  else await call('Emulation.setFocusEmulationEnabled', {enabled: true});
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const until = expression => eventually(() => evaluate(expression), async () =>
    'Timed out at ' + expression + '\n' + await evaluate('document.body.innerText.slice(0, 2200)') + '\n' + JSON.stringify(uncaught));
  await until(expected ? "document.querySelector('.entry.selected')?.innerText === " + JSON.stringify(expected)
    : "Boolean(document.querySelector('.entry.selected'))");
  if (expected) await until("!document.querySelector('canvas').hidden");
  return {call, evaluate, until, capturedDrag: () => eventually(() => dragData, 'No Chromium drag was intercepted')};
}

async function stop() {
  socket?.close();
  await stopProcess(processHandle, closed);
}

try {
  const content = await createContent(root);
  await Promise.all([mkdir(profile), mkdir(join(mod, 'Dialog'), {recursive: true}), mkdir(portraitFolder, {recursive: true})]);
  await Promise.all([
    writeFile(join(profile, 'editor-preferences.json'), JSON.stringify({recent: [{content: resolve(content), mod}], context: {}, appearance: retiredAppearance})),
    writeFile(sourceFile, source),
    writeFile(join(mod, 'everest.yaml'), '- Name: SmokeMod\n  Dependencies: [{Name: MissingSmokeGameplayHelper, Version: 1.0}, {Name: FixtureDependency, Version: 1.0}]'),
    writeFile(frenchPath, frenchSource),
    writeFile(spanishPath, spanishSource),
    writeFile(join(mod, 'Graphics', 'Portraits.xml'),
      '<Sprites><portrait_probe path="probe/"><Center/><Loop id="idle_normal" path="normal" delay="0.1" frames="0"/></portrait_probe></Sprites>'),
    writeFile(join(portraitFolder, 'normal00.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAKAAAACgCAYAAACLz2ctAAABsUlEQVR4nO3SIQEAIBDAwE9BKvr3IAHEmODE+YnNWftCZeoA/mZAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYkZUBSBiRlQFIGJGVAUgYk9QBMmxWZ79VoOAAAAABJRU5ErkJggg==', 'base64')),
  ]);
  const {call, evaluate, until} = await launch();
  assert.deepEqual(JSON.parse(await readFile(join(profile, 'retired-appearance.json'), 'utf8')), retiredAppearance);
  assert.equal(await evaluate("document.querySelector('.preview').textContent.includes('MissingSmokeGameplayHelper')"), false);
  await evaluate("document.querySelector('.file-menu summary').click()");
  await evaluate("Array.from(document.querySelectorAll('.file-dropdown button')).find(b=>b.firstElementChild.textContent === 'Settings').click()");
  await until("Boolean(document.querySelector('.settings[open]'))");
  await evaluate("Array.from(document.querySelectorAll('.settings summary')).find(item=>item.textContent.includes('Project dependency warnings')).click()");
  await until("document.querySelector('.settings[open]').innerText.includes('Missing dependency MissingSmokeGameplayHelper')");
  await evaluate(`document.querySelector('button[aria-label="Close settings"]').click()`);
  await evaluate("document.querySelector('button[title=Next]').click()");
  await until("document.querySelector('.panel-meta').innerText.includes('2 / 2') && Boolean(document.querySelector('button[title=Pause]'))");
  await until("Boolean(document.querySelector('button[title=Play]'))");
  await evaluate("document.querySelector('button[title=Previous]').click()");
  await until("document.querySelector('.panel-meta').innerText.includes('1 / 2') && Boolean(document.querySelector('button[title=Pause]'))");
  await evaluate("document.querySelector('.static-control input').click()");
  await until("document.querySelector('.static-control input').checked && Boolean(document.querySelector('button[title=Play]'))");
  await evaluate("document.querySelector('button[title=Next]').click()");
  await until("document.querySelector('.panel-meta').innerText.includes('2 / 2')");
  assert.ok(await evaluate("Boolean(document.querySelector('button[title=Play]'))"));
  await evaluate("document.querySelector('button[title=Previous]').click()");
  await evaluate("document.querySelector('.static-control input').click()");
  await until("document.querySelector('.panel-meta').innerText.includes('1 / 2') && Boolean(document.querySelector('button[title=Play]'))");
  const counts = await evaluate(`(() => {
    const canvas = document.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    const pixels = ctx.getImageData(442, 115, 1000, 155);
    const face = ctx.getImageData(95, 100, 210, 204).data;
    let ink = 0, red = 0, firstX = 1000, firstY = 155;
    for (let i = 0; i < pixels.data.length; i += 4) {
      const p = pixels.data;
      if (p[i] > 190 && Math.abs(p[i] - p[i+1]) <= 2 && Math.abs(p[i] - p[i+2]) <= 2) {
        ink++;
        firstX = Math.min(firstX, (i / 4) % pixels.width);
        firstY = Math.min(firstY, Math.floor(i / 4 / pixels.width));
      }
    }
    for (let i = 0; i < face.length; i += 4) {
      if (face[i] > 120 && face[i] > face[i+1] * 1.5 && face[i] > face[i+2] * 1.3) red++;
    }
    const r = canvas.getBoundingClientRect();
    // Aim inside the first generated glyph's hit box, away from its thin painted outline.
    return {ink, red, point: [r.left + (442 + firstX + 6)*r.width/canvas.width,
      r.top + (115 + firstY + 12)*r.height/canvas.height]};
  })()`);
  assert.ok(counts.ink > 100 && counts.red > 500, JSON.stringify(counts));
  assert.ok(counts.point, JSON.stringify(counts));
  if (process.env.CELESTE_EDITOR_SCREENSHOT) {
    const screenshot = await call('Page.captureScreenshot', {format: 'png'});
    await writeFile(process.env.CELESTE_EDITOR_SCREENSHOT, Buffer.from(screenshot.data, 'base64'));
  }
  const [x, y] = counts.point;
  assert.equal(await evaluate(`document.elementFromPoint(${x},${y})?.tagName`), 'CANVAS');
  await call('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1});
  await call('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1});
  await until("getSelection().toString() === '{+SHARED}'");
  await call('Input.insertText', {text: 'Updated'});
  await until("document.querySelector('.cm-content').innerText.includes('Updated')");
  await until("!document.querySelector('canvas').hidden");
  await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.includes('From cursor')).click()");
  await until("!document.querySelector('.static-control input').checked");
  await evaluate("document.querySelector('.entry:nth-child(2)').click()");
  await until("document.querySelector('.cm-content').innerText.includes('Unrelated')");
  await evaluate("document.querySelector('.entry:nth-child(1)').click()");
  await until("document.querySelector('.cm-content').innerText.includes('Updated')");
  await until("document.querySelector('.statusbar').textContent.includes('1 unsaved file')");
  await until("!document.querySelector('canvas').hidden");
  async function choose(name, value) {
    await evaluate(`(() => {const input = document.querySelector('[aria-label="${name}"]');
      input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  }
  const button = name => evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.getAttribute('aria-label') === ${JSON.stringify(name)} || b.innerText.trim() === ${JSON.stringify(name)})?.click()`);
  async function selectText(pane, word) {
    await evaluate(`(() => {
      const editor = document.querySelectorAll('.source-pane')[${pane}].querySelector('.cm-content');
      editor.focus();
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const at = node.textContent.indexOf(${JSON.stringify(word)});
        if (at !== -1) {
          getSelection().setBaseAndExtent(node, at, node, at + ${word.length});
          return true;
        }
      }
      throw new Error('Selection text unavailable: ' + editor.innerText);
    })()`);
    await wait(100);
  }
  await selectText(0, 'Updated');
  await button('Wave');
  await until("document.querySelector('.cm-content').innerText.includes('{~}Updated{/~}')");
  const modKey = process.platform === 'darwin' ? 4 : 2;
  await call('Input.dispatchKeyEvent', {type:'keyDown',key:'z',code:'KeyZ',modifiers:modKey,windowsVirtualKeyCode:90});
  await call('Input.dispatchKeyEvent', {type:'keyUp',key:'z',code:'KeyZ',modifiers:modKey,windowsVirtualKeyCode:90});
  await until("!document.querySelector('.cm-content').innerText.includes('{~}')");
  await selectText(0, 'Updated');
  await button('Wave');
  await button('Visual');
  await until("document.querySelector('.visual-wave')?.innerText === 'Updated'");
  await until("document.querySelector('.command-widget')?.innerText.includes('MADELINE')");
  await selectText(0, 'Updated');
  await button('Wave');
  await until("!document.querySelector('.visual-wave')");
  await button('Source');
  await until("document.querySelector('.cm-content').innerText.includes('Updated') && !document.querySelector('.cm-content').innerText.includes('{~}')");


  async function at(selector) {
    return evaluate(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  }
  async function pointer(selector, count = 1) {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    const point = await at(selector);
    await call('Input.dispatchMouseEvent', {type:'mousePressed',...point,button:'left',clickCount:count});
    await call('Input.dispatchMouseEvent', {type:'mouseReleased',...point,button:'left',clickCount:count});
  }
  async function key(key, code, modifiers = 0, windowsVirtualKeyCode) {
    await call('Input.dispatchKeyEvent', {type:'keyDown',key,code,modifiers,windowsVirtualKeyCode});
    await call('Input.dispatchKeyEvent', {type:'keyUp',key,code,modifiers,windowsVirtualKeyCode});
  }
  const toolbarGeometry = () => evaluate(`(() => {
    const rows = [...document.querySelectorAll('.format-toolbar .toolbar-row')];
    const toolbar = document.querySelector('.format-toolbar').getBoundingClientRect();
    return {height: toolbar.height, rows: rows.map(row => row.getBoundingClientRect().height),
      speedWidth: document.querySelector('.text-speed-tool').getBoundingClientRect().width};
  })()`);
  async function textPoint(word, offset, pane = 0) {
    return evaluate(`(() => {
      const content = document.querySelectorAll('.cm-content')[${pane}];
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.parentElement.closest('[contenteditable=false]')) continue;
        const at = node.textContent.indexOf(${JSON.stringify(word)});
        if (at < 0) continue;
        const range = document.createRange();
        const index = at + ${offset};
        range.setStart(node, index);
        range.setEnd(node, index);
        const rect = range.getBoundingClientRect();
        return {x: rect.left, y: rect.top + rect.height / 2};
      }
      throw new Error('Text position unavailable: ' + content.innerText);
    })()`);
  }
  async function clickPoint(point, clickCount = 1, modifiers = 0) {
    await call('Input.dispatchMouseEvent', {type:'mousePressed', ...point, button:'left', clickCount, modifiers});
    await call('Input.dispatchMouseEvent', {type:'mouseReleased', ...point, button:'left', clickCount, modifiers});
  }
  async function dragText(from, to) {
    await call('Input.dispatchMouseEvent', {type:'mousePressed', ...from, button:'left', clickCount:1});
    await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...to, button:'left', buttons:1});
    await call('Input.dispatchMouseEvent', {type:'mouseReleased', ...to, button:'left', clickCount:1});
  }
  async function editorState(pane = 0) {
    // Read the editor state in the renderer to assert raw offsets across hidden syntax.
    return evaluate(`(() => {
      const state = document.querySelectorAll('.cm-content')[${pane}].cmTile.root.view.state;
      const {anchor, head, from, to} = state.selection.main;
      return {anchor, head, selected: state.sliceDoc(from, to), source: state.doc.toString()};
    })()`);
  }
  async function clickFirstCardFooter() {
    await evaluate("document.querySelector('.visual-page-block:not(.first)').scrollIntoView({block:'nearest'})");
    const point = await evaluate(`(() => {
      const card = document.querySelector('.visual-page-card').getBoundingClientRect();
      const block = document.querySelector('.visual-page-block:not(.first)').getBoundingClientRect();
      const x = (card.left + card.right) / 2, y = (card.bottom + block.top) / 2;
      if (y <= block.top || y >= card.bottom) throw new Error('Card footer has no visible height');
      return {x, y};
    })()`);
    await clickPoint(point);
    await until("document.querySelector('.visual-page-header[data-page=\"1\"]')?.getAttribute('aria-current') === 'true' && / · 1 \\/ /.test(document.querySelector('.panel-meta').textContent)");
  }
  async function hoverWarning(selector, expected) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await call('Input.dispatchMouseEvent', {type: 'mouseMoved', ...await at('.source-pane .panel-heading')});
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      const point = await at(selector);
      if (!await evaluate(`Boolean(document.elementFromPoint(${point.x}, ${point.y})?.closest(${JSON.stringify(selector)}))`)) continue;
      await call('Input.dispatchMouseEvent', {type: 'mouseMoved', ...point});
      await wait(450);
      if (await evaluate(expected)) return;
    }
    await until(expected);
  }
  await evaluate("document.querySelector('[data-entry-id=PUNCTUATION]').click()");
  const originalPunctuation = 'Hi，friend！{~}Next{/~}{break}Again？{+SHARED}';
  const warnings = n => until(`document.querySelectorAll('.punctuation-warning').length === ${n}`);
  await warnings(3);
  await selectText(0, 'friend');
  const prior = await editorState();
  await hoverWarning('.punctuation-warning',
    "document.querySelector('.punctuation-tooltip')?.textContent.includes('Suggested replacement: ,') && document.querySelector('.punctuation-tooltip small')?.textContent === 'Insert one space after the punctuation.'");
  await pointer('.punctuation-tooltip button');
  await warnings(2);
  const afterOne = {...prior, anchor: prior.anchor + 1, head: prior.head + 1, source: originalPunctuation.replace('，', ', ')};
  assert.deepEqual(await editorState(), afterOne);
  await button('Visual');
  await until("Boolean(document.querySelector('.visual-pane .punctuation-warning'))");
  await hoverWarning('.visual-pane .punctuation-warning',
    "document.querySelector('.punctuation-tooltip')?.textContent.includes('Suggested replacement: !')");
  await key(',', 'Comma', modKey, 188);
  await until("Boolean(document.querySelector('.settings[open]'))");
  await choose('App language', 'zh-CN');
  await until("document.documentElement.lang === 'zh-CN'");
  await button('关闭设置');
  await hoverWarning('.visual-pane .punctuation-warning',
    "document.querySelector('.punctuation-tooltip')?.textContent.includes('建议替换为 !') && document.querySelector('.punctuation-tooltip small')?.textContent === '在标点后插入一个空格。'");
  await evaluate("document.querySelector('.problems-toggle').click()");
  await until("document.querySelector('.problems-heading h2')?.textContent === '问题' && document.querySelector('.problem-message')?.textContent.includes('建议替换为')");
  await evaluate("document.querySelector('.problems-toggle').click()");
  await key(',', 'Comma', modKey, 188);
  await until("Boolean(document.querySelector('.settings[open]'))");
  await choose('软件语言', 'en');
  await until("document.documentElement.lang === 'en'");
  await button('Close settings');
  await button('Fix All');
  await warnings(0);
  const afterAll = {...afterOne, source: 'Hi, friend! {~}Next{/~}{break}Again?{+SHARED}'};
  assert.deepEqual(await editorState(), afterAll);
  await key('z', 'KeyZ', modKey, 90);
  await warnings(2);
  assert.deepEqual(await editorState(), afterOne);
  if (process.platform === 'win32') await key('y', 'KeyY', modKey, 89);
  else await key('Z', 'KeyZ', modKey | 8, 90);
  await warnings(0);
  assert.deepEqual(await editorState(), afterAll);
  await key('z', 'KeyZ', modKey, 90);
  await key('z', 'KeyZ', modKey, 90);
  await warnings(3);
  assert.equal((await editorState()).source, originalPunctuation);
  await key(',', 'Comma', modKey, 188);
  await until("Boolean(document.querySelector('.settings[open]'))");
  const togglePunctuation = () => evaluate(`[...document.querySelectorAll('.settings label')].find(label =>
    label.textContent.includes('Warn about full-width punctuation')).querySelector('input').click()`);
  await togglePunctuation();
  await warnings(0);
  await togglePunctuation();
  await button('Close settings');
  await warnings(3);
  await choose('Dialogue language', 'French.txt');
  await until("document.querySelector('.source-pane h2').textContent === 'French'");
  await warnings(0);
  await choose('Second language', 'English.txt');
  await warnings(3);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.source-pane')].map(pane => pane.querySelectorAll('.punctuation-warning').length)"), [0, 3]);
  assert.equal((await editorState(0)).source, 'Salut，ami！');
  const toggleProblems = () => evaluate("document.querySelector('.problems-toggle').click()");
  const problemRows = n => until(`document.querySelectorAll('.problem-row').length === ${n}`);
  assert.equal(await evaluate("document.querySelector('.problems-toggle').getAttribute('aria-expanded')"), 'false');
  await toggleProblems();
  await problemRows(3);
  await evaluate("document.querySelector('.problems-resize').focus()");
  await key('ArrowUp', 'ArrowUp', 0, 38);
  await until("document.querySelector('.problems-resize').getAttribute('aria-valuenow') === '30'");
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  const handle = await at('.problems-resize');
  assert.equal(await evaluate(`Boolean(document.elementFromPoint(${handle.x}, ${handle.y})?.closest('.problems-resize'))`), true);
  await call('Input.dispatchMouseEvent', {type: 'mouseMoved', ...handle});
  await call('Input.dispatchMouseEvent', {type: 'mousePressed', ...handle, button: 'left', buttons: 1, clickCount: 1});
  await call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: handle.x, y: handle.y - 12, buttons: 1});
  await call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: handle.x, y: handle.y - 24, buttons: 1});
  await call('Input.dispatchMouseEvent', {type: 'mouseReleased', x: handle.x, y: handle.y - 24, button: 'left', clickCount: 1});
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  const panelHeight = await evaluate("document.querySelector('.problems-resize').getAttribute('aria-valuenow')");
  assert.ok(Number(panelHeight) > 30, 'Dragging the Problems divider increases the panel height');
  await choose('Filter by severity', 'error');
  await problemRows(0);
  await choose('Filter by severity', '');
  await choose('Filter by problem language', 'French.txt');
  await problemRows(0);
  await choose('Filter by problem language', '');
  await choose('Filter by diagnostic rule', 'full-width-punctuation');
  await problemRows(3);
  await evaluate("document.querySelector('.problem-location').click()");
  await until("document.querySelectorAll('.visual-pane').length === 2 && document.querySelectorAll('.source-pane')[1].classList.contains('active-pane')");
  assert.equal((await editorState(1)).selected, '，');
  await evaluate("document.querySelector('.problem-row .button').click()");
  await problemRows(2);
  assert.equal((await editorState(1)).source, originalPunctuation.replace('，', ', '));
  await key('z', 'KeyZ', modKey, 90);
  await problemRows(3);
  await choose('Scan scope', 'language');
  await problemRows(4);
  await choose('Scan scope', 'mod');
  await problemRows(4);
  await toggleProblems();
  await until("!document.querySelector('#problems-panel')");
  await toggleProblems();
  await problemRows(4);
  assert.equal(await evaluate("document.querySelector('.problems-filters select').value"), 'mod');
  assert.equal(await evaluate("document.querySelector('.problems-resize').getAttribute('aria-valuenow')"), panelHeight);
  if (process.env.CELESTE_PROBLEMS_SCREENSHOT) {
    const screenshot = await call('Page.captureScreenshot', {format: 'png'});
    await writeFile(process.env.CELESTE_PROBLEMS_SCREENSHOT, Buffer.from(screenshot.data, 'base64'));
  }
  await evaluate(`[...document.querySelectorAll('.problem-location')].find(row =>
    row.textContent.includes('OTHER_PUNCTUATION')).click()`);
  await until("document.querySelectorAll('.visual-pane').length === 2 && document.querySelector('.entry.selected').textContent.startsWith('OTHER_PUNCTUATION')");
  assert.equal((await editorState()).selected, '，');
  await evaluate(`(() => {
    const row = [...document.querySelectorAll('.problem-row')].find(row => row.textContent.includes('OTHER_PUNCTUATION'));
    const view = document.querySelector('.source-pane.active-pane .cm-content').cmTile.root.view;
    const from = view.state.doc.toString().indexOf('，');
    view.focus();
    view.dispatch({changes: {from, to: from + 1, insert: ';'}});
    row.querySelector('.button').click();
  })()`);
  await problemRows(3);
  assert.match((await editorState()).source, /Another;line/);
  await key('z', 'KeyZ', modKey, 90);
  await problemRows(4);
  await evaluate(`Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
    writeText: text => {window.__problemsReport = text; return Promise.reject(new Error('test clipboard fallback'));}
  }})`);
  await button('Copy Problems report');
  await until("document.querySelector('.problems-note textarea') === document.activeElement");
  assert.match(await evaluate('window.__problemsReport'), /OTHER_PUNCTUATION · Entry line 2/);
  await evaluate("delete navigator.clipboard");
  await choose('Scan scope', 'entry');
  await toggleProblems();
  await choose('Second language', '');
  await choose('Dialogue language', 'English.txt');
  await until("document.querySelector('.source-pane h2').textContent === 'English' && document.querySelectorAll('.source-pane').length === 1");
  await button('Source');
  await evaluate("document.querySelector('[data-entry-id=MOD_FIRST]').click()");
  await until("document.querySelector('.cm-content').innerText.includes('Updated')");
  await selectText(0, 'Updated');
  await key('b','KeyB',modKey,66);
  await until("document.querySelector('.cm-content').innerText.includes('{!}Updated{/!}')");
  await key('z','KeyZ',modKey,90);
  await until("!document.querySelector('.cm-content').innerText.includes('{!}')");
  await selectText(0, 'Updated');
  await key('i','KeyI',modKey,73);
  await until("document.querySelector('.cm-content').innerText.includes('{~}Updated{/~}')");
  await key('z','KeyZ',modKey,90);
  await button('Visual');
  await until("document.querySelectorAll('.visual-page-header').length === 2");
  assert.equal(await evaluate("document.querySelectorAll('.cm-lineNumbers').length"), 0);
  await pointer('.visual-page-header[data-page="2"]');
  await until(`document.querySelector('.visual-page-header[data-page="2"]')?.getAttribute('aria-current') === 'true'`);
  await clickFirstCardFooter();
  assert.equal((await editorState()).head, (await editorState()).source.indexOf('Second page'));
  const footer = await editorState();
  await pointer('.cursor-button');
  await until("Boolean(document.querySelector('button[title=Play]'))");
  assert.match(await evaluate("document.querySelector('.panel-meta').textContent"), /1 \/ 2$/);
  assert.deepEqual(await editorState(), footer);

  // Queue both intents before the edited layout can arrive.
  for (const [headerPage, caretPage, headerLast] of [[1, 2, false], [2, 1, false], [2, 1, true]]) {
    await evaluate(`(() => {
      const view = document.querySelector('.cm-content').cmTile.root.view;
      view.dispatch({changes: {from: view.state.doc.length, insert: '!'}});
      const header = () => document.querySelectorAll('.visual-page-header')[${headerPage - 1}].click();
      const caret = () => {
        view.focus();
        view.dispatch({selection: {anchor: ${caretPage} === 2 ? view.state.doc.length : view.state.doc.toString().indexOf('Updated')}});
      };
      if (${headerLast}) {caret(); header();} else {header(); caret();}
    })()`);
    const expected = headerLast ? headerPage : caretPage;
    await until(`document.querySelector('.preview-stage').getAttribute('aria-busy') === 'false' &&
      document.querySelector('.panel-meta').textContent.endsWith(' · ${expected} / 2')`);
    await key('z','KeyZ',modKey,90);
    assert.equal((await editorState()).source, footer.source);
    await until("Boolean(document.querySelector('.cursor-button:enabled'))");
  }
  // Leaving during a pending page request must retire that request.
  await evaluate(`(() => {
    const view = document.querySelector('.cm-content').cmTile.root.view;
    view.dispatch({changes: {from: view.state.doc.length, insert: '!'}});
    document.querySelectorAll('.visual-page-header')[1].click();
    document.querySelector('[data-entry-id=MOD_SECOND]').click();
  })()`);
  await until("document.querySelector('.preview canvas').dataset.previewEntry === 'MOD_SECOND'");
  await evaluate("document.querySelector('[data-entry-id=MOD_FIRST]').click()");
  await until("document.querySelector('.preview canvas').dataset.previewEntry === 'MOD_FIRST'");
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  assert.match(await evaluate("document.querySelector('.panel-meta').textContent"), /1 \/ 2$/);
  await evaluate("document.querySelector('.cm-content').cmTile.root.view.focus()");
  await key('z','KeyZ',modKey,90);
  assert.equal((await editorState()).source, footer.source);
  await until("Boolean(document.querySelector('.cursor-button:enabled'))");
  await clickFirstCardFooter();
  const diagnosticPanel = () => evaluate(`(() => {
    const details = [...document.querySelectorAll('.settings details')]
      .find(element => element.querySelector('summary')?.textContent === 'Visual click diagnostics');
    details.open = true;
    const toggle = details.querySelector('input[type="checkbox"]');
    return {enabled: toggle.checked, hasReport: !!details.querySelector('textarea')};
  })()`);
  await key(',', 'Comma', modKey, 188);
  await until("Boolean(document.querySelector('.settings[open]'))");
  assert.deepEqual(await diagnosticPanel(), {enabled: false, hasReport: false});
  await evaluate("document.querySelector('.settings details[open] input[type=checkbox]').click()");
  await button('Close settings');
  await clickPoint(await textPoint('Second page', 3));
  await wait(300);
  await clickFirstCardFooter();
  await wait(300);
  await key(',', 'Comma', modKey, 188);
  await until("Boolean(document.querySelector('.settings[open]'))");
  assert.deepEqual(await diagnosticPanel(), {enabled: true, hasReport: true});
  const reportText = await evaluate('document.querySelector(\'[aria-label="Visual click report"]\').value');
  const report = JSON.parse(reportText);
  assert.equal(report.clicks.length, 2);
  assert.ok(report.clicks.every(click => click.before.uiScale === 100 && click.resolvedAfter.codeMirror));
  assert.equal(report.clicks[0].after.previewPage, 2);
  assert.equal(report.clicks[1].after.previewPage, 1);
  assert.ok(report.clicks[0].stages.some(stage => stage.kind === 'sourceMapping'));
  assert.doesNotMatch(reportText, /Second page|MOD_FIRST|English\.txt|file:\/\//);
  assert.ok(!reportText.includes(root) && !reportText.includes(content));
  await evaluate("document.querySelector('.settings details[open] input[type=checkbox]').click()");
  await button('Close settings');
  await evaluate("document.querySelector('[data-entry-id=VISUAL_BOUNDARY]').click()");
  await until("document.querySelector('.preview canvas').dataset.previewEntry === 'VISUAL_BOUNDARY' && !!document.querySelector('.visual-page-header[data-page=\"3\"]')");
  for (const [line, page] of [['First card ends here.', 1], ['Second card ends here.', 2]]) {
    await pointer(`.visual-page-header[data-page="${page + 1}"]`);
    await until(`document.querySelector('.visual-page-header[data-page="${page + 1}"]').hasAttribute('aria-current')`);
    const end = await textPoint(line, line.length);
    await clickPoint({x: end.x + 12, y: end.y});
    await until(`document.querySelector('.visual-page-header[data-page="${page}"]').hasAttribute('aria-current') &&
      document.querySelector('.panel-meta').textContent.includes(' · ${page} / 3')`);
    const state = await editorState();
    assert.equal(state.head, state.source.indexOf(line) + line.length);
    assert.equal(state.head, state.anchor);
  }
  await clickPoint(await textPoint('Third card starts here.', 2));
  await until("document.querySelector('.visual-page-header[data-page=\"3\"]').hasAttribute('aria-current')");
  await evaluate("document.querySelector('[data-entry-id=MOD_FIRST]').click()");
  await until("document.querySelector('.preview canvas').dataset.previewEntry === 'MOD_FIRST' && document.querySelectorAll('.visual-page-header').length === 2");
  const defaultWidth = await evaluate('innerWidth');
  for (const [shortcut, width] of [['-', defaultWidth / .9], ['+', defaultWidth], ['+', defaultWidth / 1.1]]) {
    await key(shortcut, shortcut === '-' ? 'Minus' : 'Equal', modKey, shortcut === '-' ? 189 : 187);
    await until(`Math.abs(innerWidth - ${width}) < 3`);
    await clickPoint(await textPoint('Second page', 3));
    assert.equal((await editorState()).head, (await editorState()).source.indexOf('Second page') + 3);
    await dragText(await textPoint('Second page', 2), await textPoint('Second page', 6));
    assert.equal((await editorState()).selected, 'cond');
    await until("document.querySelector('.visual-page-header[data-page=\"2\"]').hasAttribute('aria-current')");
    await clickFirstCardFooter();
    assert.equal((await editorState()).head, (await editorState()).source.indexOf('Second page'));
  }
  await key('0', 'Digit0', modKey, 48);
  await until(`innerWidth === ${defaultWidth}`);
  for (const dpr of [1, 1.25, 2]) {
    await call('Emulation.setDeviceMetricsOverride', {width:1000, height:810, deviceScaleFactor:dpr, mobile:false});
    await until(`devicePixelRatio === ${dpr}`);
    await pointer('.visual-page-header[data-page="2"]');
    await until("document.querySelector('.visual-page-header[data-page=\"2\"]').hasAttribute('aria-current')");
    await clickFirstCardFooter();
  }
  await call('Emulation.clearDeviceMetricsOverride');
  await until(`innerWidth === ${defaultWidth}`);
  await pointer('.visual-page-header[data-page="1"]');
  await until(`document.querySelector('.visual-page-header[data-page="1"]')?.getAttribute('aria-current') === 'true'`);
  await selectText(0, 'Second page');
  await until(`document.querySelector('.visual-page-header[data-page="2"]')?.getAttribute('aria-current') === 'true'`);
  const secondPage = await textPoint('Second page', 3);
  await clickPoint(secondPage);
  assert.equal((await editorState()).head, (await editorState()).source.indexOf('Second page') + 3);
  await clickPoint(secondPage, 2);
  assert.equal((await editorState()).selected, 'Second');
  await clickPoint(await textPoint('Second page', 2));
  await clickPoint(await textPoint('Second page', 6), 1, 8);
  assert.equal((await editorState()).selected, 'cond');
  await call('Input.insertText', {text:'–'});
  assert.match((await editorState()).source, /Se– page/);
  await key('z','KeyZ',modKey,90);
  await until("document.querySelector('.cm-content').innerText.includes('Second page')");

  await until("document.querySelector('.visual-page-header[data-page=\"2\"]')?.getAttribute('aria-current') === 'true'");
  const beforeHover = await editorState();
  const swiftPoint = await textPoint('swift', 2);
  const geometry = await toolbarGeometry();
  assert.equal(geometry.rows.length, 2);
  await until(`document.querySelector(".speed-multiplier")?.textContent === '1×'`);
  assert.equal(await evaluate("document.querySelectorAll('.attribute-bar:not(.active)').length"), 0);
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...swiftPoint, button:'none'});
  await until("document.querySelector('.attribute-hover')?.textContent === 'Text speed'");
  assert.equal(await evaluate("document.querySelector('.visual-run-hover')?.textContent"), 'swift');
  assert.deepEqual(await editorState(), beforeHover);
  assert.deepEqual(await textPoint('swift', 2), swiftPoint);
  assert.equal(await evaluate("document.querySelector('.visual-page-header[aria-current]')?.dataset.page"), '2');
  const waitPoint = await at('button[aria-label="Select or move .50 s"]');
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...waitPoint, button:'none'});
  await until("!document.querySelector('.attribute-hover') && !document.querySelector('.visual-run-hover')");
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...swiftPoint, button:'none'});
  await until("Boolean(document.querySelector('.attribute-hover'))");
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...await at('.panel-heading'), button:'none'});
  await until("!document.querySelector('.attribute-hover') && !document.querySelector('.visual-run-hover')");
  assert.deepEqual(await editorState(), beforeHover);
  await dragText(await textPoint('swift', 1), await textPoint('Second page', 3));
  assert.equal((await editorState()).selected, 'wift{>>}{break}Sec');
  await dragText(await textPoint('swift', 4), await textPoint('swift', 1));
  const backwards = await editorState();
  assert.equal(backwards.selected, 'wif');
  await pointer('button[aria-label="Remove Text speed"]');
  const partial = await editorState();
  assert.equal(partial.source, backwards.source.replace('swift', 's{>>}wif{>> 2}t'));
  assert.equal(partial.selected, 'wif');
  assert.ok(partial.anchor > partial.head);
  await key('z','KeyZ',modKey,90);
  assert.deepEqual(await editorState(), backwards);
  await clickPoint(await textPoint('swift', 2));
  const beforeComposition = await editorState();
  await call('Input.imeSetComposition', {text:'zhong', selectionStart:5, selectionEnd:5});
  await pointer('button[aria-label="Edit .50 s"]');
  assert.ok(await evaluate("document.querySelector('.cm-content').cmTile.root.view.composing && !document.querySelector('.widget-popover')"));
  await call('Input.insertText', {text:'中'});
  assert.equal((await editorState()).source, beforeComposition.source.replace('swift', 'sw中ift'));
  await key('z','KeyZ',modKey,90);
  assert.equal((await editorState()).source, beforeComposition.source);
  await clickPoint(await textPoint('swift', 2));
  await until("document.querySelector('.attribute-speed input')?.defaultValue === '2'");
  await until(`document.querySelector(".speed-multiplier")?.textContent === '2×'`);
  assert.deepEqual(await toolbarGeometry(), geometry);
  assert.equal(await evaluate("document.querySelector('.attribute-speed svg path').getAttribute('d')"),
    await evaluate("document.querySelector('.text-speed-tool svg path').getAttribute('d')"));
  await pointer('.attribute-speed input');
  await call('Input.dispatchKeyEvent', {type:'keyDown',key:'a',code:'KeyA',modifiers:modKey,commands:['selectAll']});
  await call('Input.dispatchKeyEvent', {type:'keyUp',key:'a',code:'KeyA',modifiers:modKey});
  await call('Input.insertText', {text:'1.5'});
  await key('Enter','Enter',0,13);
  await until("document.querySelector('.attribute-speed input')?.defaultValue === '1.5'");
  await until(`document.querySelector(".speed-multiplier")?.textContent === '1.5×'`);
  assert.deepEqual(await toolbarGeometry(), geometry);
  await pointer('button[aria-label="Remove Text speed"]');
  await until("!document.querySelector('.visual-speed')");
  await until(`document.querySelector(".speed-multiplier")?.textContent === '1×'`);
  assert.deepEqual(await toolbarGeometry(), geometry);
  await key('z','KeyZ',modKey,90);
  await until("document.querySelector('.attribute-speed input')?.defaultValue === '1.5'");
  await key('z','KeyZ',modKey,90);
  await until("document.querySelector('.attribute-speed input')?.defaultValue === '2'");

  const commandIcons = await evaluate(`[...document.querySelectorAll('[aria-label="Dialogue commands"] button')].map(button => {
    const icon = button.querySelector('svg');
    const box = icon.getBoundingClientRect();
    return {label:button.textContent.trim(), size:[box.width,box.height], stroke:icon.getAttribute('stroke'),
      strokeWidth:icon.getAttribute('stroke-width'), path:icon.querySelector('path').getAttribute('d')};
  })`);
  assert.deepEqual(commandIcons.map(icon => icon.label), ['Portrait', 'Wait', 'Reference', 'Line break', 'Page break', 'Space', 'Anchor']);
  assert.equal(new Set(commandIcons.map(icon => icon.path)).size, 7);
  for (const icon of commandIcons) {
    assert.deepEqual(icon.size, [16, 16]);
    assert.equal(icon.stroke, 'currentColor');
    assert.equal(icon.strokeWidth, '1.75');
  }
  const commandIconPath = selector => evaluate(`document.querySelector(${JSON.stringify(selector + ' .command-icon path')})?.getAttribute('d')`);
  async function assertChipGeometry() {
    const boxes = await evaluate(`(() => {
      const content = document.querySelector('.visual-pane .cm-content');
      const style = getComputedStyle(content);
      return [...content.querySelectorAll('.command-widget')].map(chip => ({
        fontSize: parseFloat(getComputedStyle(chip).fontSize),
        expectedSize: Math.min(.86 * parseFloat(style.fontSize), .77 * parseFloat(getComputedStyle(document.documentElement).fontSize)),
        lift: parseFloat(getComputedStyle(chip).verticalAlign),
        lineStart: chip.classList.contains('command-line-start'),
        leadingMargin: parseFloat(getComputedStyle(chip).marginInlineStart),
        lineHeight: parseFloat(style.lineHeight),
        chipHeight: chip.getBoundingClientRect().height,
        gripHeight: chip.querySelector('.command-grip').getBoundingClientRect().height,
        menuWidth: chip.querySelector('.command-menu').getBoundingClientRect().width,
      }));
    })()`);
    assert.ok(boxes.length >= 4);
    assert.ok(boxes.some(box => box.lineStart) && boxes.some(box => !box.lineStart));
    for (const box of boxes) {
      assert.ok(Math.abs(box.lift - .08 * box.fontSize) < .02, JSON.stringify(box));
      assert.equal(box.leadingMargin === 0, box.lineStart);
      assert.ok(Math.abs(box.fontSize - box.expectedSize) < .02, JSON.stringify(box));
      assert.ok(box.chipHeight <= box.lineHeight && box.gripHeight >= 10 && box.menuWidth >= 10, JSON.stringify(box));
    }
  }
  await assertChipGeometry();
  const lineGrip = 'button[aria-label="Select or move Line break"]';
  assert.equal(await commandIconPath(lineGrip), commandIcons[3].path);
  assert.equal(await commandIconPath('button[aria-label="Select or move Page break"]'), commandIcons[4].path);
  assert.ok((await textPoint('Tail', 1)).y > (await textPoint('Updated', 1)).y);
  await pointer(lineGrip);
  assert.equal((await editorState()).selected, '{n}');
  await key('Backspace','Backspace',0,8);
  await until("!document.querySelector('.visual-line-split')");
  await key('z','KeyZ',modKey,90);
  await until("Boolean(document.querySelector('.visual-line-split'))");

  await until(`(() => {
    const cards = [...document.querySelectorAll('.visual-page-card')].map(card => card.getBoundingClientRect());
    const insert = document.querySelector('.visual-page-insert')?.getBoundingClientRect();
    return cards.length === 2 && insert && insert.top + insert.height / 2 > cards[0].bottom &&
      insert.top + insert.height / 2 < cards[1].top;
  })()`);
  const cards = await evaluate(`[...document.querySelectorAll('.visual-page-card')].map(card => card.getBoundingClientRect().toJSON())`);
  assert.ok(Math.abs(cards[1].top - cards[0].bottom - 14) < 1);
  const scroller = await evaluate("document.querySelector('.cm-scroller').getBoundingClientRect().toJSON()");
  assert.ok(cards.every(card => card.left >= scroller.left + 12 && card.right <= scroller.right - 12));
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.visual-page-insert')).opacity"), '0');
  const gap = await at('.visual-page-gap');
  await call('Input.dispatchMouseEvent', {type:'mouseMoved', x:gap.x - 32, y:gap.y, button:'none'});
  await until("getComputedStyle(document.querySelector('.visual-page-insert')).opacity === '1'");
  await pointer('.visual-page-insert');
  await until("document.querySelectorAll('.visual-page-header').length === 3");
  assert.match((await editorState()).source, /\{break\}\{break\}/);
  await key('z','KeyZ',modKey,90);
  await until("document.querySelectorAll('.visual-page-header').length === 2");

  const waitGrip = 'button[aria-label="Select or move .50 s"]';
  await pointer(waitGrip);
  const copied = await evaluate(`(() => {
    const clipboardData = new DataTransfer();
    document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('copy',{clipboardData,bubbles:true,cancelable:true}));
    return clipboardData.getData('text/plain');
  })()`);
  assert.equal(copied, '{.50}');
  await key('Backspace','Backspace',0,8);
  await until(`!document.querySelector('button[aria-label="Select or move .50 s"]')`);
  await key('z','KeyZ',modKey,90);
  await until(`Boolean(document.querySelector('button[aria-label="Select or move .50 s"]'))`);
  assert.equal(await commandIconPath('button[aria-label="Select or move .50 s"]'), commandIcons[1].path);
  await pointer('button[aria-label="Edit .50 s"]');
  await until("document.querySelector('.widget-popover input')?.value === '.50'");
  assert.equal(await commandIconPath('.widget-popover h3'), commandIcons[1].path);
  await evaluate("Array.from(document.querySelectorAll('.widget-options button')).find(b=>b.textContent==='1s').click()");
  await pointer('.widget-actions button[type=submit]');
  await until(`Boolean(document.querySelector('button[aria-label="Select or move 1 s"]'))`);
  await key('z','KeyZ',modKey,90);

  await key('+', 'Equal', modKey, 187);
  await until(`Math.abs(innerWidth - ${defaultWidth / 1.1}) < 3`);
  const from = await at(waitGrip);
  const destination = () => evaluate(`(() => {
    const view = document.querySelector('.cm-content');
    const walker = document.createTreeWalker(view,NodeFilter.SHOW_TEXT);
    while(walker.nextNode()){
      const text=walker.currentNode, start=text.textContent.indexOf('Second page');
      if(start===-1) continue;
      const range = document.createRange();
      range.setStart(text,start+3);range.setEnd(text,start+4);
      const rect=range.getBoundingClientRect();return {x:rect.left+1,y:rect.top+rect.height/2};
    }
  })()`);
  await call('Input.dispatchMouseEvent', {type:'mousePressed',...from,button:'left',clickCount:1});
  await wait(100);
  const to = await destination();
  assert.ok(to && Math.abs(from.y - to.y) > 12, JSON.stringify({from,to}));
  await call('Input.dispatchMouseEvent', {type:'mouseMoved',...to,button:'left',buttons:1});
  await until("Boolean(document.querySelector('.command-drop-indicator:not([hidden])'))");
  await call('Input.dispatchMouseEvent', {type:'mouseReleased',...to,button:'left',clickCount:1});
  await key('0', 'Digit0', modKey, 48);
  await until(`innerWidth === ${defaultWidth}`);
  await button('Source');
  const rawSource = () => evaluate("document.querySelector('.cm-content').innerText");
  const moved = await rawSource();
  assert.match(moved, /\{break\}[^{}]+\{\.50\}/);
  assert.doesNotMatch(moved, /Tail\{\.50\}/);
  await key('z','KeyZ',modKey,90);
  await until("document.querySelector('.cm-content').innerText.includes('Tail{.50}')");
  await key('z','KeyZ',modKey|8,90);
  await until("!document.querySelector('.cm-content').innerText.includes('Tail{.50}')");
  assert.equal(await rawSource(), moved);
  await key('z','KeyZ',modKey,90);
  await until("document.querySelector('.cm-content').innerText.includes('Tail{.50}')");
  await evaluate("Array.from(document.querySelectorAll('.entry')).find(entry=>entry.textContent.includes('VISUAL_RUNS')).click()");
  await button('Visual');
  await until("document.querySelector('.visual-size')?.textContent.includes('Alpha')");
  const fixture = (await editorState()).source;
  await dragText(await textPoint('Alpha bravo charlie', 6), await textPoint('Alpha bravo charlie', 11));
  assert.equal((await editorState()).selected, 'bravo');
  await button('Wave');
  await until("document.querySelector('.visual-size.visual-wave')?.textContent === 'bravo'");
  await dragText(await textPoint('Alpha ', 2), await textPoint(' charlie', 4));
  assert.equal((await editorState()).selected, 'pha {~}bravo{/~} cha');
  await clickPoint(await textPoint('bravo', 2), 2);
  assert.equal((await editorState()).selected, 'bravo');
  await until("Boolean(document.querySelector('button[aria-label=\"Remove Wave\"]'))");
  await pointer('button[aria-label="Remove Wave"]');
  await until("document.querySelector('.visual-size')?.textContent === 'Alpha bravo charlie'");
  assert.equal((await editorState()).source, fixture);
  await key('z','KeyZ',modKey,90);
  await until("document.querySelector('.visual-size.visual-wave')?.textContent === 'bravo'");
  await key('z','KeyZ',modKey|8,90);
  await until("document.querySelector('.visual-size')?.textContent === 'Alpha bravo charlie'");

  await clickPoint(await textPoint('Alpha bravo charlie', 2));
  await until("Boolean(document.querySelector('.attribute-add'))");
  await evaluate(`(() => {const add = document.querySelector('.attribute-add');
    add.value = 'wave'; add.dispatchEvent(new Event('change', {bubbles:true}));})()`);
  await until("document.querySelector('.visual-size.visual-wave')?.textContent === 'Alpha bravo charlie'");
  await key('z','KeyZ',modKey,90);
  await until("document.querySelector('.visual-size')?.textContent === 'Alpha bravo charlie'");
  const xPoint = await textPoint('X', 0);
  await clickPoint({...xPoint, x: xPoint.x + 3});
  await until("document.querySelectorAll('.attribute-bar.active .attribute-chip').length === 6");
  for (const [label, effect, syntax] of [['Wave', 'wave', '{~}'], ['Shake', 'shake', '{*}'], ['Impact', 'impact', '{!}']]) {
    const toolbar = '.format-toolbar button[aria-label="' + label + '"]';
    const attribute = '.attribute-bar.active .attribute-' + effect + ' .syntax-icon';
    const target = await at(toolbar);
    const style = selector => evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).animationName`);
    for (const selector of [toolbar + ' .syntax-icon', attribute]) {
      assert.equal(await evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent.trim()`), syntax);
    }
    await call('Emulation.setEmulatedMedia', {features: [{name:'prefers-reduced-motion',value:'no-preference'}]});
    await call('Input.dispatchMouseEvent', {type:'mouseMoved', ...target, button:'none'});
    await until(`getComputedStyle(document.querySelector('${toolbar} .syntax-symbol')).animationName === 'syntax-${effect}'`);
    assert.equal(await style(toolbar + ' .syntax-brace'), 'none');
    assert.equal(await style(attribute + ' .syntax-symbol'), 'none');
    assert.deepEqual(await at(toolbar), target);
    await call('Emulation.setEmulatedMedia', {features: [{name:'prefers-reduced-motion',value:'reduce'}]});
    assert.equal(await style(toolbar + ' .syntax-symbol'), 'none');
  }
  await call('Emulation.setEmulatedMedia', {features:[]});
  const ink = await textPoint('X', 0);
  const bar = await evaluate("document.querySelector('.attribute-bar.active').getBoundingClientRect().toJSON()");
  assert.ok(bar.bottom < ink.y);
  await pointer('button[aria-label="Remove Wave"]');
  await until("document.querySelectorAll('.attribute-bar.active .attribute-chip').length === 5");
  assert.ok(await evaluate("Boolean(document.querySelector('.visual-size.visual-shake.visual-impact.visual-speed.visual-color'))"));
  await key('z','KeyZ',modKey,90);
  await until("document.querySelectorAll('.attribute-bar.active .attribute-chip').length === 6");
  const readColor = value => `document.querySelector('.attribute-color-button')?.style.getPropertyValue('--attribute-color-value') === '${value}'`;
  async function openAttributeColor() {
    await pointer('.attribute-color-button');
    await until("Boolean(document.querySelector('.color-picker[open]'))");
  }
  async function colorField(index, value) {
    await evaluate(`(() => {
      const input = document.querySelectorAll('.color-fields input')[${index}];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
  }
  const beforeColor = await editorState();
  await openAttributeColor();
  assert.ok(await evaluate(`(() => {
    const [hue, saturation, value] = document.querySelectorAll('.color-picker input[type=range]');
    return getComputedStyle(hue).getPropertyValue('--color-track').includes('#f0f') &&
      saturation.style.getPropertyValue('--color-track').includes('#ff0000') &&
      value.style.getPropertyValue('--color-track').includes('#000000');
  })()`));
  await evaluate("document.querySelector('.color-hue').focus()");
  await key('ArrowRight', 'ArrowRight', 0, 39);
  assert.equal(await evaluate("document.querySelector('.color-hue').value"), '1');
  await colorField(0, '#00');
  await until("document.querySelector('.color-picker [type=submit]').disabled");
  assert.equal(await evaluate("document.querySelector('.color-fields input').value"), '#00');
  await colorField(0, '#00ff00');
  await until("document.querySelector('.color-preview').style.color === 'rgb(0, 255, 0)'");
  assert.deepEqual(await editorState(), beforeColor);
  await key('Escape','Escape',0,27);
  await until("!document.querySelector('.color-picker')");
  assert.deepEqual(await editorState(), beforeColor);

  await openAttributeColor();
  await choose('Color format', 'RGB');
  await colorField(0, '0');
  await colorField(2, '255');
  await choose('Color format', 'HSL');
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.color-fields input')].map(input => input.value)"), ['240', '100', '50']);
  await button('Apply');
  await until(readColor('#0000ff'));
  assert.match((await editorState()).source, /\{# 0000ff\}/);
  await key('z','KeyZ',modKey,90);
  await until(readColor('#ff0000'));
  await key('z','KeyZ',modKey|8,90);
  await until(readColor('#0000ff'));
  await openAttributeColor();
  await button('Clear');
  await until("!document.querySelector('.attribute-color-button')");
  await key('z','KeyZ',modKey,90);
  await until(readColor('#0000ff'));
  await key('z','KeyZ',modKey,90);
  await until(readColor('#ff0000'));

  await clickPoint(await textPoint('Next ', 5));
  const beforeArrow = await editorState();
  await key('ArrowRight','ArrowRight',0,39);
  const afterArrow = await editorState();
  assert.equal(afterArrow.head - beforeArrow.head, '{+SHARED}'.length);
  assert.equal(afterArrow.source, fixture);
  await button('Source');
  await evaluate("document.querySelector('.entry:first-child').click()");
  await until("document.querySelector('.entry.selected .entry-name').innerText === 'MOD_FIRST'");

  await choose('Dialogue language', 'French.txt');
  await until("document.querySelector('.source-pane .panel-heading h2').innerText === 'French'");
  assert.equal(await evaluate("document.querySelector('.entry.selected .entry-name').innerText"), 'MOD_FIRST');
  await choose('Dialogue language', 'English.txt');
  await until("document.querySelector('.source-pane .panel-heading h2').innerText === 'English'");
  await evaluate("document.querySelectorAll('.entry')[1].click()");
  await choose('Dialogue language', 'French.txt');
  await until("document.querySelector('.entry.selected .entry-name')?.innerText === 'FR_ONLY'");
  await choose('Dialogue language', 'English.txt');
  await until("document.querySelector('.entry.selected .entry-name')?.innerText === 'MOD_FIRST'");
  await choose('Second language', 'French.txt');
  await until("document.querySelectorAll('.source-pane').length === 2");
  await until("document.querySelector('.diagnostics')?.textContent.includes('Gameplay triggers differ')");
  await until("document.querySelector('.panel-meta').innerText.startsWith('French')");
  await selectText(1, 'Bonjour');
  await button('Visual');
  await selectText(1, 'Bonjour');
  await call('Input.imeSetComposition', {text:'zhong', selectionStart:5, selectionEnd:5});
  await call('Input.insertText', {text:'中文'});
  await until("document.querySelectorAll('.cm-content')[1].innerText.includes('中文')");

  await evaluate("Array.from(document.querySelectorAll('.entry')).find(entry=>entry.textContent.includes('VISUAL_RUNS')).click()");
  await until("Boolean(document.querySelector('.create-translation')) && Boolean(document.querySelector('.visual-size'))");
  await clickPoint(await textPoint('Alpha bravo charlie', 2));
  await until("document.querySelectorAll('.visual-page-header').length >= 2");
  await evaluate("document.querySelector('.split-x').focus()");
  for (let i = 0; i < 11; i++) await key('ArrowRight','ArrowRight',0,39);
  assert.ok(await evaluate("document.querySelector('.cm-scroller').clientWidth < 275"));
  await dragText(await textPoint('Alpha bravo charlie', 6), await textPoint('Alpha bravo charlie', 11));
  assert.equal((await editorState()).selected, 'bravo');
  await choose('Add attribute', 'wave');
  await until("document.querySelector('.visual-size.visual-wave')?.textContent === 'bravo'");
  assert.match((await editorState()).source, /Alpha \{~\}bravo\{\/~\} charlie/);
  // Use the wrapped, chip-bearing card after a formatting edit changed its layout.
  await pointer('.visual-page-header[data-page="2"]');
  await until("document.querySelector('.visual-page-header[data-page=\"2\"]').hasAttribute('aria-current')");
  await clickFirstCardFooter();
  const longRun = ".visual-wave:not(.visual-size)";
  await evaluate(`document.querySelector(${JSON.stringify(longRun)}).scrollIntoView({block:'center'})`);
  await until(`document.querySelector(${JSON.stringify(longRun)}).getClientRects().length > 2`);
  const wrapped = await textPoint('long wrapped', 2);
  await clickPoint(wrapped);
  const wrappedSource = await editorState();
  assert.equal(wrappedSource.source.slice(wrappedSource.head - 2, wrappedSource.head + 2), 'long');
  await call('Input.imeSetComposition', {text:'han', selectionStart:3, selectionEnd:3});
  await call('Input.insertText', {text:'汉'});
  assert.match((await editorState()).source, /lo汉ng wrapped/);
  await key('z','KeyZ',modKey,90);
  assert.equal((await editorState()).source, wrappedSource.source);

  await pointer('.split-x', 2);
  await evaluate("document.querySelector('.entry:first-child').click()");
  await until("document.querySelectorAll('.cm-content')[1]?.innerText.includes('中文')");
  await button('Source');
  await selectText(0, '[MADELINE left normal]');
  await button('Portrait');
  await until(`document.querySelector('.portrait-thumbnail img[alt="madeline normal"]')?.naturalWidth > 0`);
  assert.equal(await commandIconPath('.command-picker h2'), commandIcons[0].path);
  await evaluate(`(() => {const character = document.querySelector('.portrait-picker select');
    character.value = 'probe'; character.dispatchEvent(new Event('change', {bubbles:true}));})()`);
  await until(`document.querySelector('.portrait-thumbnail img[alt="probe normal"]')?.naturalWidth > 0`);
  await evaluate(`(() => {
    const character = document.querySelector('.portrait-picker select');
    character.value = 'madeline'; character.dispatchEvent(new Event('change', {bubbles:true}));})()`);
  await until(`document.querySelector('.portrait-thumbnail img[alt="madeline normal"]')?.naturalWidth > 0`);
  await evaluate(`(() => {const selects = document.querySelectorAll('.portrait-picker select');
    selects[2].value='right'; selects[2].dispatchEvent(new Event('change', {bubbles:true}));})()`);
  await button('Insert');
  await until("document.querySelectorAll('.cm-content')[0].innerText.includes('[MADELINE right normal]')");
  await until("document.querySelector('.statusbar').textContent.includes('2 unsaved files')");

  await evaluate("Array.from(document.querySelectorAll('.entry')).find(entry=>entry.textContent.includes('MOD_SECOND')).click()");
  await until("document.querySelector('.create-translation')?.innerText.includes('MOD_SECOND')");
  await evaluate("document.querySelector('.create-translation').click()");
  await until("document.querySelectorAll('.cm-content').length === 2");
  await evaluate("document.querySelector('.entry:first-child').click()");
  await until("document.querySelectorAll('.cm-content')[1].innerText.includes('中文')");
  await evaluate("document.querySelector('.file-menu summary').click()");
  await evaluate("Array.from(document.querySelectorAll('.file-dropdown button')).find(b=>b.firstElementChild.textContent === 'Save All').click()");
  await until("document.querySelector('.statusbar').textContent.includes('No unsaved changes')");
  const editedEnglish = source.replace('{+SHARED}', 'Updated').replace('[MADELINE left normal]', '[MADELINE right normal]')
    .replace('Alpha bravo charlie', 'Alpha {~}bravo{/~} charlie');
  const editedFrench = frenchSource.replace('Bonjour', '中文') + 'MOD_SECOND=\r\n';
  assert.equal(await readFile(sourceFile, 'utf8'), editedEnglish);
  assert.equal(await readFile(frenchPath, 'utf8'), editedFrench);
  if (process.env.CELESTE_EDITOR_SCREENSHOT) {
    const screenshot = await call('Page.captureScreenshot', {format: 'png'});
    await writeFile(process.env.CELESTE_EDITOR_SCREENSHOT, Buffer.from(screenshot.data, 'base64'));
  }
  const savedRename = 'RENAMED_ID';
  const renameRow = 'button[data-entry-id="RENAME_ME"]';
  const renamedRow = 'button[data-entry-id="' + savedRename + '"]';
  const renameInput = '[aria-label="Rename dialogue ID"]';
  const nameSelected = () => evaluate(`(() => {
    const input = document.querySelector('${renameInput}');
    return input && document.activeElement === input && input.selectionStart === 0 &&
      input.selectionEnd === input.value.length && input.value === 'RENAME_ME';
  })()`);
  async function typeId(value) {
    await evaluate(`(() => {
      const input = document.querySelector('${renameInput}');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
  }
  await evaluate(`document.querySelector('${renameRow}').scrollIntoView({block:'nearest'})`);
  const doublePoint = await at(renameRow);
  await clickPoint(doublePoint);
  await clickPoint(doublePoint, 2);
  assert.ok(await nameSelected());
  await typeId('');
  await key('Enter','Enter',0,13);
  await until("document.querySelector('.entry-rename-error')?.textContent.includes('Use letters, digits and underscores')");
  await typeId('MOD_FIRST');
  await key('Enter','Enter',0,13);
  await until("document.querySelector('.entry-rename-error')?.textContent.includes('already exists')");
  await key('Escape','Escape',0,27);
  await until("!document.querySelector('.entry-rename')");

  const menuPoint = await at(renameRow);
  await call('Input.dispatchMouseEvent', {type:'mousePressed', ...menuPoint, button:'right', clickCount:1});
  await call('Input.dispatchMouseEvent', {type:'mouseReleased', ...menuPoint, button:'right', clickCount:1});
  await until("Boolean(document.querySelector('.entry-context-menu [role=menuitem]'))");
  await pointer('.entry-context-menu [role=menuitem]');
  assert.ok(await nameSelected());
  await evaluate("document.querySelector('.entry-rename button[type=button]').click()");
  await until("!document.querySelector('.entry-rename')");

  await selectText(0, 'Before');
  await call('Input.insertText', {text:'Unfinished draft'});
  await until("document.querySelectorAll('.cm-content')[0].innerText.includes('Unfinished draft')");
  await evaluate(`document.querySelector('${renameRow}').focus()`);
  await key('Enter','Enter',0,13);
  assert.ok(await nameSelected());
  await typeId(savedRename);
  await key('Enter','Enter',0,13);
  await until("document.querySelector('.entry-rename')?.textContent.includes('Update 3 dialogue references')");
  await evaluate("Array.from(document.querySelectorAll('.entry-rename label')).find(label=>label.textContent.includes('Update 3 dialogue references')).querySelector('input').click()");
  await key('Enter','Enter',0,13);
  await until(`document.activeElement === document.querySelector('${renamedRow}') && document.querySelectorAll('.cm-content').length === 2`);
  assert.equal((await editorState(0)).source, 'Unfinished draft');
  assert.equal((await editorState(1)).source, 'Avant');

  await key('z','KeyZ',modKey,90);
  await until(`document.activeElement === document.querySelector('${renameRow}')`);
  assert.equal((await editorState(0)).source, 'Unfinished draft');
  await key('z','KeyZ',modKey|8,90);
  await until(`document.activeElement === document.querySelector('${renamedRow}')`);
  await evaluate("document.querySelector('button[data-entry-id=RENAME_REF]').click()");
  await until("document.querySelectorAll('.cm-content')[0]?.textContent.includes('{+ RENAMED_ID}')");
  assert.equal((await editorState(1)).source, '{+RENAMED_ID}');
  await evaluate("document.querySelector('.file-menu summary').click()");
  await evaluate("Array.from(document.querySelectorAll('.file-dropdown button')).find(b=>b.firstElementChild.textContent === 'Save All').click()");
  await until("document.querySelector('.statusbar').textContent.includes('No unsaved changes')");
  assert.equal(await readFile(spanishPath, 'utf8'), spanishSource.replaceAll('RENAME_ME', savedRename));
  assert.equal(await readFile(frenchPath, 'utf8'), editedFrench.replaceAll('RENAME_ME', savedRename));
  assert.equal(await readFile(sourceFile, 'utf8'), editedEnglish.replace('RENAME_ME=Before', savedRename + '=Unfinished draft')
    .replace('{+ RENAME_ME}', '{+ RENAMED_ID}'));

  // Return to the shared fixture, then undo the body edit using its original editor history.
  await evaluate("document.querySelector('.file-menu summary').click()");
  await evaluate("Array.from(document.querySelectorAll('.file-dropdown button')).find(b=>b.firstElementChild.textContent === 'Undo rename').click()");
  await until(`document.activeElement === document.querySelector('${renameRow}')`);
  await evaluate("document.querySelectorAll('.cm-content')[0].focus()");
  await key('z','KeyZ',modKey,90);
  await until("document.querySelectorAll('.cm-content')[0]?.textContent === 'Before'");
  await evaluate("document.querySelector('.file-menu summary').click()");
  await evaluate("Array.from(document.querySelectorAll('.file-dropdown button')).find(b=>b.firstElementChild.textContent === 'Save All').click()");
  await until("document.querySelector('.statusbar').textContent.includes('No unsaved changes')");
  assert.equal(await readFile(sourceFile, 'utf8'), editedEnglish);
  assert.equal(await readFile(frenchPath, 'utf8'), editedFrench);
  assert.equal(await readFile(spanishPath, 'utf8'), spanishSource);
  await evaluate("document.querySelector('.entry:first-child').click()");

  async function openAppearance() {
    await evaluate("document.querySelector('.file-menu summary').click()");
    await evaluate("Array.from(document.querySelectorAll('.file-dropdown button')).find(b=>b.firstElementChild.textContent === 'Settings').click()");
    await until("Boolean(document.querySelector('.appearance summary'))");
    await evaluate("document.querySelector('.appearance summary').click()");
  }
  const rootColor = value => `getComputedStyle(document.documentElement).backgroundColor === ${JSON.stringify(value)}`;
  async function themeField(label, value) {
    await evaluate(`(() => {
      const field = [...document.querySelectorAll('.appearance input')].find(input => input.getAttribute('aria-label') ===
        ${JSON.stringify(label)} || input.closest('label')?.firstChild?.textContent.trim() === ${JSON.stringify(label)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
  }
  assert.ok(await evaluate(rootColor('rgb(18, 18, 18)')));
  assert.equal(await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--selection').trim()"), '#7f929f');
  await button('Visual');
  await until("Boolean(document.querySelector('.visual-page-card'))");
  await clickPoint(await textPoint('Updated', 2));
  await until("!document.querySelector('canvas').hidden && document.querySelector('.panel-meta').textContent.startsWith('English')");
  await evaluate("document.querySelector('.static-control input:not(:checked)')?.click()");
  await until("document.querySelector('.static-control input').checked");
  const colorsBefore = await evaluate("document.querySelector('canvas').toDataURL()");
  const dualGeometry = await toolbarGeometry();
  await openAppearance();
  const initialWidth = await evaluate('innerWidth');
  await choose('UI scale', '200');
  await until(`Math.abs(innerWidth - ${initialWidth / 2}) < 3`);
  await assertChipGeometry();
  await evaluate("document.querySelector('[aria-label=\"Window picker\"]').click()");
  await until("Boolean(document.querySelector('.color-picker[open]'))");
  await call('Emulation.setDeviceMetricsOverride', {width:425, height:285, deviceScaleFactor:2, mobile:false});
  await until(`(() => {
    const picker = document.querySelector('.color-picker');
    const rect = picker.getBoundingClientRect(), body = picker.querySelector('.settings-fields');
    return rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth && body.scrollHeight > body.clientHeight;
  })()`);
  await colorField(0, '#202030');
  await pointer('.color-picker [type=submit]');
  await call('Emulation.clearDeviceMetricsOverride');
  await until(rootColor('rgb(32, 32, 48)'));
  await button('Reset Window');
  await until(rootColor('rgb(18, 18, 18)'));
  await choose('UI scale', '125');
  await until(`Math.abs(innerWidth - ${initialWidth / 1.25}) < 3`);
  await key('0', 'Digit0', modKey, 48);
  await until(`innerWidth === ${initialWidth} && document.querySelector('[aria-label="UI scale"]').value === '100'`);
  assert.equal(await evaluate("document.querySelector('canvas').toDataURL()"), colorsBefore);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.appearance select[aria-label=\"Theme preset\"] option')].map(option => option.textContent)"),
    ['Xtra Dark', 'Xtra Light']);
  await choose('Theme preset', 'light');
  await until(rootColor('rgb(231, 231, 231)'));
  assert.equal(await evaluate("getComputedStyle(document.documentElement).colorScheme"), 'light');
  assert.deepEqual(await toolbarGeometry(), dualGeometry);
  assert.equal(await evaluate("document.querySelector('canvas').toDataURL()"), colorsBefore);
  await themeField('Window hex', '#e3ded6');
  await until(rootColor('rgb(227, 222, 214)'));
  await button('Reset Window');
  await until(rootColor('rgb(231, 231, 231)'));
  await themeField('Editor font size', '19');
  await themeField('Page spacing', '24');
  await themeField('Page padding', '16');
  await themeField('UI font size', '15');
  await themeField('Card corner radius', '15');
  await themeField('Border intensity', '55');
  await until("getComputedStyle(document.querySelector('.visual-pane .cm-content')).fontSize === '19px'");
  await assertChipGeometry();
  await until(`(() => {
    const cards = [...document.querySelectorAll('.source-pane:first-child .visual-page-card')];
    if (cards.length !== 2) return false;
    const [first, second] = cards.map(card => card.getBoundingClientRect());
    return getComputedStyle(cards[0]).borderRadius === '15px' && Math.abs(second.top - first.bottom - 24) < 1;
  })()`);
  await button('Close settings');
  const styledGeometry = await toolbarGeometry();
  await call('Emulation.setDeviceMetricsOverride', {width:850, height:800, deviceScaleFactor:1, mobile:false});
  await until("document.querySelector('.toolbar-row').scrollWidth > document.querySelector('.toolbar-row').clientWidth");
  await until("document.querySelectorAll('.editor-panes.dual .cm-editor').length === 2");
  assert.deepEqual(await toolbarGeometry(), styledGeometry);
  await call('Emulation.clearDeviceMetricsOverride');
  await until("innerWidth > 850");
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  if (process.env.CELESTE_EDITOR_SCREENSHOT) {
    const light = await call('Page.captureScreenshot', {format:'png'});
    await writeFile(process.env.CELESTE_EDITOR_SCREENSHOT + '.light.png', Buffer.from(light.data, 'base64'));
  }
  const editBefore = await editorState();
  const themedPoint = await textPoint('Second page', 3);
  await clickPoint(themedPoint);
  assert.equal((await editorState()).head, editBefore.source.indexOf('Second page') + 3, JSON.stringify(await evaluate(`(() => {
    const {x,y} = ${JSON.stringify(themedPoint)};
    const view = document.querySelector('.cm-content').cmTile.root.view;
    const target = document.elementFromPoint(x,y);
    const caret = document.caretRangeFromPoint(x,y);
    const block = view.elementAtHeight(y - view.documentTop);
    return {x,y,target: target?.className, line: target?.closest('.cm-line')?.textContent,
      mapped: view.posAtCoords({x,y}), native: caret && view.posAtDOM(caret.startContainer,caret.startOffset),
      block: [block.from, block.to, block.top, block.height], documentTop: view.documentTop, contentHeight: view.contentHeight,
      scroll: view.scrollDOM.scrollTop, rect: view.scrollDOM.getBoundingClientRect().toJSON()};
  })()`)));
  await dragText(await textPoint('Second page', 2), await textPoint('Second page', 6));
  assert.equal((await editorState()).selected, 'cond');
  await call('Input.insertText', {text:'–'});
  assert.match((await editorState()).source, /Se– page/);
  await key('z', 'KeyZ', modKey, 90);
  assert.equal((await editorState()).source, editBefore.source);
  await until("document.querySelector('.statusbar').textContent.includes('No unsaved changes')");

  await openAppearance();
  await themeField('Preset name', 'Smoke Light');
  await button('Save as custom preset');
  await until(`document.querySelector('[aria-label="Theme preset"]').selectedOptions[0].textContent === 'Smoke Light'`);
  await themeField('Preset name', 'Smoke Light Renamed');
  await button('Rename');
  await until(`document.querySelector('[aria-label="Theme preset"]').selectedOptions[0].textContent === 'Smoke Light Renamed'`);
  await button('Duplicate');
  await until(`document.querySelector('[aria-label="Theme preset"]').selectedOptions[0].textContent === 'Smoke Light Renamed Copy'`);
  await button('Delete…');
  await button('Delete Smoke Light Renamed Copy');
  await until(rootColor('rgb(18, 18, 18)'));

  const themePath = join(root, 'theme-import.json');
  const imported = {...builtinThemes[1].theme, name: 'Imported Palette'};
  imported.colors = {...imported.colors, bg: '#ede5dc'};
  await writeFile(themePath, JSON.stringify(imported));
  const documentNode = await call('DOM.getDocument');
  const input = await call('DOM.querySelector', {nodeId: documentNode.root.nodeId, selector: '.appearance input[type=file]'});
  await call('DOM.setFileInputFiles', {nodeId: input.nodeId, files: [themePath]});
  await until(rootColor('rgb(237, 229, 220)'));

  await call('Page.setDownloadBehavior', {behavior:'allow', downloadPath:root});
  await button('Export JSON…');
  const exported = await eventually(async () => readFile(join(root, 'Imported-Palette.json'), 'utf8').catch(() => undefined),
    'Theme JSON did not download');
  assert.deepEqual(JSON.parse(exported), {version:1, ...imported});

  await themeField('Window hex', '#365c82');
  await until(rootColor('rgb(54, 92, 130)'));
  await button('Reset current theme');
  await until(rootColor('rgb(237, 229, 220)'));
  await themeField('Page spacing', '21');
  await button('Close settings');
  await button('Source');
  await eventually(async () => {
    const preferences = JSON.parse(await readFile(join(profile, 'editor-preferences.json'), 'utf8'));
    return preferences.appearance?.draft?.sizes.pageGap === 21;
  }, 'Live appearance settings did not persist');
  await button('Visual');
  await until("document.querySelector('.visual-page-header[data-page=\"2\"]') !== null");
  await clickPoint(await textPoint('swift', 2));
  const beforeLocale = await editorState();
  await openAppearance();
  await choose('App language', 'zh-CN');
  await until("document.documentElement.lang === 'zh-CN' && document.querySelector('#settings-title').textContent === '设置'");
  assert.equal(await evaluate("document.querySelector('.panel-heading h2').textContent"), '预览');
  assert.equal(await evaluate("document.querySelector('.file-menu summary').firstChild.textContent.trim()"), '文件');
  assert.equal(await evaluate("document.querySelector('.visual-page-header[data-page=\"1\"]').firstElementChild.textContent"), '第 1 页');
  await until("Boolean(document.querySelector('button[aria-label=\"移除文字速度\"]'))");
  assert.equal(await evaluate("document.querySelector('select[aria-label=\"对话语言\"]').value"), 'English.txt');
  assert.equal(await evaluate("document.querySelector('select[aria-label=\"第二对话语言\"]').value"), 'French.txt');
  assert.deepEqual(await editorState(), beforeLocale);
  await button('关闭设置');
  await button('源码');
  await eventually(async () => JSON.parse(await readFile(join(profile, 'editor-preferences.json'), 'utf8')).uiLanguage === 'zh-CN',
    'The interface language did not persist');
  // Close the clean window before starting a new app with its saved profile.
  await evaluate('void window.close()').catch(() => {});
  await stop();

  const reopened = await launch();
  await reopened.until("document.documentElement.lang === 'zh-CN' && document.querySelector('.panel-heading h2').textContent === '预览'");
  await reopened.evaluate("document.querySelector('.file-menu summary').click()");
  await reopened.evaluate("[...document.querySelectorAll('.file-dropdown button')].find(button => button.firstElementChild.textContent === '设置').click()");
  await reopened.until("Boolean(document.querySelector('#app-language'))");
  await reopened.evaluate("(() => {const select = document.querySelector('#app-language'); select.value = 'en'; select.dispatchEvent(new Event('change', {bubbles:true}));})()");
  await reopened.until("document.documentElement.lang === 'en' && document.querySelector('#settings-title').textContent === 'Settings'");
  await reopened.evaluate("document.querySelector('[aria-label=\"Close settings\"]').click()");
  await reopened.until(rootColor('rgb(237, 229, 220)'));
  assert.equal(await reopened.evaluate("document.documentElement.style.getPropertyValue('--page-gap')"), '21px');
  await reopened.until("document.querySelector('.cm-content').innerText.includes('Updated')");
  await reopened.until("!document.querySelector('canvas').hidden");
  await reopened.evaluate(`(() => {const input = document.querySelector('[aria-label="Second language"]');
    input.value = 'French.txt'; input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await reopened.until("document.querySelectorAll('.cm-content')[1]?.innerText.includes('中文')");
  await reopened.evaluate("document.querySelectorAll('.cm-content')[0].focus()");
  const editedExternally = source.replace('{+SHARED}', 'External change');
  await writeFile(sourceFile, editedExternally);
  await reopened.evaluate("document.querySelector('.cm-content').focus()");
  await reopened.call('Input.insertText', {text: 'New draft. '});
  await reopened.until("document.querySelector('.statusbar').textContent.includes('1 unsaved file')");
  await reopened.evaluate("document.querySelector('.file-menu summary').click(); document.querySelector('.save-button').click()");
  await reopened.until("document.querySelector('.statusbar').textContent.includes('changed on disk')");
  assert.equal(await readFile(sourceFile, 'utf8'), editedExternally);
  await reopened.evaluate("document.querySelectorAll('.cm-content')[1].focus()");
  await reopened.call('Input.insertText', {text:'A'});
  await reopened.until("document.querySelector('.statusbar').textContent.includes('2 unsaved files')");
  await reopened.evaluate("document.querySelector('.file-menu summary').click()");
  await reopened.evaluate("Array.from(document.querySelectorAll('.file-dropdown button')).find(b=>b.firstElementChild.textContent === 'Save All').click()");
  await reopened.until("document.querySelector('.statusbar').textContent.includes('Saved French.txt') && document.querySelector('.statusbar').textContent.includes('changed on disk')");
  assert.equal(await readFile(sourceFile, 'utf8'), editedExternally);
  assert.equal(await readFile(frenchPath, 'utf8'), editedFrench.replace('中文', 'A中文'));
  const realZip = realResources && process.env.CELESTE_REAL_MOD_ZIP;
  if (realResources && !realZip) console.log('SKIP real ZIP smoke (missing prerequisite): CELESTE_REAL_MOD_ZIP was not supplied');
  if (realZip) await optionalCheck('real ZIP smoke', async () => {
    const realContent = await gameContent(process.env.CELESTE_CONTENT_DIR);
    await readable(realZip, 'CELESTE_REAL_MOD_ZIP');
    await stop();
    const realMod = join(root, 'Real mod validation');
    await mkdir(join(realMod, 'Dialog'), {recursive:true});
    for (const name of ['everest.yaml', 'Dialog/English.txt']) {
      const unpack = await promisify(execFile)('unzip', ['-p', resolve(realZip), name], {encoding:'buffer', maxBuffer:8 * 1024 * 1024})
        .catch(error => {
          if (error.code === 'ENOENT' || error.code === 11) throw new MissingPrerequisite('unzip or ZIP member ' + name + ' is unavailable');
          throw error;
        });
      await writeFile(join(realMod, name), unpack.stdout);
    }
    await requireDialogueIds(await dialogueFile(realMod), ['SSC2025_corkr900_cs_pirateship', 'SSC2025_corkr900_chainboost_help']);
    await writeFile(join(profile, 'editor-preferences.json'), JSON.stringify({recent:[{content:realContent,mod:realMod}],context:{}}));
    const real = await launch('');
    async function realEntry(id) {
      await real.evaluate(`(() => {const field=document.querySelector('input[type=search]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(id)});
        field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await real.until(`Boolean([...document.querySelectorAll('.entry-name')].find(item=>item.textContent===${JSON.stringify(id)}))`);
      await real.evaluate(`Array.from(document.querySelectorAll('.entry')).find(item=>item.querySelector('.entry-name').textContent===${JSON.stringify(id)}).click()`);
      await real.until("!document.querySelector('canvas').hidden");
    }
    await realEntry('SSC2025_corkr900_cs_pirateship');
    await real.evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='Visual').click()");
    await real.until("document.querySelectorAll('.visual-page-header').length > 5 && document.querySelectorAll('[data-text-run]').length >= 2");
    await realEntry('SSC2025_corkr900_chainboost_help');
    await real.until("document.querySelectorAll('.visual-page-header').length === 2");
    await real.evaluate(`document.querySelector('button[aria-label^="Edit CORKR900_BIRB"]').click()`);
    await real.until("document.querySelector('.widget-portrait img')?.naturalWidth > 0");
    assert.ok(await real.evaluate("document.querySelector('.widget-portrait img').alt.toLowerCase().includes('corkr900_birb')"));
    assert.ok(await real.evaluate(`(() => {
      const canvas=document.querySelector('canvas');
      const region=canvas.getContext('2d').getImageData(1495,90,210,220).data;
      let colored=0;
      for(let i=0;i<region.length;i+=4) if(region[i+3]>230 && Math.max(region[i],region[i+1],region[i+2])>80) colored++;
      return colored>1000;
    })()`));
    console.log('Real mod check passed: Secret Santa cutscene pages and overlapping effects, and the dependency ZIP’s birb portrait rendered on the canvas and in its property picker.');
  });
  const installedMods = realResources && process.env.CELESTE_REAL_MODS_DIR;
  if (realResources && !installedMods) console.log('SKIP installed mod smoke (missing prerequisite): CELESTE_REAL_MODS_DIR was not supplied');
  if (installedMods) await optionalCheck('installed mod smoke', async () => {
    const realContent = await gameContent(process.env.CELESTE_CONTENT_DIR);
    await stop();
    const vivid = join(installedMods, 'vividabyss_II (3)');
    const stroll = join(installedMods, 'stroll_111');
    await Promise.all([
      requireDialogueIds(await dialogueFile(vivid), ['poem_SS5_ABuffZucchini_StaticShift5_A']),
      requireDialogueIds(await dialogueFile(stroll), ['QTPIWISH_CELIATALK_A']),
    ]);
    const recent = [vivid, stroll].map(mod => ({content: realContent, mod: resolve(mod)}));
    await writeFile(join(profile, 'editor-preferences.json'), JSON.stringify({recent, context: {}}));
    const real = await launch('');
    await real.evaluate(`(() => {
      window.drawnBitmapSizes = new Set();
      const original = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function(image, ...args) {
        if (this.canvas.matches('canvas[aria-label="Rendered dialogue"]') && image instanceof ImageBitmap) {
          window.drawnBitmapSizes.add(image.width + 'x' + image.height);
          if (image.width === 199 && image.height === 199) {
            const [x, y, width, height] = args;
            const transform = this.getTransform();
            window.emojiPoint = [transform.e + x + width / 2, transform.f + y + height / 2];
          }
        }
        return original.call(this, image, ...args);
      };
    })()`);
    async function select(id) {
      await real.evaluate(`Array.from(document.querySelectorAll('.entry')).find(button =>
        button.dataset.entryId === ${JSON.stringify(id)}).click()`);
      await real.until(`document.querySelector('.entry.selected')?.dataset.entryId === ${JSON.stringify(id)}
        && !document.querySelector('canvas').hidden`);
    }
    await select('poem_SS5_ABuffZucchini_StaticShift5_A');
    await real.until("window.drawnBitmapSizes.has('199x199') && document.querySelector('.preview-stage').getAttribute('aria-busy') === 'false'");
    const [x, y] = await real.evaluate(`(() => {
      const canvas = document.querySelector('.preview canvas');
      const rect = canvas.getBoundingClientRect();
      const [x, y] = window.emojiPoint;
      return [rect.left + x * rect.width / canvas.width, rect.top + y * rect.height / canvas.height];
    })()`);
    assert.equal(await real.evaluate(`document.elementFromPoint(${x}, ${y})?.tagName`), 'CANVAS');
    await real.call('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1});
    await real.call('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button: 'left', clickCount: 1});
    await real.until("getSelection().toString() === ':maddyphone:'");
    await real.evaluate(`window.drawnBitmapSizes.clear();
      document.querySelector('.file-menu > summary').click();
      document.querySelector('.recent-projects > summary').click();
      Array.from(document.querySelectorAll('.recent-projects button')).find(button => button.title === ${JSON.stringify(stroll)}).click()`);
    await real.until("Boolean(Array.from(document.querySelectorAll('.entry')).find(button => button.dataset.entryId === 'QTPIWISH_CELIATALK_A'))");
    await select('QTPIWISH_CELIATALK_A');
    await real.until("window.drawnBitmapSizes.has('160x160') && window.drawnBitmapSizes.has('1800x400')");
    assert.equal(await real.evaluate("document.querySelector('.preview').textContent.includes('Unknown portrait: celia')"), false);
    await real.evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='Visual').click()");
    await real.evaluate(`document.querySelector('button[aria-label^="Edit CELIA"]').click()`);
    await real.until("document.querySelector('.widget-portrait img')?.naturalWidth === 96");
    console.log('Installed mod check passed: Vivid Abyss II’s heart emoji and Stroll’s Celia portrait and textbox rendered, and File → Open Recent switched projects.');
  });
  {
    await stop();
    const orderMod = join(root, 'Explorer Mod');
    const orderFile = join(orderMod, 'Dialog', 'English.txt');
    const pack = join(root, 'Dependency Pack');
    await Promise.all([mkdir(join(orderMod, 'Dialog'), {recursive: true}), mkdir(join(pack, 'Dialog'), {recursive: true})]);
    await Promise.all([
      writeFile(join(pack, 'everest.yaml'), '- Name: ExplorerDependency\n  Version: 1.0.0\n'),
      writeFile(join(pack, 'Dialog', 'English.txt'), 'DEP_HELLO=[MADELINE left normal]From a dependency.\nSHARED=Overridden.\n'),
      writeFile(orderFile, '\uFEFF# start\r\nFIRST=One\r\n# gap\nSECOND=Two  \nSHARED=Three'),
      writeFile(join(profile, 'editor-preferences.json'),
        JSON.stringify({recent: [{content: resolve(content), mod: orderMod, extras: [pack]}], context: {}})),
    ]);
    const explorer = await launch('FIRST');
    async function click(label, scope = 'button') {
      const button = `Array.from(document.querySelectorAll(${JSON.stringify(scope)}))
        .find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
      await explorer.until(`Boolean(${button})`);
      await explorer.evaluate(`${button}.click()`);
    }
    async function changeExplorerField(selector, value) {
      await explorer.evaluate(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)});
        const prototype = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype,'value').set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', {bubbles:true}));
      })()`);
    }
    const order = ids => `[...document.querySelectorAll('.entry-list .entry-name')].map(row => row.textContent).join() === ${JSON.stringify(ids)}`;
    await changeExplorerField('input[aria-label="Search dialogue IDs"]', 'SHARED');
    await explorer.until(order('SHARED'));
    assert.equal(await explorer.evaluate("document.querySelector('.entry-list .entry').draggable"), false);
    await explorer.evaluate(`document.querySelector('button[aria-label="Locate Current Dialogue"]').click()`);
    await explorer.until("document.activeElement.dataset.entryId === 'FIRST'");
    await click('+ New ID');
    await explorer.until(`Boolean(document.querySelector('input[aria-label="New dialogue ID"]'))`);
    await changeExplorerField('input[aria-label="New dialogue ID"]', 'FRESH');
    await click('Add', '.new-entry button');
    await explorer.until(order('FIRST,FRESH,SECOND,SHARED'));

    // Let the new entry finish opening before hit testing. Measure the drop
    // row after drag start so a layout change cannot leave stale coordinates.
    await explorer.until("document.querySelector('.preview canvas').dataset.previewEntry === 'FRESH'");
    await explorer.call('Input.setInterceptDrags', {enabled: true});
    const [x, y] = await explorer.evaluate(`(() => {
      const from = document.querySelector('[data-entry-id="FRESH"]').getBoundingClientRect();
      return [from.left + 24, from.top + from.height / 2];
    })()`);
    await explorer.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y, button: 'none'});
    await explorer.call('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1});
    await explorer.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y: y + 9, button: 'left', buttons: 1});
    const drag = await explorer.capturedDrag();
    const targetY = await explorer.evaluate("document.querySelector('[data-entry-id=SECOND]').getBoundingClientRect().bottom - 4");
    for (const type of ['dragEnter', 'dragOver']) await explorer.call('Input.dispatchDragEvent', {type, x, y: targetY, data: drag});
    await explorer.until("document.querySelector('[data-entry-id=SECOND]').dataset.drop === 'after'");
    await explorer.call('Input.dispatchDragEvent', {type: 'drop', x, y: targetY, data: drag});
    await explorer.call('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y: targetY, button: 'left', clickCount: 1});
    await explorer.call('Input.setInterceptDrags', {enabled: false});
    await explorer.until(order('FIRST,SECOND,FRESH,SHARED'));
    await explorer.until("document.querySelector('.entry.selected').dataset.entryId === 'FRESH'");
    async function fileAction(label) {
      await explorer.evaluate("document.querySelector('.file-menu > summary').click()");
      await click(label, '.file-dropdown button span');
    }
    await fileAction('Undo reorder');
    await explorer.until(order('FIRST,FRESH,SECOND,SHARED'));
    await fileAction('Redo reorder');
    await explorer.until(order('FIRST,SECOND,FRESH,SHARED'));

    await click('Anchor', '.toolbar-row button');
    await changeExplorerField('.command-picker select', 'top');
    await click('Insert', '.command-picker button');
    await explorer.until("document.querySelector('.cm-content').textContent.includes('{anchor top}')");
    await click('Visual', '.toolbar-row button');
    await explorer.evaluate("document.querySelector('button[aria-label^=\"Edit Anchor\"]').click()");
    await explorer.until("Boolean(document.querySelector('.widget-popover select'))");
    await changeExplorerField('.widget-popover select', 'middle');
    await click('Apply', '.widget-popover button');
    await explorer.until("Boolean(document.querySelector('.command-widget[title^=\"{anchor middle}\"]'))");
    await explorer.evaluate(`(() => {
      const view = document.querySelector('.cm-content').cmTile.root.view;
      view.dispatch({selection: {anchor: view.state.doc.length}});
      view.focus();
    })()`);
    await click('Reference', '.toolbar-row button');
    await explorer.until(`document.querySelector('.reference-picker').open && [...document.querySelectorAll('.reference-source')].some(item => item.textContent === 'Celeste')`);
    await changeExplorerField('.reference-picker input[type=search]', 'SHARED');
    await explorer.until("document.querySelectorAll('[data-reference-id=SHARED]').length === 1");
    assert.equal(await explorer.evaluate("document.querySelector('[data-reference-id=SHARED] .reference-source').textContent"), 'Explorer Mod');
    const dependency = await explorer.evaluate(`Array.from(document.querySelectorAll('.reference-picker select option')).find(item => item.textContent === 'ExplorerDependency').value`);
    await changeExplorerField('.reference-picker input[type=search]', '');
    await changeExplorerField('.reference-picker select', dependency);
    await explorer.until("document.querySelectorAll('.reference-result').length === 1");
    assert.equal(await explorer.evaluate("document.querySelector('.reference-result').dataset.referenceId"), 'DEP_HELLO');
    const hover = await explorer.evaluate(`(() => {
      const r = document.querySelector('.reference-result').getBoundingClientRect();
      return {x: r.left + r.width / 4, y: r.top + r.height / 2};
    })()`);
    assert.equal(await explorer.evaluate(`document.elementFromPoint(${hover.x}, ${hover.y})?.closest('.reference-result')?.dataset.referenceId`), 'DEP_HELLO');
    await explorer.call('Input.dispatchMouseEvent', {type: 'mouseMoved', x: hover.x + 2, y: hover.y, button: 'none'});
    await explorer.call('Input.dispatchMouseEvent', {type: 'mouseMoved', ...hover, button: 'none'});
    await explorer.until("document.querySelector('.reference-caption span')?.textContent === 'DEP_HELLO' && !document.querySelector('.reference-stage canvas').hidden");
    const referenceImage = "document.querySelector('.reference-stage canvas').toDataURL()";
    const rendered = await explorer.evaluate(referenceImage);
    await wait(250);
    assert.equal(await explorer.evaluate(referenceImage), rendered);
    await explorer.evaluate("document.querySelector('.reference-result').click()");
    await click('Insert', '.reference-picker button');
    await explorer.until("Boolean(document.querySelector('button[aria-label=\"Edit Reference DEP_HELLO\"]') || document.querySelector('.command-widget[title=\"{+DEP_HELLO}\"]'))");
    await explorer.evaluate("document.querySelector('.command-widget[title=\"{+DEP_HELLO}\"] .command-menu').click()");
    await explorer.until("document.querySelector('.reference-picker')?.open");
    await changeExplorerField('.reference-picker input[type=search]', 'SHARED');
    await explorer.until("document.querySelectorAll('.reference-result').length === 1");
    await explorer.evaluate("document.querySelector('.reference-result').click()");
    await click('Apply', '.reference-picker button');
    await explorer.until("Boolean(document.querySelector('.command-widget[title=\"{+SHARED}\"]'))");
    await explorer.evaluate("document.querySelector('.file-menu > summary').click(); document.querySelector('.save-button').click()");
    await explorer.until("document.querySelector('.statusbar').textContent.includes('Saved')");
    assert.equal(await readFile(orderFile,'utf8'), '\uFEFF# start\r\nFIRST=One\r\nSECOND=Two  \r\n# gap\nFRESH={anchor middle}{+SHARED}\nSHARED=Three');
    await stop();
    const ordered = await launch('FIRST');
    await ordered.until(order('FIRST,SECOND,FRESH,SHARED'));
    console.log('Explorer, anchor, and reference picker passed in Electron.');
  }
  {
    await stop();
    const glyphMod = await createMod(root, 'Diagnostics Mod', {
      'English.txt': 'DIAGNOSTICS=Hi,friend ☃𐀀☂☂𠀀 :fixture: {custom 龍} {+REFERENCE}\r\n  # 龍\r\nREFERENCE=☂\r\n',
      'French.txt': 'DIAGNOSTICS=Salut,ami ☂\n',
    }, ['FixtureDependency']);
    await addFixtureFont(join(content, '..', 'Mods', 'FixtureDependency'));
    await addFixtureFont(glyphMod, {name: 'other-size', file: 'other-size', size: 32, text: '☂'});
    await writeFile(join(profile, 'editor-preferences.json'), JSON.stringify({recent: [{content, mod: glyphMod}], context: {}}));
    const glyph = await launch('DIAGNOSTICS');
    const rows = `[...document.querySelectorAll('.problem-message')].map(row => row.textContent)`;
    const selectFilter = (selector, value) => glyph.evaluate(`(() => {
      const select = document.querySelector(${JSON.stringify(selector)});
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await glyph.evaluate("document.querySelector('.problems-toggle').click()");
    await glyph.until(`${rows}.length === 2 && ${rows}[0].includes('U+2602') && ${rows}[0].includes('3 occurrences') &&
      ${rows}[1].includes('U+20000')`);
    await glyph.evaluate(`Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText(text) {
      window.copiedGlyphs = text; return Promise.reject(new Error('Exercise clipboard fallback'));
    }}}); document.querySelector('.problems-heading button:nth-of-type(2)').click()`);
    await glyph.until("document.querySelector('textarea[aria-label=\"Missing characters\"]')?.value === '☂𠀀'");
    await glyph.evaluate("delete navigator.clipboard; window.dispatchEvent(new CustomEvent('editor-file-action',{detail:'settings'}))");
    await glyph.until("Boolean(document.querySelector('.settings[open]'))");
    const ascii = `[...document.querySelectorAll('.settings label')].find(label => label.textContent.includes('Warn about ASCII punctuation spacing')).querySelector('input')`;
    assert.equal(await glyph.evaluate(ascii + '.checked'), false);
    await glyph.evaluate(`${ascii}.click(); document.querySelector('button[aria-label="Close settings"]').click()`);
    await glyph.until(`${rows}.some(row => row.includes('Missing space after'))`);
    await glyph.evaluate("Array.from(document.querySelectorAll('.problem-row .button')).find(button => button.textContent === 'Fix spacing').click()");
    await glyph.until("document.querySelector('.source-pane .cm-content').cmTile.root.view.state.doc.toString().startsWith('Hi, friend')");
    await glyph.call('Input.dispatchKeyEvent', {type:'keyDown', key:'z', code:'KeyZ', modifiers:modKey, windowsVirtualKeyCode:90});
    await glyph.call('Input.dispatchKeyEvent', {type:'keyUp', key:'z', code:'KeyZ', modifiers:modKey, windowsVirtualKeyCode:90});
    await glyph.until("document.querySelector('.source-pane .cm-content').cmTile.root.view.state.doc.toString().startsWith('Hi,friend')");
    await selectFilter('select[aria-label="Filter by diagnostic rule"]', 'missing-glyph');
    await selectFilter('select[aria-label="Scan scope"]', 'mod');
    await glyph.until(`${rows}.length === 4 && !document.querySelector('.problems-note[role=status]')`);
    await glyph.evaluate("document.querySelector('[data-entry-id=REFERENCE]').click()");
    await glyph.until("document.querySelector('.source-pane.active-pane .panel-heading code')?.textContent === 'REFERENCE='");
    await glyph.evaluate(`(() => {
      const view = document.querySelector('.source-pane .cm-content').cmTile.root.view;
      view.focus();
      view.dispatch({changes:{from:0,to:view.state.doc.length,insert:'Covered'}});
    })()`);
    await glyph.until(`${rows}.length === 3 && ${rows}.some(row => row.includes('U+2602') && row.includes('2 occurrences'))`);
    await glyph.call('Input.dispatchKeyEvent', {type:'keyDown', key:'z', code:'KeyZ', modifiers:modKey, windowsVirtualKeyCode:90});
    await glyph.call('Input.dispatchKeyEvent', {type:'keyUp', key:'z', code:'KeyZ', modifiers:modKey, windowsVirtualKeyCode:90});
    await glyph.until(`${rows}.length === 4`);
    await glyph.evaluate("document.querySelector('[data-entry-id=DIAGNOSTICS]').click()");
    await addFixtureFont(glyphMod, {name: 'bad-page', text: '龍', page: false});
    await glyph.evaluate("window.dispatchEvent(new CustomEvent('editor-file-action',{detail:'refresh'}))");
    await glyph.until("document.querySelector('.problems-note[role=status]')?.textContent.includes('Bitmap font coverage unavailable')");
    assert.equal(await glyph.evaluate(`${rows}.filter(message => message.includes('U+')).length`), 0);
    await addFixtureFont(glyphMod, {name: 'bad-page', text: '龍'});
    await glyph.evaluate("window.dispatchEvent(new CustomEvent('editor-file-action',{detail:'refresh'}))");
    await glyph.until(`${rows}.filter(message => message.includes('U+')).length === 2 && !document.querySelector('.problems-note[role=status]')`);
    await addFixtureFont(glyphMod, {name: 'bad-page', text: '龍☂'});
    await glyph.evaluate("window.dispatchEvent(new CustomEvent('editor-file-action',{detail:'refresh'}))");
    await glyph.until(`${rows}.filter(message => message.includes('U+')).length === 1 &&
      ${rows}.some(message => message.includes('U+20000'))`);
    console.log('ASCII spacing, layered bitmap coverage, glyph copying, wide scans and resource refresh passed in Electron.');
  }
  assert.deepEqual(uncaught, []);
  console.log('Electron smoke passed on ' + process.platform + '/' + process.arch + ': mod opened, portrait and glyphs drawn, ' +
    'nested glyph navigated to source, CodeMirror edited, cursor playback started, ID changes retained, ' +
    'native pointer selection across attributes and pages, formatting and undo, visual line breaks, portrait picker, CJK composition, two-language save and reopen, ' +
    'inline rename, reference updates across languages, rename undo/redo, Problems scopes, filters, resize, navigation, fixes, stale-result protection and report copying, ' +
    'light and dark themes, live theme geometry, JSON download and import, persisted appearance, unrelated bytes preserved, and external conflict rejected.');
} finally {
  try { await stop(); }
  finally { await rm(root, {recursive: true, force: true, maxRetries: 3}); }
}
