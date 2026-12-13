// Evaluated by the feature-gated native test window.
(async () => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  async function until(predicate, message) {
    const deadline = performance.now() + 10000;
    while (performance.now() < deadline) {
      const result = predicate();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 45));
    }
    const filters = [...document.querySelectorAll('.problems-filters select')].map(element => element.value);
    throw new Error(message + '\n' + document.body.innerText.slice(0, 1400) + '\nFilters: ' + JSON.stringify(filters));
  }
  const $ = selector => document.querySelector(selector);
  const count = () => document.querySelectorAll('.problem-row').length;
  const view = () => $('.source-pane.active-pane .cm-content')?.cmTile?.root?.view;
  const focusState = editor => JSON.stringify({
    documentFocused: document.hasFocus(), contentActive: document.activeElement === editor.contentDOM,
    connected: editor.dom.isConnected, currentView: editor === view(), editorFocused: editor.hasFocus,
  });
  const select = (element, value) => {
    element.value = value;
    element.dispatchEvent(new Event('change', {bubbles: true}));
  };
  const type = (element, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', {bubbles: true}));
  };
  const templateButton = () => [...document.querySelectorAll('button')].find(button => button.textContent === 'ID Templates');
  const picker = () => $('.id-template-picker[open]');
  const templateField = label => [...picker().querySelectorAll('label')].find(item =>
    item.firstChild.textContent === label)?.querySelector('input, select');
  const templateAction = label => [...picker().querySelectorAll('button')].find(button => button.textContent === label);
  const history = key => {
    const event = new KeyboardEvent('keydown', {key, code: 'KeyZ', metaKey: true, shiftKey: key === 'Z',
      bubbles: true, cancelable: true});
    Object.defineProperty(event, 'keyCode', {value: 90});
    view().contentDOM.dispatchEvent(event);
  };
  const action = detail => window.dispatchEvent(new CustomEvent('editor-file-action', {detail}));
  const diagnosticSetting = text => [...document.querySelectorAll('.settings label')].find(label =>
    label.textContent.includes(text))?.querySelector('input');
  const spacingSetting = () => diagnosticSetting('Warn about ASCII punctuation spacing');
  const closeSettings = () => $('[aria-label="Close settings"]').click();
  const openFileMenu = () => {
    $('.file-menu').open = true;
    const summary = $('.file-menu > summary');
    summary.focus();
    return summary;
  };
  const fileKey = (target, key, options = {}) => target.dispatchEvent(new KeyboardEvent('keydown', {
    key, metaKey: key !== 'F5', bubbles: true, cancelable: true, ...options,
  }));
  const nativeKey = action => {
    check(!$('.file-menu').open, 'Native shortcut test requires the in-app File menu closed');
    window.__celesteFunctionalNativeKey = action;
  };
  async function nativeSettings(target, context, key = 'settings') {
    target?.focus();
    check(!target || document.activeElement === target, 'Focus did not reach ' + context);
    nativeKey(key);
    await until(spacingSetting, 'Native Cmd+, with focus in ' + context);
    closeSettings();
    await until(() => !$('.settings[open]'), 'Close Settings after ' + context);
  }
  async function nativeOpen(context) {
    const pickDirectory = window.editor.pickDirectory;
    let picks = 0;
    window.editor.pickDirectory = async () => {picks++;};
    try {
      nativeKey('open');
      await until(() => picks === 1, 'Native Cmd+O in ' + context);
      await new Promise(resolve => setTimeout(resolve, 150));
      check(picks === 1, 'Cmd+O must open exactly one picker in ' + context);
    } finally {
      window.editor.pickDirectory = pickDirectory;
    }
  }

  try {
    check(location.protocol === 'tauri:' && window.__TAURI_INTERNALS__, 'Expected a packaged Tauri WKWebView');
    if (sessionStorage.getItem('verify-spacing-reload')) {
      await until(view, 'Generated project reopened after WebView reload');
      action('settings');
      await until(() => spacingSetting()?.checked, 'ASCII setting persisted across WebView reload');
      check(diagnosticSetting('Warn about full-width punctuation').checked &&
        !diagnosticSetting('Warn about missing bitmap font glyphs').checked &&
        diagnosticSetting('Validate known vanilla dialogue commands').checked &&
        !diagnosticSetting('Check for duplicate dialogue IDs').checked,
      'Independent diagnostic settings survive reload');
      check($('select[aria-label="Reference language"]')?.value === 'English.txt' ||
        [...document.querySelectorAll('.settings select')].some(select => select.value === 'English.txt'),
      'Authored translation configuration persisted across WebView reload');
      await window.editor.setUiLanguage('zh-CN');
      window.__celesteFunctionalResult = {ok: true, phase: 'Explorer selection, deletion, undo and save, all diagnostics, and native AppKit shortcuts including Cmd+T'};
      return;
    }
    check(localStorage.getItem('celeste-functional-sentinel') === null, 'WebView storage leaked from another launch');
    localStorage.setItem('celeste-functional-sentinel', 'disposable');
    if (window.__celesteTestFontSources) {
      const fontSources = await until(() => window.editor?.fontSources, 'Native font sources bridge available');
      const presets = await fontSources.listPresets();
      const chinese = presets.find(preset => preset.id === 'simplified-chinese');
      check(presets.length === 4 && chinese?.status === 'downloadRequired' && chinese.version === '1.004',
        'The native preset registry sees an empty disposable font cache');
      for (const [id, version] of [['japanese', '2.004'], ['korean', '2.004'], ['russian', '2.000']]) {
        const preset = presets.find(preset => preset.id === id);
        check(preset?.status === 'downloadRequired' && preset.version === version,
          'The native preset registry exposes the verified ' + id + ' profile');
      }
      check(!presets.some(preset => preset.id === 'other'), 'Renogare is absent from the font picker');
      const rejected = await fontSources.startDownload('simplified-chinese').then(() => false,
        error => String(error).includes('disposable functional-test profile'));
      check(rejected && await fontSources.downloadStatus('simplified-chinese') === null,
        'The disposable app cannot start an external download');
      window.__celesteFunctionalResult = {ok: true, phase: 'font preset registry, disposable cache, and download isolation'};
      return;
    }
    if (window.__celesteTestFidelity) {
      const editor = await until(view, 'Open generated dialogue');
      const saved = editor.state.doc;
      await until(() => $('.cursor-button:enabled'), 'Initial preview ready');
      select($('.playback .speed'), '1.5');
      $('.static-control input').click();
      document.querySelectorAll('.segmented button')[1].click();
      async function applyWait() {
        const button = await until(() => $('button[aria-label="Edit .50 s"]'), 'Wait chip');
        button.click();
        const submit = await until(() => $('.widget-actions button[type=submit]'), 'Wait properties');
        submit.click();
        await until(() => !$('.widget-popover'), 'Close properties');
      }
      await applyWait();
      check(editor.state.doc === saved && !window.hasUnsavedChanges(), 'Apply changed a clean draft');
      await until(() => $('.preview .diagnostics')?.textContent.includes('Unresolved or recursive insert: second '),
        'Trailing padding is part of the game lookup key');
      $('.command-widget[title="{+ second }"] .command-menu').click();
      const applyReference = await until(() => $('.reference-picker[open] button[type=submit]:enabled'), 'Reference properties');
      applyReference.click();
      await until(() => !$('.reference-picker[open]'), 'Close reference picker');
      check(editor.state.doc === saved && !window.hasUnsavedChanges(), 'Reference picker normalized spacing or case');
      editor.dispatch({changes: {from: 5, insert: '!'}});
      const draft = editor.state.doc;
      await applyWait();
      check(editor.state.doc === draft && window.hasUnsavedChanges(), 'Apply changed a dirty draft');
      history('z');
      await until(() => editor.state.doc.eq(saved) && !window.hasUnsavedChanges(), 'One undo restores the saved source');
      history('Z');
      await until(() => editor.state.doc.eq(draft), 'Redo restores only the authored edit');
      await until(() => $('.cursor-button:enabled'), 'Preview reflects redo');
      $('.cursor-button').click();
      check($('.static-control input').checked && $('.playback .speed').value === '1.5' &&
        $('.playback button[title=Play]'), 'Static playback and speed survive editing and history');
      editor.focus();
      window.__celesteFunctionalResult = {ok: true, phase: 'source fidelity and history. Hidden focus ' + focusState(editor)};
      return;
    }
    if (window.__celesteTestFontGenerator) {
      const fonts = await until(() => window.editor?.fontSources, 'Font Generator bridge is ready');
      const nativeGenerate = fonts.generate;
      const nativeDiscard = fonts.discardGeneration;
      const nativePick = fonts.pickLocal;
      let fixture = await nativePick();
      fonts.pickLocal = async () => fixture = await nativePick();
      const presets = await fonts.listPresets();
      let downloads = 0, transfer = null, cached = false, holdNext, last, discarded = [], presetRequests = 0;
      fonts.listPresets = async () => presets.map(preset => cached && preset.id === 'simplified-chinese' ? {...preset, status: 'ready'} : preset);
      fonts.startDownload = async () => {downloads++; return transfer = {state: 'downloading', received: 3, total: 8};};
      fonts.downloadStatus = async () => transfer;
      fonts.cancelDownload = async () => transfer = {state: 'cancelled'};
      fonts.generate = async request => {
        const resume = holdNext;
        holdNext = undefined;
        if (request.outline.kind === 'preset') presetRequests++;
        // Keep production generation and stages. Substitute the test-owned outline for the controlled download.
        const id = await nativeGenerate(request.outline.kind === 'preset'
          ? {...request, outline: {kind: 'local', id: fixture.id, faceIndex: 0}} : request);
        last = {id, request};
        if (resume) await resume;
        return id;
      };
      fonts.discardGeneration = id => {discarded.push(id); return nativeDiscard(id);};
      const launch = () => [...document.querySelectorAll('#problems-panel button')].find(button => button.textContent === 'Font Generator');
      const modal = () => $('dialog.font-generator[open]');
      const field = label => [...modal().querySelectorAll('label')].find(element => element.firstChild?.textContent === label)
        ?.querySelector('select, input, textarea');
      const button = label => [...modal().querySelectorAll('button')].find(element => element.textContent === label);
      const glyphs = () => modal().querySelector('.font-character-summary code')?.textContent ?? '';
      const result = () => modal().querySelector('.font-result')?.textContent ?? '';
      const open = async () => { (await until(launch, 'Open Font Generator from Problems')).click(); await until(modal, 'Font Generator opened'); };
      const enter = (element, value) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(element, value);
        element.dispatchEvent(new Event('input', {bubbles: true}));
      };
      async function stageStandalone() {
        select(field('Mode'), 'standalone');
        button('Choose Outline Font…').click();
        await until(() => field('Collection Face')?.options.length === 2, 'Collection faces are listed from the local outline');
        select(field('Collection Face'), '1');
        type(field('Font Name'), 'Fixture New Font');
        type(field('Logical Font Size'), '48');
        select(field('Scope'), 'manual');
        enter(field('Characters'), 'A𠀀🙂');
        await until(() => !button('Generate').disabled, 'Standalone generation is ready');
        button('Generate').click();
        await until(() => result().includes('2 glyphs staged.') && result().includes('𠀀'), 'Selected collection face controls standalone glyph coverage');
      }
      if (typeof backgroundProbe === 'function') {
        const probe = await backgroundProbe();
        const cycles = [];
        for (let i = 0; i < 16; i++) {
          await probe.cycle();
          $('#problems-panel') || $('button[aria-controls="problems-panel"]').click();
          await open();
          await stageStandalone();
          await until(() => modal().querySelector('.font-stage-preview canvas:not([hidden])'), 'Rendered staged glyphs');
          const id = last.id;
          modal().querySelector('[aria-label="Close"]').click();
          await until(() => discarded.includes(id) && !modal(), 'Stage discarded');
          check(await fonts.generationStatus(id) === null, 'Closed stage no longer registered');
          delete window.__hostKiB;
          window.__celesteFunctionalNativeKey = 'host-rss';
          await until(() => window.__hostKiB, 'Host RSS');
          cycles.push({hostKiB: window.__hostKiB, ...probe.snapshot()});
        }
        window.__celesteFunctionalResult = {ok: true, phase: 'background probe', metrics: {timings: probe.timings, cycles}};
        return;
      }
      await until(() => $('select[aria-label="Dialogue language"] option[value="Generator.txt"]'), 'Generated project opened');
      select($('select[aria-label="Dialogue language"]'), 'Generator.txt');
      const editor = await until(() => view()?.state.doc.toString().includes('{+INSERT}') && view(), 'Fixture first entry opened');
      editor.dispatch({changes: {from: editor.state.doc.length, insert: 'T'}});
      $('#problems-panel') || $('button[aria-controls="problems-panel"]').click();
      await open();
      check(field('Scope').value === 'language', 'Every opening defaults to Current Language File');
      await until(() => field('Font').value === 'simplified-chinese', 'Effective FNT selects Simplified Chinese');
      check([...field('Font').options].map(option => option.value).join(',') === 'simplified-chinese,japanese,korean,russian,custom',
        'The selector has four Noto presets and Custom Font');
      await until(() => glyphs().includes('T') && glyphs().includes('B') && glyphs().includes('𠀀'), 'Scan includes unsaved text and inserted dialogue');
      check(!/[AV:]/.test(glyphs()), 'Mounted coverage and recognized emoji are excluded');
      select(field('Scope'), 'entry');
      await until(() => !glyphs().includes('B') && glyphs().includes('T') && glyphs().includes('𠀀'), 'Current Entry scans only this entry and its inserts');
      select(field('Scope'), 'language');
      await until(() => glyphs().includes('B'), 'Language scan restored');
      check(downloads === 0 && button('Generate').disabled, 'Opening does not start a download');
      button('Download font').click();
      await until(() => modal().querySelector('progress')?.value === 3, 'Controlled download progress appears');
      button('Cancel download').click();
      await until(() => button('Retry download') && !button('Retry download').disabled, 'Cancelled download can be retried');
      button('Retry download').click();
      await until(() => downloads === 2 && button('Cancel download'), 'Explicit retry starts the transfer');
      cached = true;
      transfer = {state: 'ready'};
      await until(() => !button('Generate').disabled && modal().textContent.includes('Ready offline'), 'Verified cache enables generation');
      button('Generate').click();
      await until(() => result().includes('2 glyphs staged.') && result().includes('Unsupported by this outline'), 'Supplement reports staged and unsupported characters');
      check(presetRequests === 1 && last.request.characters.includes('B'), 'Preset request includes the deduplicated scan');
      const supplement = new TextDecoder().decode(await fonts.readStagedAsset(last.id, 'Dialog/Fonts/chinese.fnt'));
      check(supplement.includes('lineHeight="64" base="51"') && supplement.includes('id="131072"') && supplement.includes('id="84"') && !supplement.includes('id="86"'),
        'Native stage preserves target metrics and skips existing glyphs');
      const pageName = (await fonts.generationStatus(last.id)).pages[0];
      const page = await fonts.readStagedAsset(last.id, 'Dialog/Fonts/' + pageName);
      check(page.slice(0, 8).join(',') === '137,80,78,71,13,10,26,10' && supplement.includes('file="' + pageName + '"'),
        'Staged PNG page is readable at the path recorded in the descriptor');
      const bitmap = await until(() => modal().querySelector('.font-stage-preview canvas:not([hidden])'), 'Staged bitmap preview renders');
      check(/A/.test(bitmap.getAttribute('aria-label')) && /T/.test(bitmap.getAttribute('aria-label')) &&
        bitmap.getContext('2d').getImageData(0, 0, bitmap.width, bitmap.height).data.some((alpha, index) => index % 4 === 3 && alpha),
      'Actual glyph bitmaps combine the existing and staged font');
      button('Export ZIP').click();
      await until(() => modal().textContent.includes('Font ZIP exported.'), 'ZIP export succeeds without writing to the mod');
      button('Export ZIP').click();
      await until(() => modal().textContent.includes('A file already exists at the ZIP destination.'), 'ZIP export refuses to overwrite');

      select(field('Scope'), 'manual');
      const manual = field('Characters');
      enter(manual, 'To');
      await until(() => !button('Generate').disabled, 'Manual input is ready');
      let release;
      holdNext = new Promise(resolve => {release = resolve;});
      last = undefined;
      button('Generate').click();
      await until(() => last && button('Cancel Generation'), 'Controlled generation is pending');
      const stale = last.id;
      enter(manual, 'W');
      await until(() => glyphs() === 'W' && button('Generate'), 'Manual input invalidates a pending result');
      release();
      await until(() => discarded.includes(stale), 'Late native stage was discarded');
      check(!result(), 'The stale stage is never shown');
      holdNext = new Promise(resolve => {release = resolve;});
      last = undefined;
      button('Generate').click();
      await until(() => last && button('Cancel Generation'), 'Generation can be cancelled');
      const cancelled = last.id;
      button('Cancel Generation').click();
      release();
      await until(() => discarded.includes(cancelled) && modal().textContent.includes('Font generation cancelled.'), 'Cancellation discards the native stage');
      modal().querySelector('[aria-label="Close"]').click();
      await open();
      await until(() => field('Font').value === 'simplified-chinese' && modal().textContent.includes('Ready offline'), 'Cached font is reused on reopening');
      check(field('Scope').value === 'language' && downloads === 2, 'Scope resets while the cache is preserved');

      await stageStandalone();
      check(last.request.mode.kind === 'standalone' && last.request.outline.faceIndex === 1, 'Standalone request carries the selected face');
      const staged = await fonts.generationStatus(last.id);
      const newFont = new TextDecoder().decode(await fonts.readStagedAsset(last.id, staged.virtualPath));
      check(newFont.includes('face="Fixture New Font" size="48"') && !newFont.includes('id="131072"'), 'Standalone FNT carries the new face and size');
      modal().querySelector('[aria-label="Close"]').click();
      const missingInProblems = code => [...document.querySelectorAll('.problem-row')].some(row => row.textContent.includes(code));
      const missingInPreview = code => [...document.querySelectorAll('.preview .diagnostics li')].some(note => note.textContent.includes(code));
      await until(() => missingInProblems('U+0054') && missingInPreview('U+0054'), 'Problems and Preview show the unsaved missing T');
      async function stageManual(text) {
        await open();
        select(field('Scope'), 'manual');
        enter(field('Characters'), text);
        await until(() => !button('Generate').disabled, 'Manual install candidate is ready');
        button('Generate').click();
        await until(() => result().includes('1 glyphs staged.'), 'One glyph staged for adding');
        button('Add to Current Mod').click();
        await until(() => button('Confirm Add'), 'Add requires a separate confirmation');
      }
      await stageManual('T');
      check(modal().textContent.includes('Add a font descriptor'), 'Review identifies a new descriptor');
      button('Cancel').click();
      await until(() => !button('Confirm Add') && button('Export ZIP'), 'Cancellation returns to export choices');
      button('Add to Current Mod').click();
      await until(() => modal().textContent.includes('Add a font descriptor') && button('Confirm Add'), 'Cancelled review made no mod changes');
      button('Confirm Add').click();
      await until(() => !modal() && !missingInProblems('U+0054') && !missingInPreview('U+0054') &&
        missingInProblems('U+20000') && missingInPreview('U+20000'),
      'Add refreshes the actual Preview and Problems while leaving the other missing glyph');
      check(view().state.doc.toString().endsWith('T'), 'Refresh preserves unsaved dialogue');
      await stageManual('𠀀');
      check(modal().textContent.includes('keep its glyphs and atlas pages'), 'Second review identifies a merge');
      button('Confirm Add').click();
      await until(() => !modal() && !missingInProblems('U+20000') && !missingInPreview('U+20000') &&
        !missingInProblems('U+0054') && $('.preview canvas')?.dataset.previewEntry === 'FIRST',
      'Merging the second glyph refreshes both views and preserves the first');
      action('settings');
      const appLanguage = await until(() => $('#app-language'), 'Open language settings');
      select(appLanguage, 'zh-CN');
      await until(() => document.documentElement.lang === 'zh-CN', 'Switch to Simplified Chinese');
      appLanguage.closest('dialog').querySelector('.dialog-title button').click();
      const localizedLauncher = await until(() => [...document.querySelectorAll('#problems-panel button')]
        .find(button => button.textContent === '字体生成器'), 'Localized Font Generator action');
      localizedLauncher.click();
      await until(() => modal() && field('生成范围')?.value === 'language', 'Localized generator uses 生成范围 and defaults to language scope');
      check(!modal().textContent.includes('命名范围'), 'Naming scope terminology stays out of the generator');
      window.__celesteFunctionalResult = {ok: true, phase: 'Font Generator staging, bitmap Preview, ZIP, confirmed add and merge, draft retention, and refreshed missing glyphs'};
      return;
    }
    if (window.__celesteTestEmpty) {
      await until(spacingSetting, 'Fresh workspace opens initial settings');
      nativeKey('escape');
      await until(() => !$('.settings[open]'), 'Native Escape closes initial settings');
      check(!view(), 'Expected a workspace without a project');
      templateButton().click();
      await until(picker, 'Open templates without a project');
      select(templateField('Naming'), 'custom');
      type(templateField('Project prefix'), 'Fixture');
      type(templateField('Scope'), 'mapper');
      type(templateField('Local ID'), 'intro');
      await until(() => templateField('Generated ID').value === 'Fixture_mapper_intro', 'Manual custom ID without a project');
      check(templateAction('Use ID').disabled, 'Use ID requires an active dialogue file');
      let copied;
      // Exercise the copy action without mutating the user's system pasteboard.
      Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async id => {copied = id;}}});
      templateAction('Copy ID').click();
      await until(() => copied === 'Fixture_mapper_intro', 'Copy ID sends the generated ID to the clipboard API');
      templateAction('Cancel').click();
      await until(() => !picker(), 'Close templates');

      await nativeOpen('the initial workspace');
      await nativeSettings(null, 'the initial workspace');
      window.__celesteFunctionalResult = {ok: true, phase: 'AppKit key events in the initial workspace without a project or menu interaction'};
      return;
    }
    await until(view, 'Generated project did not open');
    if (window.__celesteTestFontLab) {
      const canvas = () => $('.preview canvas');
      const openFont = async (language, id) => {
        select($('select[aria-label="Dialogue language"]'), language + '.txt');
        const entry = await until(() => $('[data-entry-id="' + id + '"]'), 'Open generated bitmap font');
        entry.click();
        await until(() => canvas()?.dataset.previewEntry === id, 'Preview draws ' + id);
      };
      function clickRightmostInk() {
        const image = canvas(), {width, height} = image;
        const bytes = image.getContext('2d').getImageData(0, 0, width, height).data;
        const rect = image.getBoundingClientRect();
        for (let x = width - 1; x >= 0; x--) {
          for (let y = 64; y < 336; y++) {
            const i = (y * width + x) * 4;
            if (bytes[i] > 170 && bytes[i] === bytes[i + 1] && bytes[i] === bytes[i + 2] && bytes[i + 3]) {
              image.dispatchEvent(new MouseEvent('click', {bubbles: true,
                clientX: rect.left + (x + 0.5) * rect.width / width,
                clientY: rect.top + (y + 0.5) * rect.height / height}));
              return;
            }
          }
        }
        throw new Error('Generated bitmap font drew no ink');
      }
      const selected = () => {
        const source = view();
        const {from, to} = source.state.selection.main;
        return source.state.sliceDoc(from, to);
      };
      const coverageUnknown = () => $('.problems-note')?.textContent.includes('coverage unavailable');
      await openFont('Font Lab', 'LAB_EFFECT');
      $('.problems-toggle').click();
      await until(() => count() === 0 && !coverageUnknown() &&
        !$('.preview .diagnostics')?.textContent.includes('Missing glyph'), 'Both successive supplements supply their glyphs');
      clickRightmostInk();
      await until(() => selected() === '🙂', 'The second supplement draws a whole selectable glyph at effect size');
      await openFont('Font Lab', 'LAB_MISSING');
      await until(() => count() === 1 && $('.problem-message')?.textContent.includes('U+10FFFD') &&
        $('.preview .diagnostics li')?.textContent.includes('U+10FFFD'), 'Preview and Problems report the unsupported scalar');
      await openFont('Font Lab Standalone', 'LAB_STANDALONE');
      await until(() => count() === 0 && !coverageUnknown() &&
        !$('.preview .diagnostics')?.textContent.includes('Missing glyph'), 'Standalone OTC face renders');
      clickRightmostInk();
      await until(() => selected() === '🙂', 'Selected collection face paints its supplementary glyph');
      window.__celesteFunctionalResult = {ok: true, phase: 'generated AngelCode base, successive bitmap supplements, and standalone OTC face'};
      return;
    }
    if (window.__celesteTestFonts) {
      const canvas = () => $('.preview canvas');
      const language = () => $('select[aria-label="Dialogue language"]');
      const switchFont = async (name, id) => {
        select(language(), name + '.txt');
        const entry = await until(() => $('[data-entry-id="' + id + '"]'), 'Open font fixture ' + name);
        entry.click();
      };
      const missing = () => [...document.querySelectorAll('.problem-message')].map(item => item.textContent);
      const inkBounds = () => {
        const {width, height} = canvas();
        const pixels = canvas().getContext('2d').getImageData(0, 0, width, height).data;
        const bounds = [];
        let glyph;
        for (let x = 0; x < width; x++) {
          let top = Infinity, bottom = -Infinity;
          for (let y = 64; y < 336; y++) {
            const i = (y * width + x) * 4;
            if (pixels[i] > 170 && pixels[i] === pixels[i + 1] && pixels[i] === pixels[i + 2] && pixels[i + 3]) {
              top = Math.min(top, y);
              bottom = y;
            }
          }
          if (!Number.isFinite(top)) {
            glyph = undefined;
          } else if (!glyph) {
            glyph = {left: x, right: x, top, bottom};
            bounds.push(glyph);
          } else {
            glyph.right = x;
            glyph.top = Math.min(glyph.top, top);
            glyph.bottom = Math.max(glyph.bottom, bottom);
          }
        }
        return bounds;
      };
      $('.problems-toggle').click();
      await switchFont('Font Check', 'FONT_CHECK');
      await until(() => canvas()?.dataset.previewEntry === 'FONT_CHECK', 'Authored custom face renders');
      await until(() => missing().length === 1 && missing()[0].includes('U+0044') &&
        $('.preview .diagnostics li')?.textContent.includes('U+0044'), 'Preview and Problems agree that the alternate-path glyph is missing');

      const starts = inkBounds().map(glyph => glyph.left);
      check(starts.length === 5 && starts.slice(1).every((x, i) => x - starts[i] === 24),
        'Expected ink from all five winning bitmap glyphs and the dependency advance for A. Starts: ' + starts);

      for (const [name, error] of [['Missing', 'Bitmap page missing'], ['Corrupt', 'Cannot load bitmap page'],
        ['Bounds', 'out of bounds']]) {
        await switchFont(name, 'FONT_' + name.toUpperCase());
        await until(() => $('.preview-empty')?.textContent.includes(error) &&
          $('.preview-empty')?.textContent.includes(name + '.png') &&
          $('.problems-note')?.textContent.includes('Bitmap font coverage unavailable'),
        'Preview and Problems reject the ' + name.toLowerCase() + ' page');
        check(missing().length === 0, 'Invalid pages must leave coverage unknown');
      }
      await switchFont('Font Check', 'FONT_CHECK');
      await until(() => canvas()?.dataset.previewEntry === 'FONT_CHECK' && missing()[0]?.includes('U+0044'),
        'A broken face leaves the valid face usable');

      await switchFont('Unicode Check', 'UNICODE_CHECK');
      await until(() => canvas()?.dataset.previewEntry === 'UNICODE_CHECK' &&
        missing().length === 1 && missing()[0].includes('U+20BB7'), 'Authored fractional font and one missing code point');
      const notes = [...document.querySelectorAll('.preview .diagnostics li')].filter(note => note.textContent.includes('Missing glyph'));
      check(notes.length === 1 && notes[0].textContent.includes('U+20BB7'), 'Preview and Problems agree on supplementary coverage');
      const expectedInk = (requested, effectBucket, effectWidth, effectDy) => {
        const ink = inkBounds();
        const scale = requested / 64, effectScale = requested * 1.5 / effectBucket;
        // The 64px layout bucket gives advances 36, 44 and 20×1.5. Its
        // line height determines both the baseline and the 1.5× line box.
        const left = (1800 - 110) / 2, top = 200 - 64 * 1.5 / 2;
        const geometry = [[left, top + 15 * scale, 8 * scale], [left + 36 + 2 * scale, top + 20 * scale, 12 * scale],
          [left + 80 + (effectBucket === 64 ? 2 : 3) * effectScale, top + effectDy * effectScale, effectWidth * effectScale]];
        check(ink.length === 3 && ink.every((glyph, i) => {
          const [x, y, width] = geometry[i];
          return Math.abs(glyph.left - x) <= 1 && Math.abs(glyph.top - y) <= 1 &&
            Math.abs(glyph.right - glyph.left + 1 - width) <= 2;
        }), 'Unexpected bitmap geometry at ' + requested + ': ' + JSON.stringify({ink, geometry}));
        return ink;
      };
      const [, glyph] = expectedInk(40.5, 64, 6, 25);
      await until(() => $('.preview-stage').getAttribute('aria-busy') === 'false' && canvas().getBoundingClientRect().height > 0,
        'Unicode preview has settled and its canvas has a pointer target');
      const rect = canvas().getBoundingClientRect();
      canvas().dispatchEvent(new MouseEvent('click', {bubbles: true,
        clientX: Math.round(rect.left + rect.width * (glyph.left + glyph.right + 1) / (2 * canvas().width)),
        clientY: Math.round(rect.top + rect.height * (glyph.top + glyph.bottom + 1) / (2 * canvas().height))}));
      await until(() => {
        const source = view(), {from, to} = source.state.selection.main;
        return to - from === 2 && source.state.sliceDoc(from, to) === '𠀀';
      }, 'Clicking the rendered glyph selects both UTF-16 code units ' + JSON.stringify({rect, glyph, selection: view().state.selection.main}));

      document.querySelectorAll('.segmented button')[1].click();
      const visual = await until(() => $('.visual-pane .cm-content')?.cmTile?.root?.view, 'Open supplementary text in Visual Mode');
      const at = visual.state.doc.toString().lastIndexOf('𠀀');
      visual.focus();
      try {
        await until(() => visual.hasFocus, 'Focus the Visual editor for page synchronization');
      } catch (error) {
        throw new Error('Unicode focus ' + focusState(visual) + '\n' + error.message);
      }
      const unicodeFocus = focusState(visual);
      const selectionType = visual.state.selection.constructor;
      // The zero-width page header shares the glyph's UTF-16 offset. Use the
      // forward caret association that a move into the new page supplies.
      visual.dispatch({selection: selectionType.create([selectionType.cursor(at, 1)])});
      await until(() => $('.preview .panel-meta').textContent.endsWith('2 / 2'),
        'Visual caret opens the page starting with the glyph at ' + at + ' (' + visual.state.selection.main.head +
        ', association ' + visual.state.selection.main.assoc + ')');
      const next = visual.moveByChar(visual.state.selection.main, true);
      check(next.head === at + 2, 'A Visual caret step must cross the entire supplementary glyph');
      visual.dispatch({selection: selectionType.create([next])});
      check($('.preview .panel-meta').textContent.endsWith('2 / 2'), 'Caret stays on the same preview page after the glyph');

      visual.dispatch({selection: selectionType.create([selectionType.cursor(at, -1)])});
      await until(() => $('.preview .panel-meta').textContent.endsWith('1 / 2'), 'Backward caret stays on the first card');
      $('.cursor-button').click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      check($('.preview .panel-meta').textContent.endsWith('1 / 2') &&
        visual.state.selection.main.head === at && visual.state.selection.main.assoc < 0,
      'From cursor preserves backward affinity and the visible page');

      await switchFont('Unicode Inherited', 'UNICODE_INHERITED');
      await until(() => canvas()?.dataset.previewEntry === 'UNICODE_INHERITED' && missing().length === 0,
        'Authored font size overrides a dependency text header');
      expectedInk(48.5, 96, 14, 4);
      const sized = await until(() => $('.visual-pane .cm-content')?.cmTile?.root?.view, 'Visual size editor');
      const body = sized.state.doc.toString();
      const scaledAt = body.indexOf('𐀀');
      sized.dispatch({selection: {anchor: scaledAt, head: scaledAt + 2}});
      const multiplier = await until(() => $('.attribute-size input'), 'Size attribute multiplier');
      check(multiplier.value === '1.5', 'Read custom multiplier');
      multiplier.value = '2';
      multiplier.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
      await until(() => sized.state.doc.toString().includes('{^ 2}𐀀{/^}'), 'Size edit preserves the scalar');
      history('z');
      await until(() => sized.state.doc.toString() === body, 'Undo size edit');
      history('Z');
      await until(() => sized.state.doc.toString().includes('{^ 2}'), 'Redo size edit');
      $('.save-button').click();
      await until(() => !$('.save-button:enabled'), 'Save size edit');
      await switchFont('Effects Check', 'EFFECTS_CHECK');
      await until(() => canvas()?.dataset.previewEntry === 'EFFECTS_CHECK' && missing().length === 1 &&
        missing()[0].includes('Case glyph unavailable for “A”'), 'Only the unavailable case alternate is reported');
      // K has one equal-width alternative. T is centered by its advance and adds its own x offset.
      const originalLeft = (1800 - 54) / 2;
      const ink = inkBounds();
      check(ink.length === 2 && Math.abs(ink[0].left - (originalLeft - 3)) <= 1 &&
        Math.abs(ink[1].left - (originalLeft + 30)) <= 1, 'Draw the shifted T and the authored A');
      $('.problem-location').click();
      await until(() => {
        const editor = view(), selection = editor.state.selection.main;
        return editor.state.sliceDoc(selection.from, selection.to) === 'A';
      }, 'Missing replacement navigation selects the authored scalar');
      const editor = view(), original = editor.state.doc.toString(), k = original.indexOf('K');
      editor.dispatch({selection: {anchor: k, head: k + 1}});
      const pool = await until(() => $('.attribute-obfuscate button[aria-pressed]'), 'Compact obfuscation pool control');
      check($('.attribute-obfuscate input').value === '0' && $('.attribute-caseshift'), 'Both overlapping attributes remain editable');
      pool.click();
      const full = original.replace('obfuscated 0}', 'obfuscated 0 full}');
      await until(() => editor.state.doc.toString() === full, 'Change just the pool');
      history('z');
      await until(() => editor.state.doc.toString() === original, 'Undo restores exact authored text');
      history('Z');
      await until(() => editor.state.doc.toString() === full, 'Redo changes the pool');
      $('.save-button').click();
      await until(() => $('.statusbar').textContent.includes('No unsaved changes'), 'Save authored effect commands');
      action('reload');
      await until(() => view() !== editor && view()?.state.doc.toString() === full, 'Reopen saved effects from disk');
      const effectsView = view();
      effectsView.focus();
      // Exercise the mounted attribute controls and CodeMirror history, including
      // a reversed selection and a supplementary character inside another effect.
      for (const [label, open, reset, resume = open] of [
        ['Wave', '{~}', '{/~}'], ['Shake', '{*}', '{/*}'], ['Impact', '{!}', '{/!}'],
        ['Large', '{^ 2}', '{/^}'], ['Text speed', '{>> 2}', '{>>}'],
        ['Color', '{#red}', '{#}', '{# ff0000}'], ['Obfuscate', '{femto_obfuscated 40 full}', '{/femto_obfuscated}'],
        ['Case shift', '{femto_caseshift}', '{/femto_caseshift}'],
      ]) {
        const other = label === 'Wave' ? '*' : '~';
        const wrap = text => '{.50}{' + other + '}' + open + 'A' + text + 'B' + reset + '{/' + other + '}{future tag}';
        const body = wrap('𠀀');
        const from = body.indexOf('𠀀');
        const oldBar = $('.attribute-bar.active');
        effectsView.dispatch({changes: {from: 0, to: effectsView.state.doc.length, insert: body},
          selection: {anchor: from + 2, head: from}});
        const remove = await until(() => $('.attribute-bar.active') !== oldBar &&
          $('.attribute-bar.active button[aria-label="Remove ' + label + '"]'),
          'Attribute control for ' + label);
        remove.click();
        check(effectsView.state.doc.toString() === wrap(reset + '𠀀' + resume), label + ' removal escaped selection');
        const {anchor, head} = effectsView.state.selection.main;
        check(anchor === head + 2 && effectsView.state.sliceDoc(head, anchor) === '𠀀', label + ' lost reverse selection');
        history('z');
        check(effectsView.state.doc.toString() === body, label + ' must undo in one step');
      }
      window.__celesteFunctionalResult = {ok: true, phase: 'bitmap buckets, supplementary selection, size editing, Femto pixels and fallback, Problems navigation, effect history, reopen and all eight Visual selection scopes. Unicode focus ' + unicodeFocus};
      return;
    }
    await until(() => $('.preview canvas')?.dataset.previewEntry === 'FIRST', 'First entry did not render');
    check(!$('#problems-panel') && $('.problems-toggle'), 'Problems must start collapsed');
    if (window.__celesteTestExit) {
      await checkExit(window.__celesteTestExit, view, nativeKey, until, check);
      return;
    }
    if (window.__celesteTestRestart) {
      check(document.documentElement.lang === 'zh-CN', 'Disposable locale preference did not persist');
      check(view().state.doc.toString() === '[MADELINE left normal]Hello, friend!{break}Again?',
        'Saved bytes did not reopen in the generated mod');
      window.__celesteFunctionalResult = {ok: true, phase: 'reopen and disposable WebView storage'};
      return;
    }

    const keyTrace = [];
    window.addEventListener('keydown', event => {
      setTimeout(() => keyTrace.push([event.key, event.metaKey, event.isTrusted, event.defaultPrevented]), 0);
    }, true);
    window.addEventListener('editor-file-action', event => keyTrace.push(['menu', event.detail]));
    try {await nativeSettings(view().contentDOM, 'Source Mode just after launch');}
    catch (error) {throw new Error(String(error) + '\nKeyboard trace: ' + JSON.stringify(keyTrace));}
    view().focus();
    await nativeOpen('Source Mode with the menus closed');
    await nativeSettings($('.entry.selected'), 'the dialogue explorer');

    const recent = (await window.editor.preferences()).recent[0];
    let escapeError = '';
    try { await window.editor.openProject({...recent, mod: recent.mod + '/..'}, {}); }
    catch (error) { escapeError = error.message; }
    check(escapeError.includes('only opens its generated project'), 'Native test build admitted an out-of-fixture project');
    // An edit made while the directory picker is pending still requires discard consent.
    {
      const bridge = window.editor;
      const {pickDirectory, confirmDiscard, openProject} = bridge;
      let finishPick, attempted = false, prompted = false;
      try {
        bridge.pickDirectory = () => new Promise(resolve => {finishPick = resolve;});
        bridge.confirmDiscard = async () => {prompted = true; return false;};
        bridge.openProject = async () => {attempted = true; throw new Error('Unexpected project replacement');};
        action('open');
        await until(() => finishPick, 'Wait for picker');
        view().dispatch({changes: {from: 0, insert: '!'}});
        await until(() => $('.statusbar').textContent.includes('1 unsaved file'), 'Edit during picker');
        finishPick(recent.mod + '-other');
        await until(() => !$('.toolbar-actions select').disabled, 'Picker settles');
        check(prompted && !attempted && view().state.doc.toString().startsWith('!'), 'Opening another project must protect edits made during the picker');
        view().dispatch({changes: {from: 0, to: 1}});

        // Simulate a slow project open, using only the permitted fixture for native I/O.
        let finishOpen;
        bridge.pickDirectory = async () => recent.mod + '-other';
        bridge.openProject = (paths, context) => paths.mod === recent.mod ? openProject(paths, context)
          : new Promise(resolve => {finishOpen = () => resolve(openProject(recent, context));});
        action('open');
        await until(() => finishOpen, 'Wait for project discovery');
        view().dispatch({changes: {from: 0, insert: '!'}});
        finishOpen();
        await until(() => !$('.toolbar-actions select').disabled && view(), 'Finish project discovery');
        check(view().state.doc.toString().startsWith('!'), 'Project discovery must preserve newer edits');
        view().dispatch({changes: {from: 0, to: 1}});
      } finally {
        Object.assign(bridge, {pickDirectory, confirmDiscard, openProject});
      }
    }
    // Both panes can request the same unloaded language before either read completes.
    {
      const [first, second] = document.querySelectorAll('.toolbar-actions select');
      const read = window.editor.readLanguage;
      let release;
      window.editor.readLanguage = (...args) => new Promise(resolve => {
        release = async () => resolve(await read(...args));
      });
      select(second, 'French.txt');
      await until(() => release, 'Hold second language read');
      window.editor.readLanguage = read;
      select(first, 'French.txt');
      await until(() => view()?.state.doc.toString() === 'Bonjour, ami.', 'First pane loads French');
      view().dispatch({changes: {from: 0, insert: '!'}});
      await until(() => $('.save-button:enabled'), 'French draft created');
      await release();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      check(view()?.state.doc.toString() === '!Bonjour, ami.', 'Late second-pane read must not replace the French draft or steal focus');
      view().dispatch({changes: {from: 0, to: 1}});
      select(first, 'English.txt');
      await until(() => view()?.state.doc.toString().includes('Hello，friend'), 'Restore English');
    }
    await until(() => document.querySelectorAll('.punctuation-warning').length === 3, 'Live punctuation decorations');
    $('.problems-toggle').click();
    await until(() => count() === 3, 'Current Entry warnings');
    const divider = $('.problems-resize');
    await nativeSettings(divider, 'the Problems panel');
    const height = Number(divider.getAttribute('aria-valuenow'));
    divider.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowUp', bubbles: true}));
    await until(() => Number(divider.getAttribute('aria-valuenow')) > height, 'Resize Problems by keyboard');
    const [scope, rule, language, severity] = document.querySelectorAll('.problems-filters select');
    select(rule, 'full-width-punctuation');
    select(language, 'French.txt');
    await until(() => count() === 0, 'Language filter');
    select(language, '');
    select(severity, 'error');
    await until(() => count() === 0, 'Severity filter');
    select(severity, '');
    await until(() => count() === 3, 'Clear filters');
    $('.problem-location').click();
    const selected = () => view().state.sliceDoc(view().state.selection.main.from, view().state.selection.main.to);
    await until(() => selected() === '，', 'Source navigation');
    $('.problem-row .button').click();
    await until(() => view().state.doc.toString().includes('Hello, friend'), 'Spacing-aware panel fix');
    history('z');
    await until(() => view().state.doc.toString().includes('Hello，friend'), 'Undo panel fix');
    history('Z');
    await until(() => view().state.doc.toString().includes('Hello, friend'), 'Redo panel fix');
    document.querySelectorAll('.segmented button')[1].click();
    await until(() => $('.visual-pane'), 'Visual Mode');
    select(document.querySelectorAll('.toolbar-actions select')[1], 'French.txt');
    await until(() => document.querySelectorAll('.visual-pane').length === 2, 'Bilingual layout');
    const visualEditors = document.querySelectorAll('.visual-pane .cm-content');
    check(visualEditors.length === 2, 'Expected two editable bilingual Visual panes');
    for (const editor of visualEditors) {
      await nativeSettings(editor, 'a bilingual Visual editor');
    }
    $('.problem-location').click();
    await until(() => selected() === '！' && document.querySelectorAll('.visual-pane').length === 2, 'Bilingual Visual navigation');

    select(scope, 'language');
    await until(() => count() === 3 && !$('.problems-note[role=status]'), 'Current Language scan includes the draft');
    select(scope, 'mod');
    await until(() => count() === 3 && !$('.problems-note[role=status]'), 'Entire Mod scan');
    $('.problems-toggle').click();
    await until(() => !$('#problems-panel'), 'Collapse Problems');
    $('.problems-toggle').click();
    await until(() => count() === 3 && $('.problems-filters select').value === 'mod', 'Reopen retains completed results');

    let report = '';
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText(text) {
      report = text;
      return Promise.reject(new Error('Exercise the selection fallback without changing the system clipboard'));
    }}});
    $('.problems-heading button').click();
    await until(() => report.includes('SECOND') && $('.problems-note textarea') === document.activeElement, 'Report clipboard fallback');
    delete navigator.clipboard;
    $('.punctuation-actions button:not(:disabled)').click();
    await until(() => view().state.doc.toString() === '[MADELINE left normal]Hello, friend!{break}Again?', 'Visual Fix All');
    view().focus();
    nativeKey('save');
    await until(() => $('.statusbar').textContent.includes('No unsaved changes'), 'Save generated dialogue');
    $('[data-entry-id="SECOND"]').click();
    await until(() => view()?.state.doc.toString() === 'Untouched，entry.', 'Second generated entry');
    select($('.problems-filters select'), 'entry');
    const ruleFilter = () => $('[aria-label="Filter by diagnostic rule"]');
    await until(() => $('.problems-filters select').value === 'entry' && count() === 1, 'Return to Current Entry');
    select(ruleFilter(), '');
    const beforeGlyphs = view().state.doc.toString();
    view().dispatch({changes: {from: 0, to: beforeGlyphs.length, insert: 'Hi,friend ☃𐀀☂☂𠀀 :fixture:'}});
    const messages = () => [...document.querySelectorAll('.problem-message')].map(element => element.textContent);
    await until(() => messages().length === 2 && messages()[0].includes('U+2602') && messages()[0].includes('2 occurrences') &&
      messages()[1].includes('U+20000'), 'Grouped glyph coverage and opt-in spacing');
    $('.problem-row:nth-child(2) .problem-location').click();
    await until(() => selected() === '𠀀' && document.querySelectorAll('.visual-pane').length === 2,
      'Full supplementary character selected in bilingual Visual Mode');
    fileKey(openFileMenu(), ',');
    await until(() => $('.settings[open]'), 'Diagnostics settings');
    check(!spacingSetting().checked, 'ASCII spacing must default to disabled');
    spacingSetting().click();
    closeSettings();
    await until(() => messages().some(message => message.includes('Missing space after')), 'ASCII rule enabled');
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText(text) {
      copied = text;
      return Promise.reject(new Error('Exercise glyph list fallback'));
    }}});
    $('[aria-label="Problems"] .problems-heading button:nth-of-type(2)').click();
    await until(() => copied === '☂𠀀' && document.activeElement.getAttribute('aria-label') === 'Missing characters',
      'Whole code points copied once each');
    delete navigator.clipboard;
    [...document.querySelectorAll('.problem-row .button')].find(button => button.textContent === 'Fix spacing').click();
    await until(() => view().state.doc.toString().startsWith('Hi, friend '), 'ASCII spacing quick fix');
    view().focus();
    history('z');
    await until(() => view().state.doc.toString().startsWith('Hi,friend '), 'Undo ASCII spacing quick fix');
    history('Z');
    await until(() => view().state.doc.toString().startsWith('Hi, friend '), 'Redo ASCII spacing quick fix');
    history('z');
    await until(() => view().state.doc.toString().startsWith('Hi,friend '), 'Undo redone ASCII spacing quick fix');
    view().focus();
    history('z');
    await until(() => view().state.doc.toString() === beforeGlyphs, 'Restore unsaved glyph test entry');

    const scopeFilter = () => $('[aria-label="Scan scope"]');
    select(ruleFilter(), 'ascii-punctuation-spacing');
    const primary = $('[data-entry-id="SPACING"]');
    primary.click();
    await until(() => messages().length === 4 && document.querySelectorAll('.visual-pane').length === 2, 'Authored ASCII in bilingual Visual');
    document.querySelectorAll('.segmented button')[0].click();
    await until(() => document.querySelectorAll('.visual-pane').length === 0 && messages().length === 4, 'Authored ASCII in bilingual Source');
    select(scopeFilter(), 'language');
    await until(() => messages().length === 4 && scopeFilter().value === 'language', 'Authored ASCII in Current Language');
    select(scopeFilter(), 'mod');
    await until(() => messages().length === 4 && scopeFilter().value === 'mod', 'Authored ASCII in Entire Mod');
    action('settings');
    await until(spacingSetting, 'Reopen Settings');
    spacingSetting().click();
    closeSettings();
    await until(() => messages().length === 0, 'Disabling ASCII invalidates a completed scan');
    action('settings');
    await until(spacingSetting, 'Reopen Settings after disabling');
    spacingSetting().click();
    closeSettings();
    await until(() => messages().length === 4, 'Re-enabling ASCII refreshes the selected scan');
    select(ruleFilter(), 'full-width-punctuation');
    await until(() => $('#problems-panel').textContent.includes('hidden by filters'), 'Filtered findings remain discoverable');
    [...document.querySelectorAll('.problems-note button')].find(button => button.textContent === 'Clear filters').click();
    await until(() => messages().filter(message => /space after|space before/.test(message)).length === 4, 'Clear filters reveals ASCII findings');

    const nativePick = window.editor.pickDirectory;
    let picks = 0;
    window.editor.pickDirectory = async () => {picks++;};
    const menu = openFileMenu();
    fileKey(menu, 'o', {repeat: true});
    check(picks === 0 && $('.file-menu').open, 'Held Open key must not invoke the action');
    fileKey(menu, 'o');
    await until(() => picks === 1 && !$('.file-menu').open, 'Open shortcut invokes the shared handler once');
    await new Promise(resolve => setTimeout(resolve, 50));
    check(picks === 1, 'One Open shortcut must produce exactly one directory picker');
    window.editor.pickDirectory = nativePick;
    view().focus();
    action('settings');
    await until(spacingSetting, 'Simulated native menu dispatch reaches Settings with the editor focused');
    check(fileKey($('.settings input'), 's'), 'Save shortcut leaves modal input handling alone');
    closeSettings();

    const authored = view().state.doc.toString();
    view().dispatch({changes: {from: authored.length, insert: ' Temporary'}});
    await until(() => $('.save-button:enabled'), 'Save All is available for the dirty fixture');
    $('.entry.selected').focus();
    nativeKey('save-all');
    await until(() => $('.statusbar').textContent.includes('Saved English.txt') &&
      $('.statusbar').textContent.includes('No unsaved changes'), 'Save All shortcut saves authored changes');
    view().dispatch({changes: {from: authored.length, to: view().state.doc.length}});
    await until(() => $('.save-button:enabled'), 'Save is available after restoring the fixture');
    scopeFilter().focus();
    nativeKey('save');
    await until(() => $('.statusbar').textContent.includes('No unsaved changes'), 'Save shortcut restores authored fixture');
    let reloads = 0;
    let readProject;
    const readLanguage = window.editor.readLanguage;
    window.editor.readLanguage = (...args) => {reloads++; readProject = args[0]; return readLanguage(...args);};
    nativeKey('reload');
    await until(() => reloads === 1 && !$('.toolbar-actions select').disabled, 'Native F5 reloads the active language once');
    window.editor.readLanguage = readLanguage;
    await nativeSettings($('.entry.selected'), 'the explorer through the native File menu', 'menu:settings');

    const openEntry = id => $(`[data-entry-id="${id}" i]`).click();
    const row = id => $(`[data-entry-id="${id}" i]`);
    const clickRow = (id, options = {}) => row(id).dispatchEvent(new MouseEvent('click', {bubbles: true, ...options}));
    const contextRow = id => row(id).dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
    const menuAction = name => [...document.querySelectorAll('.entry-context-menu button')].find(button => button.textContent === name);
    const deleteButton = name => [...document.querySelectorAll('.delete-entries button')].find(button => button.textContent === name);
    const newIdField = () => $('.new-entry input');
    const dirty = () => $('.statusbar').textContent.includes('1 unsaved file');
    async function checkRecovery(renamed, originalId) {
      const bridge = window.editor;
      const confirm = bridge.confirmDiscard;
      const save = bridge.saveLanguage;
      const busy = () => $('.toolbar-actions select').disabled;
      const editor = view();
      check(editor.state.doc.length === 0, 'Recovery fixture must be an empty saved ID');
      try {
        bridge.readLanguage = async () => {throw new Error('Fixture read failure');};
        action('reload');
        await until(() => $('.statusbar').textContent.includes('Fixture read failure') && !busy(), 'Failed reload settles');
        check(view() === editor && !dirty(), 'Failed reload keeps the saved entry');
        action('undo');
        await until(() => row(originalId) && dirty(), 'Undo rename after failed reload');
        action('redo');
        await until(() => row(renamed) && !dirty(), 'Redo rename after failed reload');

        let release;
        bridge.readLanguage = (...args) => new Promise(resolve => {
          release = () => resolve(readLanguage(...args));
        });
        action('reload');
        await until(() => release && busy(), 'Pause reload before replacing the session');
        view().dispatch({changes: {from: 0, insert: 'draft'}});
        await until(dirty, 'Editing remains possible during reload');
        release();
        await until(() => !busy(), 'Finish delayed reload');
        check(view().state.doc.toString() === 'draft' && dirty(), 'Reload preserves a newer edit');
        await until(() => dirty() && window.hasUnsavedChanges(), 'Exit check sees the draft');
        let cancelled = false;
        bridge.confirmDiscard = async () => {cancelled = true; return false;};
        bridge.readLanguage = readLanguage;
        action('reload');
        await until(() => cancelled && !busy(), 'Cancel reload');
        check(view().state.doc.toString() === 'draft' && dirty(), 'Cancelled reload keeps draft');

        bridge.saveLanguage = async () => {throw new Error('Fixture write failure');};
        action('save-all');
        await until(() => $('.statusbar').textContent.includes('Fixture write failure') && $('.save-button:enabled'),
          'Failed Save All makes the dirty file retryable');
        check(view().state.doc.toString() === 'draft' && window.hasUnsavedChanges(), 'Failed save preserves the draft');

        // Hold the replacement resources after native project publication, then return to saved text.
        release = undefined;
        const gate = new Promise(resolve => {release = resolve;});
        let refreshing = false;
        bridge.readLanguage = async (...args) => {
          refreshing = true;
          await gate;
          return readLanguage(...args);
        };
        action('refresh');
        await until(() => refreshing && busy(), 'Hold resource refresh');
        view().dispatch({changes: {from: 0, to: 5}});
        await until(() => !dirty(), 'Return to saved text during refresh');
        release();
        await until(() => !busy(), 'Finish resource refresh');
        await until(() => window.hasUnsavedChanges() === false, 'Exit check sees clean document after refresh');
      } finally {
        bridge.readLanguage = readLanguage;
        bridge.confirmDiscard = confirm;
        bridge.saveLanguage = save;
      }
    }
    const typeId = value => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(newIdField(), value);
      newIdField().dispatchEvent(new Event('input', {bubbles: true}));
    };
    view().focus();
    nativeKey('new-id');
    await until(() => newIdField() && document.activeElement === newIdField(), 'Native Cmd+T opens and focuses New ID with File menus closed');
    typeId('EXP_CANCELLED');
    row('FIRST').focus();
    nativeKey('new-id');
    await until(() => document.activeElement === newIdField() && newIdField().value === 'EXP_CANCELLED', 'Cmd+T refocuses the existing input');
    nativeKey('escape');
    await until(() => !newIdField() && !dirty() && !row('EXP_CANCELLED'), 'Escape cancels without editing');
    nativeKey('new-id');
    await until(() => newIdField()?.value === '', 'Cancel clears the draft input');
    [...document.querySelectorAll('.new-entry button')].find(button => button.textContent === 'Cancel').click();
    await until(() => !newIdField() && !dirty(), 'Visible Cancel leaves the document untouched');
    openEntry('FIRST');
    templateButton().click();
    await until(picker, 'Open templates in the standalone submission project');
    select(templateField('Workflow'), '1');
    await until(() => templateField('Map SID'), 'Submission SID input');
    check([...picker().querySelectorAll('datalist option')].some(option => option.value === '2021FixtureCollab/1-Spring/Entry'),
      'Map path suggestion works without Collab registration');
    type(templateField('Map SID'), '2021FixtureCollab/1-Spring/Entry');
    select(templateField('Template'), '1');
    const generated = '2021FixtureCollab_1_Spring_Entry_collabcredits';
    await until(() => templateField('Generated ID').value === generated, 'Changing templates preserves the map SID');
    templateAction('Cancel').click();
    await until(() => !picker(), 'Close the picker without losing its state');
    templateButton().click();
    await until(() => picker() && templateField('Generated ID').value === generated, 'Reopen with the previous workflow, template, and SID');
    templateAction('Use ID').click();
    await until(() => newIdField()?.value === generated && document.activeElement === newIdField(), 'Use ID fills and focuses New ID');
    check(!row(generated) && !dirty(), 'Use ID waits for confirmation');
    nativeKey('enter');
    await until(() => row(generated) && dirty() && !newIdField(), 'Create digit-leading ID');
    nativeKey('new-id');
    await until(newIdField, 'Open New ID to check case-insensitive duplicates');
    typeId(generated.toUpperCase());
    nativeKey('enter');
    await until(() => $('.statusbar').textContent.includes('already exists'), 'Reject the duplicate digit-leading ID');
    nativeKey('escape');
    await until(() => !newIdField(), 'Dismiss the duplicate draft');
    contextRow(generated);
    await until(() => menuAction('Rename'), 'Open rename for the digit-leading ID');
    menuAction('Rename').click();
    const rename = await until(() => $('.entry-rename input'), 'Rename form');
    const renamed = '2021FixtureCollab_renamed';
    type(rename, renamed);
    rename.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
    await until(() => row(renamed) && !row(generated), 'Rename to another digit-leading ID');
    nativeKey('save');
    await until(() => !dirty(), 'Save the renamed fixture entry');
    await checkRecovery(renamed, generated);
    // Refresh remounts Problems. Restore the scope used by the deletion checks.
    select(scopeFilter(), 'mod');
    await until(() => scopeFilter().value === 'mod', 'Restore entire mod scan after refresh');
    let reopened = false;
    window.editor.readLanguage = async (...args) => {
      const file = await readLanguage(...args);
      // The concurrent mod scan also reads unopened languages.
      if (args[1] === 'English.txt') {
        readProject = args[0];
        reopened = new TextDecoder('utf-16le').decode(file.bytes).includes(renamed + '=');
      }
      return file;
    };
    nativeKey('reload');
    await until(() => reopened && row(renamed) && !$('.toolbar-actions select').disabled, 'Reopen the saved digit-leading ID');
    window.editor.readLanguage = readLanguage;
    contextRow(renamed);
    await until(() => menuAction('Rename') && menuAction('Delete'), 'Single ID context actions');
    menuAction('Delete').click();
    await until(() => deleteButton('Delete') && $('.delete-entries').textContent.includes('1 authored entry from English'), 'Confirm active-language deletion');
    deleteButton('Cancel').click();
    check(row(renamed) && !dirty(), 'Cancel leaves the ID and saved state unchanged');
    contextRow(renamed);
    await until(() => menuAction('Delete'), 'Open single-ID context menu again');
    menuAction('Delete').click();
    await until(() => deleteButton('Delete'), 'Show single deletion confirmation');
    deleteButton('Delete').click();
    await until(() => !row(renamed) && dirty(), 'Single deletion is unsaved and selects a neighbor');
    const onDisk = async () => new TextDecoder('utf-16le').decode((await window.editor.readLanguage(readProject, 'English.txt')).bytes);
    check((await onDisk()).includes(renamed + '='), 'Deleting did not write to disk');
    nativeKey('save');
    await until(() => !dirty(), 'Save the deletion explicitly');
    check(!(await onDisk()).includes(renamed + '='), 'Saved deletion reopens from disk');

    openEntry('FIRST');
    await until(() => row('FIRST').classList.contains('selected'), 'Anchor the modifier selection at FIRST');
    clickRow('SECOND', {metaKey: true});
    await until(() => row('SECOND').getAttribute('aria-pressed') === 'true', 'Cmd-click selects an additional ID');
    check(row('FIRST').classList.contains('selected') && !row('SECOND').classList.contains('selected'), 'The active entry is distinct from selection');
    clickRow('SECOND', {metaKey: true});
    await until(() => row('SECOND').getAttribute('aria-pressed') === 'false', 'Cmd-click toggles an ID off');
    clickRow('SPACING', {shiftKey: true});
    await until(() => row('SPACING').getAttribute('aria-pressed') === 'true', 'Shift-click selects a range');
    const search = $('[aria-label="Search dialogue IDs"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'SPACING');
    search.dispatchEvent(new Event('input', {bubbles: true}));
    await until(() => !row('FIRST') && row('SPACING').getAttribute('aria-pressed') === 'false', 'Filtering clears explicit selection');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, '');
    search.dispatchEvent(new Event('input', {bubbles: true}));
    await until(() => row('FIRST'), 'Clear search');
    clickRow('SPACING', {shiftKey: true});
    await until(() => row('SECOND').getAttribute('aria-pressed') === 'true', 'Wait for the selected range');
    contextRow('SECOND');
    await until(() => menuAction('Delete') && !menuAction('Rename') && $('.entry-context-menu').textContent.includes('3 IDs selected'), 'Right-click preserves a selected range');
    contextRow('NUMBERS');
    await until(() => menuAction('Rename') && row('NUMBERS').getAttribute('aria-pressed') === 'true', 'Right-click on an unselected ID replaces the range');
    contextRow('DUP');
    await until(() => row('DUP').classList.contains('selected') && menuAction('Delete'), 'Duplicate context menu');
    menuAction('Delete').click();
    await until(() => $('.statusbar').textContent.includes('Resolve duplicate definitions') && !$('.delete-entries'), 'Duplicates are blocked before confirmation');
    select(ruleFilter(), 'full-width-punctuation');
    await until(() => messages().length === 1 && messages()[0].includes('Full-width punctuation'), 'Problems contains the warning in SECOND');
    openEntry('FIRST');
    await until(() => row('FIRST').classList.contains('selected'), 'Anchor the deletion range at FIRST');
    clickRow('SPACING', {shiftKey: true});
    await until(() => row('SECOND').getAttribute('aria-pressed') === 'true', 'Select the batch before opening its context menu');
    contextRow('SECOND');
    await until(() => $('.entry-context-menu')?.textContent.includes('3 IDs selected'), 'Select the bilingual batch');
    menuAction('Delete').click();
    await until(() => deleteButton('Delete') && $('.delete-entries').textContent.includes('3 authored entries from English'), 'Confirm active language and batch size');
    deleteButton('Delete').click();
    await until(() => !row('SECOND') && !row('SPACING') && row('FIRST') && dirty(), 'Batch removes only English definitions');
    await until(() => messages().length === 0, 'Deletion invalidates Problems');
    action('undo');
    await until(() => row('SECOND') && row('SPACING') && !dirty(), 'One explorer undo restores the batch and clean state');
    await until(() => messages().length === 1, 'Undo restores Problems findings');
    action('redo');
    await until(() => !row('SECOND') && !row('SPACING') && dirty(), 'One explorer redo removes the batch');
    await until(() => messages().length === 0, 'Redo removes Problems findings');
    action('undo');
    await until(() => row('SECOND') && row('SPACING') && !dirty(), 'Restore original fixtures before the diagnostics checks');
    select(scopeFilter(), 'entry');
    select(ruleFilter(), 'command-validation');
    openEntry('COMMAND_CASE');
    await until(() => messages().length === 5 && messages().some(message => message.includes('obfuscation value')) && messages().some(message => message.includes('text scale')) && messages().some(message => message.includes('Top, Middle, or Bottom')) &&
      messages().some(message => message.includes('integer spacing')) && messages().some(message => message.includes('does not take arguments')),
    'Known command mistakes are reported at their source spans');
    $('.problem-location').click();
    await until(() => selected() === '{anchor Sideways}', 'Command navigation selects exact authored text');
    const selection = view().state.selection.main;
    view().dispatch({changes: {from: selection.from, to: selection.to, insert: '{anchor middle}'}});
    await until(() => messages().length === 4, 'Command check tracks unsaved fixes');
    history('z');
    await until(() => messages().length === 5, 'Command check tracks undo');

    select(ruleFilter(), 'duplicate-dialogue-id');
    select(scopeFilter(), 'mod');
    await until(() => messages().length === 1 && messages()[0].includes('2 definitions'), 'One collision within one authored language file');
    const beforeDefinition = view().state.doc.toString();
    $('.problem-location').click();
    await until(() => $('.definition-dialog[open] textarea')?.value === 'DUP=Shadowed text', 'Shadowed definition opens as the original source');
    check($('.definition-dialog textarea').readOnly && $('.definition-dialog').textContent.includes('File line 7'),
      'Shadowed definition is read-only with a file location');
    $('[aria-label="Close definition"]').click();
    check(view().state.doc.toString() === beforeDefinition, 'Read-only navigation preserves current editor body');
    document.querySelectorAll('.segmented button')[1].click();
    await until(() => document.querySelectorAll('.visual-pane').length === 2, 'Bilingual Visual before navigating the active duplicate');
    select($('[aria-label="Conflicting definitions"]'), '1');
    await until(() => view().state.doc.toString() === 'Active text' && document.querySelectorAll('.visual-pane').length === 2,
      'Active duplicate navigates to the existing bilingual Visual editor');

    action('settings');
    const translationToggle = () => [...document.querySelectorAll('.settings label')].find(label =>
      label.textContent.includes('Check authored translation entries'))?.querySelector('input');
    await until(translationToggle, 'Translation settings');
    check(!translationToggle().checked, 'Translation checks are opt-in');
    translationToggle().click();
    const referenceSelect = () => [...document.querySelectorAll('.settings label')].find(label =>
      label.textContent.startsWith('Reference language'))?.querySelector('select');
    await until(referenceSelect, 'Choose reference language');
    select(referenceSelect(), 'English.txt');
    const frenchTarget = () => [...document.querySelectorAll('.settings fieldset label')].find(label =>
      label.textContent.trim() === 'French')?.querySelector('input');
    await until(frenchTarget, 'Choose target language');
    frenchTarget().click();
    closeSettings();
    select(ruleFilter(), 'missing-translation');
    const addresses = () => [...document.querySelectorAll('.problem-address')].map(element => element.textContent);
    await until(() => addresses().length === 6 && addresses().some(address => address.includes('INHERITED')), 'Entire Mod includes inherited-only translation');
    check(addresses().every(address => address.startsWith('French · ')) &&
      addresses().every(address => !/BLANK|SAME|OVERRIDE| dUp /.test(address)), 'Only selected target and missing authored IDs');
    select(scopeFilter(), 'language');
    await until(() => addresses().length === 6 && scopeFilter().value === 'language', 'Current Language translation coverage');
    select(scopeFilter(), 'entry');
    openEntry('REF_ONLY');
    await until(() => addresses().length === 1 && addresses()[0].includes('REF_ONLY'), 'Current Entry translation coverage');
    $('.problem-row .button').click();
    await until(() => messages().length === 0 && $('.source-pane.active-pane .panel-heading code')?.textContent === 'REF_ONLY=' &&
      $('.statusbar').textContent.includes('1 unsaved file') && document.querySelectorAll('.visual-pane').length === 2,
    'Creating a target entry uses the unsaved bilingual session and immediately updates coverage');
    action('settings');
    await until(spacingSetting, 'Edit independent diagnostics before reload');
    diagnosticSetting('Warn about missing bitmap font glyphs').click();
    diagnosticSetting('Check for duplicate dialogue IDs').click();
    await until(() => localStorage.getItem('check-missing-glyphs') === 'off' &&
      localStorage.getItem('check-duplicate-ids') === 'off', 'Existing diagnostic preference keys');
    sessionStorage.setItem('verify-spacing-reload', '1');
    location.reload();
  } catch (error) {
    window.__celesteFunctionalResult = {ok: false, error: String(error) + '\n' + (error.stack ?? '')};
  }
})();
