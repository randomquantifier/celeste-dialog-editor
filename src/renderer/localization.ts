import {resolveEntry} from '../core/dialogue.ts';
import type {Language} from '../core/dialogue.ts';

export function preferredId(ids: readonly string[], current: string) {
  return ids.find(id => id.toLowerCase() === current.toLowerCase()) ?? ids[0] ?? '';
}

export function triggerSequence(source: string) {
  return [...source.matchAll(/\{\s*(silent_trigger|trigger)\s+(\d+)(?:\s+[^}]*)?\}/g)]
    .map(match => (match[1] === 'silent_trigger' ? 'silent ' : '') + Number(match[2]));
}

export function translationNotes(language: Language, other: Language, id: string, otherLabel: string) {
  const diagnostics = new Set<string>();
  const first = triggerSequence(resolveEntry(language, id, new Set()));
  const second = triggerSequence(resolveEntry(other, id, diagnostics));
  const notes = [...diagnostics].map(note => otherLabel + ' · ' + note);
  if (first.join(',') !== second.join(',')) {
    notes.push('Gameplay triggers differ · active: ' + (first.join(', ') || 'none') +
      ' · ' + otherLabel + ': ' + (second.join(', ') || 'none'));
  }
  return notes;
}
