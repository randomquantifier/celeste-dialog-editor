import {translate, translateDiagnostic} from '../i18n.ts';
import type {MessageValues, UiLanguage} from '../i18n.ts';

let current: UiLanguage = 'en';

export function setInterfaceLanguage(language: UiLanguage) {
  current = language;
  document.documentElement.lang = language;
  document.title = t('Celeste Dialogue Editor');
}

export function interfaceLanguage() {return current;}

export function t(message: string, values?: MessageValues) {return translate(current, message, values);}

export function diagnostic(message: string) {return translateDiagnostic(current, message);}

export function commandLabel(label = '') {
  if (current === 'en') return label;
  const duration = /^([\d.+eE-]+) s$/.exec(label);
  if (duration) return t('{count} s', {count: duration[1]});
  const command = /^(Silent trigger|Trigger|Anchor|Savedata|Space|Left|Right|Portrait) (.+)$/.exec(label);
  return command ? t(command[1]) + ' ' + command[2] : t(label);
}
