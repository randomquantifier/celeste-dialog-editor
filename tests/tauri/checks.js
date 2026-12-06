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
  const spacingSetting = () => [...document.querySelectorAll('.settings label')].find(label =>
    label.textContent.includes('Warn about ASCII punctuation spacing'))?.querySelector('input');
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
      check($('select[aria-label="Reference language"]')?.value === 'English.txt' ||
        [...document.querySelectorAll('.settings select')].some(select => select.value === 'English.txt'),
      'Authored translation configuration persisted across WebView reload');
      await window.editor.setUiLanguage('zh-CN');
      window.__celesteFunctionalResult = {ok: true, phase: 'Explorer selection, deletion, undo and save, all diagnostics, and native AppKit shortcuts including Cmd+T'};
      return;
    }
    check(localStorage.getItem('celeste-functional-sentinel') === null, 'WebView storage leaked from another launch');
    localStorage.setItem('celeste-functional-sentinel', 'disposable');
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
    await until(() => $('.preview canvas')?.dataset.previewEntry === 'FIRST', 'First entry did not render');
    check(!$('#problems-panel') && $('.problems-toggle'), 'Problems must start collapsed');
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
    let reopened = false;
    window.editor.readLanguage = async (...args) => {
      const file = await readLanguage(...args);
      reopened = new TextDecoder('utf-16le').decode(file.bytes).includes(renamed + '=');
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
    await until(() => messages().length === 3 && messages().some(message => message.includes('Top, Middle, or Bottom')) &&
      messages().some(message => message.includes('integer spacing')) && messages().some(message => message.includes('does not take arguments')),
    'Only known vanilla command mistakes are reported');
    $('.problem-location').click();
    await until(() => selected() === '{anchor Sideways}', 'Command navigation selects exact authored text');
    const selection = view().state.selection.main;
    view().dispatch({changes: {from: selection.from, to: selection.to, insert: '{anchor middle}'}});
    await until(() => messages().length === 2, 'Command check tracks unsaved fixes');
    history('z');
    await until(() => messages().length === 3, 'Command check tracks undo');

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
    sessionStorage.setItem('verify-spacing-reload', '1');
    location.reload();
  } catch (error) {
    window.__celesteFunctionalResult = {ok: false, error: String(error) + '\n' + (error.stack ?? '')};
  }
})();
