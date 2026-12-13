import {ChangeSet} from '@codemirror/state';
import {recordTiming} from '../core/performance.ts';
import {readLanguage} from '../core/dialogue.ts';
import type {LanguageHeader} from '../core/dialogue.ts';
import {isDialogueMetadata, newDialogueIdPattern} from '../core/dialogue-syntax.ts';
import {DialogueDocument, entryPattern} from '../core/document.ts';
import type {Entry, TextEdit} from '../core/document.ts';
import type {LanguageFiles} from '../shared.ts';

export type ReferenceEntry = {id: string; sourceId: string; label: string};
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
  if (!newDialogueIdPattern.test(id)) throw new Error('Use letters, digits and underscores.');
  if (isDialogueMetadata(id)) throw new Error('That dialogue ID already exists or is reserved.');
}

export class LanguageSession {
  document: DialogueDocument;
  saved: DialogueDocument;
  vanilla?: DialogueDocument;
  dependencies: DialogueDocument[] = [];
  resourceNotes: string[] = [];
  private baseLanguage?: ReturnType<typeof readLanguage>;
  private headerOptions: {header?: LanguageHeader; preserve?: boolean} = {};
  private languages = new WeakMap<DialogueDocument, ReturnType<typeof readLanguage>>();
  private readonly listeners = new Set<(editedId?: string) => void>();
  subscribe = (listener: (editedId?: string) => void) => {
    this.listeners.add(listener);
    return () => {this.listeners.delete(listener);};
  };
  snapshot = () => this.document;

  private updateDocument(document: DialogueDocument, editedId?: string) {
    if (this.document === document) return;
    this.document = document;
    for (const notify of this.listeners) notify(editedId);
  }

  private lastProjection?: {document: DialogueDocument; key: string; value: ReturnType<typeof mapEntry> & {from: number; to: number; raw: string}};
  private ids?: readonly string[];
  private sortable?: string[];
  private dirtyEntries = new Map<string, boolean>();
  private referenceLists = new WeakMap<ReturnType<typeof readLanguage>['definitions'], {label: string; entries: ReferenceEntry[]}>();
  private referenceLabels = new Map<string, string>();
  revision: string;
  resourceRevision?: string;
  structureVersion = 0;
  readonly ranges = new Map<string, {from: number; to: number}>();

  constructor(files: LanguageFiles) {
    this.document = this.saved = DialogueDocument.fromBytes(files.sourceId, files.bytes);
    this.replaceResources(files);
    this.revision = files.revision;
  }

  replaceResources(files: LanguageFiles) {
    const vanilla = files.vanilla && DialogueDocument.fromBytes(files.vanillaId, files.vanilla);
    const resourceNotes = [...(files.resourceNotes ?? [])];
    const referenceLabels = new Map((files.dependencies ?? []).map(file => [file.sourceId, file.label ?? file.sourceId]));
    const dependencies = (files.dependencies ?? []).flatMap(file => {
      try {return [DialogueDocument.fromBytes(file.sourceId, file.bytes)];}
      catch {resourceNotes.push('Cannot decode ' + file.sourceId); return [];}
    });
    let base = vanilla && readLanguage(vanilla);
    let header = base?.label || base?.icon ? base : undefined;
    const preserve = Boolean(header);
    for (const dependency of dependencies) {
      base = readLanguage(dependency, base, {header, preserve});
      header = base;
    }

    // Publish the revision and its resources together only after parsing succeeds.
    this.resourceRevision = files.resourceRevision;
    this.vanilla = vanilla;
    this.resourceNotes = resourceNotes;
    this.referenceLabels = referenceLabels;
    this.dependencies = dependencies;
    this.baseLanguage = base;
    this.headerOptions = {header, preserve};
    this.languages = new WeakMap();
    this.referenceLists = new WeakMap();
  }

  language(snapshot = this.document) {
    const start = performance.now();
    const cached = this.languages.get(snapshot);
    if (cached) {recordTiming('language', performance.now() - start); return cached;}
    const language = readLanguage(snapshot, this.baseLanguage, this.headerOptions);
    this.languages.set(snapshot, language);
    recordTiming('language', performance.now() - start);
    return language;
  }

