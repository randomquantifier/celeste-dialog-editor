// Injected only in disposable, hidden windows. DOM readiness excludes presentation.
async function backgroundProbe() {
  const $ = selector => document.querySelector(selector);
  const button = (selector, text) => [...document.querySelectorAll(selector)].find(item => item.textContent === text);
  const editor = () => $('.source-pane.active-pane .cm-content')?.cmTile?.root?.view;
  const ready = id => $('.preview canvas:not([hidden])')?.dataset.previewEntry === id &&
    $('.preview-stage').getAttribute('aria-busy') === 'false';
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Hidden WebViews can throttle timer polling to seconds. Observe the actual
  // editor/preview commit, including the entry ID, without waiting for a paint.
  function wait(test, label) {
    if (test()) return;
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(() => {
        if (test()) {
          observer.disconnect();
          clearTimeout(timeout);
          resolve();
        }
      });
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error('Waiting for ' + label + ' — ' + document.body.innerText.slice(0, 400)));
      }, 10000);
      observer.observe(document.body, {subtree: true, attributes: true, childList: true, characterData: true});
    });
  }

  if (!document.body) await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, {once: true}));
  await wait(() => editor() && ready('ENTRY_0'), 'initial preview');
  const timings = [];
  for (let round = 0; round < 3; round++) {
    await pause(250);
    const view = editor();
    const original = view.state.doc.toString();
    const dispatch = [], switching = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      view.dispatch({changes: {from: 2 + i, insert: 'x'}, userEvent: 'input.type'});
      dispatch.push(performance.now() - start);
      await pause(25);
    }
    if (view.state.doc.length !== original.length + dispatch.length) throw new Error('Lost Source edits');
    view.dispatch({changes: {from: 2, to: 2 + dispatch.length}});
    if (view.state.doc.toString() !== original) throw new Error('Failed to restore Source');
    await wait(() => $('.statusbar').textContent.includes('No unsaved changes'), 'clean draft');
    for (let i = 0; i < 12; i++) {
      const id = i % 2 ? 'ENTRY_0' : 'ENTRY_1';
      const row = $('[data-entry-id="' + id + '"]');
      const start = performance.now();
      row.click();
      // Preview schedules compilation on a timer. Keep a same-turn control
      // to identify throttling independently of compilation and layout.
      const timer = pause(0).then(() => performance.now() - start);
      await wait(() => $('.source-pane .panel-heading code')?.textContent === id + '=', id);
      const heading = performance.now() - start;
      await wait(() => ready(id), 'preview ' + id);
      switching.push({id, heading, preview: performance.now() - start, timer: await timer});
    }
    timings.push({dispatch, switching});
  }

  // Never retain decoded images just to count them. WKWebView decides when to collect.
  const decode = window.createImageBitmap.bind(window);
  let images = [], created = 0, cycleNumber = 0;
  function track(image) {
    created++;
    images.push({cycle: cycleNumber, ref: new WeakRef(image)});
  }
  const create = document.createElement.bind(document);
  document.createElement = (...args) => {
    const element = create(...args);
    if (element instanceof HTMLCanvasElement) track(element);
    return element;
  };
  window.createImageBitmap = async (...args) => {
    const bitmap = await decode(...args);
    track(bitmap);
    return bitmap;
  };
  function snapshot() {
    images = images.filter(({ref}) => ref.deref()?.width);
    const live = images.map(({ref}) => ref.deref());
    const pixels = list => list.reduce((sum, image) => sum + image.width * image.height, 0);
    return {created, live: live.length, pixels: pixels(live), oldestCycle: images[0]?.cycle,
      liveBitmaps: live.filter(image => image instanceof ImageBitmap).length,
      canvasPixels: pixels([...document.querySelectorAll('canvas')])};
  }
  async function switchProject(name, id) {
    $('.file-menu > summary').click();
    $('.recent-projects > summary').click();
    const recent = [...document.querySelectorAll('.recent-projects button')].find(item => item.title.endsWith(name));
    if (!recent) throw new Error('Missing recent project ' + name);
    recent.click();
    await wait(() => ready(id), name);
  }
  async function cycle() {
    cycleNumber++;
    await switchProject('Alternate', 'ALTERNATE');
    await switchProject('Review Mod', 'ENTRY_0');
    const before = created;
    window.dispatchEvent(new CustomEvent('editor-file-action', {detail: 'refresh'}));
    await wait(() => created > before && ready('ENTRY_0'), 'refresh with new images');
    button('.format-toolbar button', 'Reference').click();
    await wait(() => $('.reference-picker[open] .reference-result'), 'reference list');
    $('.reference-result').click();
    await wait(() => $('.reference-stage canvas:not([hidden])'), 'reference preview');
    $('.reference-picker [aria-label="Close picker"]').click();
    await wait(() => !$('.reference-picker'), 'picker teardown');
    await pause(150);
  }
  return {timings, cycle, snapshot};
}
