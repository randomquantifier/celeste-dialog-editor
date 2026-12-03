import {ChangeSet} from '@codemirror/state';
import {readLanguage} from '../core/dialogue.ts';
import {DialogueDocument, entryPattern} from '../core/document.ts';
import type {TextEdit} from '../core/document.ts';
import type {LanguageFiles} from '../shared.ts';

const metadata = new Set(['language', 'icon', 'order', 'font', 'split_regex', 'commas', 'periods', 'begin']);
const newline = /\r\n|\r|\n/g;

export function mapEntry(raw: string) {
  const offsets = [0];
  const breaks: {position: number; raw: string}[] = [];
  let start = 0;
  for (const match of raw.matchAll(newline)) {
    for (let i = start; i < match.index; i++) offsets.push(i + 1);
    breaks.push({position: offsets.length - 1, raw: match[0]});
    start = match.index + match[0].length;
    offsets.push(start);
  }
  for (let i = start; i < raw.length; i++) offsets.push(i + 1);
  const text = raw.replace(newline, '\n');
  return {
    text, offsets, breaks,
    editorOffset(rawOffset: number) {
      let low = 0, high = offsets.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        if (offsets[mid] <= rawOffset) low = mid;
        else high = mid;
      }
      return low;
    },
  };
}

export function validateNewId(id: string) {
  if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(id)) throw new Error('Use letters, digits and underscores. Start with a letter or underscore.');
  if (metadata.has(id.toLowerCase())) throw new Error('That dialogue ID already exists or is reserved.');
}

export class LanguageSession {
  document: DialogueDocument;
  saved: DialogueDocument;
  vanilla?: DialogueDocument;
  dependencies: DialogueDocument[] = [];
  resourceNotes: string[] = [];
  revision: string;
  structureVersion = 0;
  readonly ranges = new Map<string, {from: number; to: number}>();

  constructor(files: LanguageFiles) {
    this.document = this.saved = DialogueDocument.fromBytes(files.sourceId, files.bytes);
    this.replaceResources(files);
    this.revision = files.revision;
  }

  replaceResources(files: LanguageFiles) {
    this.vanilla = files.vanilla && DialogueDocument.fromBytes(files.vanillaId, files.vanilla);
    this.resourceNotes = [...(files.resourceNotes ?? [])];
    this.dependencies = (files.dependencies ?? []).flatMap(file => {
      try {return [DialogueDocument.fromBytes(file.sourceId, file.bytes)];}
      catch {this.resourceNotes.push('Cannot decode ' + file.sourceId); return [];}
    });
  }

  language(snapshot = this.document) {
    let base = this.vanilla && readLanguage(this.vanilla);
    let header = base;
    for (const dependency of this.dependencies) {
      base = readLanguage(dependency, base);
      if (!header && dependency.getEntry('LANGUAGE')) header = base;
    }
    const merged = readLanguage(snapshot, base);
    // Everest retains the established header when merging entries for an existing language.
    if (!header) return merged;
    const {id, face, size, split, commas, periods} = header;
    return {...merged, id, face, size, split, commas, periods};
  }

  get dirty() { return this.document.text !== this.saved.text; }

  entries() {
    return this.document.entries.filter(entry => !metadata.has(entry.id.toLowerCase()) && this.document.getEntry(entry.id) === entry);
  }

  entryDirty(id: string) {
    return this.document.entryText(id) !== this.saved.entryText(id) ||
      (this.ranges.has(id.toLowerCase()) && this.projection(id).raw !== this.saved.entryText(id));
  }

  projection(id: string) {
    const range = this.ranges.get(id.toLowerCase()) ?? this.document.getEntry(id)?.body;
    if (!range) throw new Error('Dialogue ID is no longer available.');
    const raw = this.document.text.slice(range.from, range.to);
    return {...mapEntry(raw), from: range.from, to: range.to, raw};
  }

  edit(id: string, edits: TextEdit[], expected: string) {
    // A header on a continuation line would create a second entry outside this editor buffer.
    if (expected.split('\n').slice(1).some(line => entryPattern.test(line.trim()))) {
      throw new Error('Use New ID to add a dialogue header.');
    }
    const end = this.projection(id);
    const fallback = this.document.text.match(newline)?.[0] ?? '\n';
    const changes = edits.map(edit => {
      const consumed = end.breaks.filter(line => line.position >= edit.from && line.position < edit.to);
      const nearby = end.breaks.find(line => line.position >= edit.from)?.raw ?? end.breaks.at(-1)?.raw ?? fallback;
      let index = 0;
      return {from: end.from + end.offsets[edit.from], to: end.from + end.offsets[edit.to],
        text: edit.text.replace(/\n/g, () => consumed[index++]?.raw ?? nearby)};
    });
    const document = this.document.editText(changes);
    const difference = document.text.length - this.document.text.length;
    const key = id.toLowerCase();
    for (const [other, span] of this.ranges) {
      if (other !== key && span.from >= end.to) {
        this.ranges.set(other, {from: span.from + difference, to: span.to + difference});
      }
    }
    this.ranges.set(key, {from: end.from, to: end.to + difference});
    this.document = document;
  }

  applyStructure(document: DialogueDocument, edits: readonly TextEdit[], rename?: {from: string; to: string}) {
    const changes = ChangeSet.of(edits.map(edit => ({from: edit.from, to: edit.to, insert: edit.text})), this.document.text.length);
    const previous = [...this.ranges];
    this.ranges.clear();
    for (const [key, range] of previous) {
      const next = key === rename?.from.toLowerCase() ? rename.to.toLowerCase() : key;
      this.ranges.set(next, {from: changes.mapPos(range.from, -1), to: changes.mapPos(range.to, 1)});
    }
    this.document = document;
    this.structureVersion++;
  }

  add(id: string) {
    validateNewId(id);
    if (this.document.getEntry(id)) throw new Error('That dialogue ID already exists or is reserved.');
    const text = this.document.text;
    const lineBreak = text.match(newline)?.[0] ?? '\n';
    const prefix = !text || /[\r\n]$/.test(text) ? '' : lineBreak;
    this.document = this.document.editText([{from: text.length, to: text.length, text: prefix + id + '=' + lineBreak}]);
  }

  markSaved(snapshot: DialogueDocument, revision: string) {
    this.saved = snapshot;
    this.revision = revision;
  }
}