  references(language: ReturnType<typeof readLanguage>, activeLabel: string): ReferenceEntry[] {
    const cached = this.referenceLists.get(language.definitions);
    if (cached?.label === activeLabel) return cached.entries;
    const entries = [...language.definitions.values()].filter(entry => !isDialogueMetadata(entry.id)).map(entry => ({
      ...entry,
      label: entry.sourceId === this.document.sourceId ? activeLabel
        : this.referenceLabels.get(entry.sourceId) ?? 'Celeste',
    })).sort((a, b) => a.id.localeCompare(b.id, undefined, {sensitivity: 'base'}));
    this.referenceLists.set(language.definitions, {label: activeLabel, entries});
    return entries;
  }

  get dirty() { return this.document.text !== this.saved.text; }

  entries() {
    return this.document.entries.filter(entry => !isDialogueMetadata(entry.id) && this.document.getEntry(entry.id) === entry);
  }

  entryIds() {
    return this.ids ??= this.entries().map(entry => entry.id);
  }

  entryDirty(id: string) {
    const key = id.toLowerCase();
    const previous = this.dirtyEntries.get(key);
    if (previous !== undefined) return previous;
    const span = this.ranges.get(key) ?? this.document.getEntry(id)?.body;
    const dirty = (span && this.document.text.slice(span.from, span.to)) !== this.saved.entryText(id);
    this.dirtyEntries.set(key, dirty);
    return dirty;
  }

  private resetStructure() {
    this.ids = this.sortable = undefined;
    this.dirtyEntries.clear();
  }

  entryBodyInfo(id: string) {
    const range = this.ranges.get(id.toLowerCase()) ?? this.document.getEntry(id)?.body;
    return range && {raw: this.document.text.slice(range.from, range.to), from: range.from};
  }

  projection(id: string) {
    const key = id.toLowerCase();
    if (this.lastProjection?.document === this.document && this.lastProjection.key === key) return this.lastProjection.value;
    const range = this.ranges.get(key) ?? this.document.getEntry(id)?.body;
    if (!range) throw new Error('Dialogue ID is no longer available.');
    const raw = this.document.text.slice(range.from, range.to);
    const value = {...mapEntry(raw), from: range.from, to: range.to, raw};
    this.lastProjection = {document: this.document, key, value};
    return value;
  }

  edit(id: string, edits: TextEdit[], expected: string) {
    // A header on a continuation line would create a second entry outside this editor buffer.
    if (expected.split('\n').slice(1).some(line => entryPattern.test(line.trim()))) {
      throw new Error('Use New ID to add a dialogue header.');
    }
    const end = this.projection(id);
    if (end.text === expected) return;
    const fallback = this.document.text.match(newline)?.[0] ?? '\n';
    const changes = edits.map(edit => {
      const consumed = end.breaks.filter(line => line.position >= edit.from && line.position < edit.to);
      const nearby = end.breaks.find(line => line.position >= edit.from)?.raw ?? end.breaks.at(-1)?.raw ?? fallback;
      let index = 0;
      return {from: end.from + end.offsets[edit.from], to: end.from + end.offsets[edit.to],
        text: edit.text.replace(/\n/g, () => consumed[index++]?.raw ?? nearby)};
    });
    const started = performance.now();
    const document = this.document.editText(changes, id);
    recordTiming('document edit', performance.now() - started);
    const difference = document.text.length - this.document.text.length;
    const key = id.toLowerCase();
    for (const [other, span] of this.ranges) {
      if (other !== key && span.from >= end.to) {
        this.ranges.set(other, {from: span.from + difference, to: span.to + difference});
      }
    }
    this.ranges.set(key, {from: end.from, to: end.to + difference});
    this.dirtyEntries.delete(key);
    this.updateDocument(document, key);
  }

  applyStructure(document: DialogueDocument, edits: readonly TextEdit[], rename?: {from: string; to: string},
    restored?: ReadonlyMap<string, {from: number; to: number}>) {
    const changes = ChangeSet.of(edits.map(edit => ({from: edit.from, to: edit.to, insert: edit.text})), this.document.text.length);
    const previous = [...this.ranges];
    this.ranges.clear();
    for (const [key, range] of previous) {
      const next = key === rename?.from.toLowerCase() ? rename.to.toLowerCase() : key;
      if (!document.getEntry(next)) continue;
      this.ranges.set(next, {from: changes.mapPos(range.from, -1), to: changes.mapPos(range.to, 1)});
    }
    for (const [key, range] of restored ?? []) this.ranges.set(key, range);
    this.structureVersion++;
    this.resetStructure();
    this.updateDocument(document);
  }

