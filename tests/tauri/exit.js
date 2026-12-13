// Runs only in the disposable WKWebView bundle, once per fresh process.
async function checkExit(scenario, view, nativeKey, until, check) {
  const [key, mode] = scenario.split('-');
  const editor = view();
  const saved = editor.state.doc.toString();
  editor.focus();
  let notified = false;
  if (mode === 'held' || mode === 'failed') {
    // Simulate the old notification bridge. Neither a hung nor a rejected
    // notification may prevent a live exit check or silently authorize it.
    window.editor.setDirty = () => {
      notified = true;
      if (mode === 'held') return new Promise(() => {});
      return Promise.reject(new Error('offline')).catch(() => {});
    };
  }
  const edit = () => editor.dispatch({changes: {from: 0, insert: 'draft'}});
  if (scenario === 'quit-immediate') {
    // Queue the edit and AppKit keystroke together, without a test polling interval between them.
    window.__editBeforeQuit = edit;
  } else if (mode !== 'clean') edit();
  if (mode === 'held' || mode === 'failed') check(notified, 'Dirty notification fault not exercised');
  if (mode === 'delayed') await new Promise(resolve => setTimeout(resolve, 750));
  if (mode === 'unknown') delete window.hasUnsavedChanges;
  nativeKey(key);
  // Clean and explicit discard cases must terminate the process normally.
  if (mode === 'clean' || mode === 'discard') return;
  await until(() => window.__exitSheet && window.__exitPending === false, 'Cancel the native confirmation');
  check(!document.body.inert && view().state.doc.toString() === 'draft' + saved, 'Draft lost during cancel');
  view().dispatch({changes: {from: 0, insert: '!'}});
  check(view().state.doc.toString() === '!draft' + saved, 'Cannot edit after cancel');
  window.__celesteFunctionalResult = {ok: true, phase: scenario + ' cancellation preserves editable draft'};
}
