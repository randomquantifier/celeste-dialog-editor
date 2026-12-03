import assert from 'node:assert/strict';
import {test} from 'node:test';
import {builtinThemes, defaultAppearance, parseAppearance, parseTheme, selectedTheme, serializeTheme} from '../src/theme.ts';

test('theme JSON round trips the palette, controls and appearance sizes', () => {
  assert.deepEqual(builtinThemes.map(({theme}) => theme.name), ['Xtra Dark', 'Xtra Light']);
  assert.equal(builtinThemes[0].theme.colors.selection, '#7f929f');
  for (const {theme} of builtinThemes) assert.deepEqual(parseTheme(JSON.parse(serializeTheme(theme))), theme);
  const theme = parseTheme({name: 'Soft custom', bg: '#EAE9E6', accent: '#5277AA', sizes: {pageGap: 24}});
  assert.equal(theme.scheme, 'light');
  assert.equal(theme.colors.accent, '#5277aa');
  assert.equal(theme.colors.panel, '#f2f2f4');
  assert.equal(theme.sizes.pageGap, 24);
  assert.equal(theme.sizes.editorFont, 14);
});

test('invalid theme inputs stay out of CSS and malformed presets stay out of preferences', () => {
  assert.throws(() => parseTheme({name: 'X', bg: '#000000', accent: 'url(file:///example)'}), /six-digit/);
  assert.throws(() => parseTheme({name: 'X', bg: '#000000', sizes: {pagePadding: -100}}), /Page padding/);
  assert.throws(() => parseTheme({name: 'X', bg: '#000000', version: 2}), /version/);
  assert.deepEqual(parseAppearance({selected: 'missing', presets: [{id: 'graphite', theme: null}]}),
    {...defaultAppearance, draft: undefined});
  const id = 'custom-12345678-1234-1234-1234-123456789abc';
  const theme = parseTheme({name: 'Custom', bg: '#202022'});
  const appearance = parseAppearance({selected: id, presets: [{id, theme}], draft: {...theme, sizes: {uiFont: 15}}});
  assert.deepEqual(selectedTheme(appearance), theme);
  assert.equal(appearance.draft.sizes.uiFont, 15);
});
