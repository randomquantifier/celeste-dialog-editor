import {authoredDialogueLines, dialogueInsert, referenceTarget} from '../core/dialogue-syntax.ts';
import type {DialogueDocument, TextEdit} from '../core/document.ts';
import {validateNewId} from './session.ts';
import type {LanguageSession} from './session.ts';

export type RenameIds = {from: string; to: string};

export type RenameFile = {
  session: LanguageSession;
  document: DialogueDocument;
  key?: TextEdit;
  references: TextEdit[];
  ids?: RenameIds;
};

export type RenameChange = {
  session: LanguageSession;
  ids: RenameIds;
  before: DialogueDocument;
  after: DialogueDocument;
  forward: TextEdit[];
  backward: TextEdit[];
};

export function findReferences(session: LanguageSession, id: string, replacement: string): TextEdit[] {
  const key = id.toLowerCase();
  const references: TextEdit[] = [];
  for (const entry of session.entries()) {
    const body = session.projection(entry.id);
    for (const line of authoredDialogueLines(body.raw)) {
      for (const match of line.text.matchAll(dialogueInsert)) {
        const target = referenceTarget(match[0]);
        if (target?.toLowerCase() !== key) continue;
        const from = body.from + line.from + match.index + match[0].indexOf(target, 2);
        references.push({from, to: from + target.length, text: replacement});
      }
    }
  }
  return references;
}

export function planRename(sessions: ReadonlyMap<string, LanguageSession>, files: ReadonlySet<string>, ids: RenameIds): RenameFile[] {
  validateNewId(ids.to);
  return [...sessions].map(([file, session]) => {
    const document = session.document;
    const entry = files.has(file) && session.entries().find(entry => entry.id.toLowerCase() === ids.from.toLowerCase());
    const references = findReferences(session, ids.from, ids.to);
    if (!entry) return {session, document, references};
    if (document.entries.filter(candidate => candidate.id.toLowerCase() === ids.from.toLowerCase()).length !== 1)
      throw new Error('This file contains more than one entry with the old ID.');
    const collision = document.getEntry(ids.to);
    if (collision && collision !== entry) throw new Error('That dialogue ID already exists or is reserved.');
    return {session, document, references, ids: {from: entry.id, to: ids.to},
      key: {from: entry.key.from, to: entry.key.to, text: ids.to}};
  });
}

// Build every changed document before applying any of them.
export function buildRename(plan: RenameFile[], updateReferences: boolean): RenameChange[] {
  return plan.flatMap(({session, document, ids, key, references}) => {
    if (!key || !ids) return [];
    const forward = [key, ...(updateReferences ? references : [])].sort((a, b) => a.from - b.from);
    const after = document.editText(forward);
    if (after === document) return [];
    let offset = 0;
    const backward = forward.map(edit => {
      const from = edit.from + offset;
      offset += edit.text.length - (edit.to - edit.from);
      return {from, to: from + edit.text.length, text: document.text.slice(edit.from, edit.to)};
    });
    return [{session, ids, before: document, after, forward, backward}];
  });
}
