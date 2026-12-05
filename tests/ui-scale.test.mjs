import assert from 'node:assert/strict';
import test from 'node:test';
import {defaultUiScale, parseUiScale, stepUiScale, uiScales} from '../src/ui-scale.ts';
import {validatedShortcuts} from '../src/renderer/format.ts';

test('UI scale accepts the supported percentages and defaults to 100%', () => {
  for (const scale of uiScales) assert.equal(parseUiScale(scale), scale);
  for (const invalid of [undefined, null, '125', 0, 101, 201, {}]) {
    assert.equal(parseUiScale(invalid), defaultUiScale);
  }
});

test('UI scale shortcuts move through adjacent levels, stop at the ends, and reset', () => {
  for (const [index, scale] of uiScales.entries()) {
    assert.equal(stepUiScale(scale, 1), uiScales[index + 1] ?? scale);
    assert.equal(stepUiScale(scale, -1), uiScales[index - 1] ?? scale);
    assert.equal(stepUiScale(scale, 0), 100);
  }
});

test('Open and reset shortcuts are reserved without losing other saved bindings', () => {
  for (const key of ['Mod-o', 'Cmd-O', 'Ctrl-o', 'Mod-0', 'Cmd-0', 'Ctrl-0']) {
    assert.throws(() => validatedShortcuts({wave: key}), /reserved/);
    const restored = validatedShortcuts({wave: key, size: 'Mod-Alt-0'}, true);
    assert.equal(restored.wave, '');
    assert.equal(restored.size, 'Mod-Alt-0');
  }
  assert.equal(validatedShortcuts({wave: 'Mod-Shift-o'}).wave, 'Mod-Shift-o');
});
