import assert from 'node:assert/strict';
import {test} from 'node:test';
import {translate, translateDiagnostic, uiLanguage} from '../src/i18n.ts';

test('interface language falls back to English and localizes UI text without changing dialogue identifiers', () => {
  assert.equal(uiLanguage(undefined), 'en');
  assert.equal(uiLanguage('zh-CN'), 'zh-CN');
  assert.equal(uiLanguage('fr'), 'en');
  assert.equal(translate('zh-CN', 'Settings'), '设置');
  assert.equal(translate('en', 'Settings'), 'Settings');
  assert.equal(translate('zh-CN', 'Missing {name}', {name: 'Simplified Chinese'}), '缺少 Simplified Chinese 译文');
  assert.equal(translate('zh-CN', '{n} [MADELINE] {+INTRO}'), '{n} [MADELINE] {+INTRO}');
});

test('known diagnostics are localized while technical values and unfamiliar details stay intact', () => {
  const missing = 'English · Missing glyph U+6C49';
  assert.equal(translateDiagnostic('zh-CN', missing), 'English · 缺少字形 U+6C49');
  assert.equal(translateDiagnostic('en', missing), missing);
  assert.equal(translateDiagnostic('zh-CN', 'Unresolved or recursive insert: MOD_INTRO'), '无法解析或循环引用：MOD_INTRO');
  assert.equal(translateDiagnostic('zh-CN', 'ENOENT: /path/Dialog/English.txt'), 'ENOENT: /path/Dialog/English.txt');
});
