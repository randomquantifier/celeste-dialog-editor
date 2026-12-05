import assert from 'node:assert/strict';
import {test} from 'node:test';
import {colorFields, colorHex, parseColorFields} from '../src/renderer/color.ts';

test('HEX, RGB and HSL round-trip opaque colors', () => {
  for (const hex of ['#ffffff', '#000000', '#777777', '#ff8000', '#abcdef', '#00ffaa', '#2917b3']) {
    const color = parseColorFields('HEX', [hex]);
    for (const format of ['HEX', 'RGB', 'HSL']) {
      assert.equal(colorHex(parseColorFields(format, colorFields(format, color))), hex, format);
    }
  }
  assert.equal(colorHex(parseColorFields('HEX', [' AABBCC '])), '#aabbcc');
  assert.equal(colorHex(parseColorFields('HSL', ['360', '100%', '50.0%'])), '#ff0000');
});

test('color fields reject incomplete, out-of-range and alpha values', () => {
  for (const hex of ['', '#', '#abc', '#112233ff', '#zzffaa']) {
    assert.equal(parseColorFields('HEX', [hex]), undefined);
  }
  for (const fields of [['', '2', '3'], ['2.', '2', '3'], ['0x12', '2', '3'], ['256', '2', '3'], ['-1', '2', '3']]) {
    assert.equal(parseColorFields('RGB', fields), undefined);
  }
  for (const fields of [['.','50','50'], ['361','50','50'], ['180','50.','50'], ['0','100.1','50']]) {
    assert.equal(parseColorFields('HSL', fields), undefined);
  }
  assert.equal(parseColorFields('RGB', ['127', '127', '127'], 123).h, 123);
});