  private block(entry: Entry) {
    const {text} = this.document;
    const from = Math.max(text.lastIndexOf('\n', entry.key.from - 1), text.lastIndexOf('\r', entry.key.from - 1)) + 1;
    const bodyEnd = Math.max(entry.body.to, this.ranges.get(entry.id.toLowerCase())?.to ?? 0);
    const remainder = /[^\r\n]*/.exec(text.slice(bodyEnd))![0];
    return {from, to: bodyEnd + remainder.length};
  }

  planDeletion(ids: readonly string[]) {
    const before = this.document;
    const keys = new Set(ids.map(id => id.toLowerCase()));
    if (keys.size === 0 || [...keys].some(key => isDialogueMetadata(key) || !before.getEntry(key) || before.duplicateIndices.has(key))) {
      throw new Error('Only unique authored dialogue IDs can be deleted.');
    }
    const ranges = new Map([...this.ranges].filter(([id]) => keys.has(id)));
    const forward: TextEdit[] = [];
    const backward: TextEdit[] = [];
    let removed = 0;
    for (const entry of before.entries) {
      if (!keys.has(entry.id.toLowerCase())) continue;
      const {from, to} = this.block(entry);
      const end = to + (/^(?:\r\n|\r|\n)/.exec(before.text.slice(to, to + 2))?.[0].length ?? 0);
      forward.push({from, to: end, text: ''});
      backward.push({from: from - removed, to: from - removed, text: before.text.slice(from, end)});
      removed += end - from;
    }
    return {before, after: before.editText(forward), forward, backward, ranges};
  }

  add(id: string, after?: string) {
    validateNewId(id);
    if (this.document.getEntry(id)) throw new Error('That dialogue ID already exists or is reserved.');
    const text = this.document.text;
    const lineBreak = text.match(newline)?.[0] ?? '\n';
    const entry = after && this.document.getEntry(after);
    this.resetStructure();
    if (entry) {
      const {to} = this.block(entry);
      const separator = /^(?:\r\n|\n|\r)/.exec(text.slice(to))?.[0] ?? lineBreak;
      const insert = separator + id + '=' + (to === text.length ? separator : '');
      const next = this.document.editText([{from: to, to, text: insert}]);
      for (const [key, range] of this.ranges) {
        if (range.from >= to && key !== after.toLowerCase()) {
          this.ranges.set(key, {from: range.from + insert.length, to: range.to + insert.length});
        }
      }
      this.updateDocument(next);
      return;
    }
    const prefix = !text || /[\r\n]$/.test(text) ? '' : lineBreak;
    this.updateDocument(this.document.editText([{from: text.length, to: text.length, text: prefix + id + '=' + lineBreak}]));
  }

  reorderableIds() {
    if (this.sortable) return this.sortable;
    const counts = new Map<string, number>();
    for (const entry of this.document.entries) {
      const key = entry.id.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return this.sortable = this.document.entries.map(entry => entry.id.toLowerCase())
      .filter(key => counts.get(key) === 1 && !isDialogueMetadata(key));
  }

  reorder(ids: readonly string[]) {
    const members = new Set(ids);
    const current = this.reorderableIds().filter(id => members.has(id));
    if (current.length !== ids.length) throw new Error('The dialogues to reorder are no longer available.');
    if (current.every((id, index) => id === ids[index])) return;
    const movedIds = new Set(current.filter((id, index) => id !== ids[index]));
    const blocks = new Map(this.document.entries.flatMap(entry => {
      const key = entry.id.toLowerCase();
      return movedIds.has(key) ? [[key, this.block(entry)] as const] : [];
    }));
    let delta = 0;
    const offsets = new Map<string, number>();
    const edits = current.flatMap((id, index) => {
      if (id === ids[index]) return [];
      const destination = blocks.get(id)!;
      const moved = blocks.get(ids[index])!;
      const text = this.document.text.slice(moved.from, moved.to);
      offsets.set(ids[index], destination.from + delta - moved.from);
      delta += text.length - (destination.to - destination.from);
      return [{...destination, text, delta}];
    });
    const document = this.document.editText(edits);
    for (const [key, range] of this.ranges) {
      const offset = offsets.get(key) ?? edits.findLast(edit => edit.to <= range.from)?.delta ?? 0;
      this.ranges.set(key, {from: range.from + offset, to: range.to + offset});
    }
    this.resetStructure();
    this.updateDocument(document);
  }

  markSaved(snapshot: DialogueDocument, revision: string) {
    this.saved = snapshot;
    this.dirtyEntries.clear();
    this.revision = revision;
  }
}
