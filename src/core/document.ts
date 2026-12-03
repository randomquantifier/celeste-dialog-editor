export type SourceSpan = {sourceId: string; from: number; to: number};
export type Entry = {id: string; key: SourceSpan; body: SourceSpan};
export type TextEdit = {from: number; to: number; text: string};
type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be';

export const entryPattern = /^([\p{L}\p{M}\p{Nd}\p{Pc}]+)=(.*)$/u;

export function* sourceLines(text: string) {
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    if (!match[0]) break;
    yield {from: match.index, text: match[0].replace(/(?:\r\n|\n|\r)$/, '')};
  }
}

export class DialogueDocument {
  readonly entries: readonly Entry[];

  readonly sourceId: string;
  readonly text: string;
  readonly encoding: Encoding;
  readonly hasBom: boolean;
  private readonly original?: Uint8Array;

  private constructor(sourceId: string, text: string, encoding: Encoding, hasBom: boolean, original?: Uint8Array) {
    this.sourceId = sourceId;
    this.text = text;
    this.encoding = encoding;
    this.hasBom = hasBom;
    this.original = original;
    const entries: Entry[] = [];
    let entry: Entry | undefined;
    for (const line of sourceLines(text)) {
      const trimmed = line.text.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const assignment = entryPattern.exec(trimmed);
      if (assignment) {
        const from = line.from + line.text.length - line.text.trimStart().length;
        const headerEnd = from + assignment[1].length;
        const value = line.text.slice(headerEnd + 1 - line.from);
        const bodyStart = headerEnd + 1 + value.length - value.trimStart().length;
        entry = {
          id: assignment[1],
          key: {sourceId, from, to: headerEnd},
          body: {sourceId, from: bodyStart, to: line.from + line.text.trimEnd().length},
        };
        entry.body.to = Math.max(entry.body.from, entry.body.to);
        entries.push(entry);
      } else if (entry) {
        entry.body.to = line.from + line.text.trimEnd().length;
      }
    }
    this.entries = entries;
  }

  static fromBytes(sourceId: string, bytes: Uint8Array) {
    const encoding: Encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) {
      throw new Error('Unsupported UTF-32 dialogue encoding');
    }
    const hasBom = encoding !== 'utf-8' || (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf);
    const text = new TextDecoder(encoding, {fatal: true, ignoreBOM: true})
      .decode(bytes.subarray(hasBom ? encoding === 'utf-8' ? 3 : 2 : 0));
    if (text.includes('\0')) throw new Error('Dialogue text contains NUL or an unsupported encoding');
    return new DialogueDocument(sourceId, text, encoding, hasBom, Uint8Array.from(bytes));
  }

  static fromText(sourceId: string, text: string) {
    const hasBom = text.startsWith('\uFEFF');
    return new DialogueDocument(sourceId, hasBom ? text.slice(1) : text, 'utf-8', hasBom);
  }

  getEntry(id: string) {
    const key = id.toLowerCase();
    return this.entries.findLast(entry => entry.id.toLowerCase() === key);
  }

  entryText(id: string) {
    const entry = this.getEntry(id);
    return entry && this.text.slice(entry.body.from, entry.body.to);
  }

  updateEntry(id: string, text: string) {
    const body = this.entryText(id);
    if (body === undefined) throw new Error('Unknown dialogue ID: ' + id);
    return this.editEntry(id, [{from: 0, to: body.length, text}]);
  }

  editEntry(id: string, edits: readonly TextEdit[]) {
    const entry = this.getEntry(id);
    if (!entry) throw new Error('Unknown dialogue ID: ' + id);
    const {from, to} = entry.body;
    if (edits.some(edit => edit.from < 0 || edit.to > to - from)) {
      throw new RangeError('Entry edits must be ordered and within the selected entry');
    }
    return this.editText(edits.map(edit => ({from: from + edit.from, to: from + edit.to, text: edit.text})));
  }

  editText(edits: readonly TextEdit[]) {
    let cursor = 0;
    let result = '';
    for (const {from, to, text} of edits) {
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < cursor || to < from || to > this.text.length) {
        throw new RangeError('Edits must be ordered and within the document');
      }
      result += this.text.slice(cursor, from) + text;
      cursor = to;
    }
    result += this.text.slice(cursor);
    if (result === this.text) return this;
    if (!result.isWellFormed() || result.includes('\0')) throw new Error('Entry edit contains invalid Unicode');
    return new DialogueDocument(this.sourceId, result, this.encoding, this.hasBom);
  }

  toBytes(): Uint8Array {
    if (this.original) return this.original.slice();
    if (!this.text.isWellFormed() || this.text.includes('\0')) throw new Error('Dialogue contains invalid Unicode');
    if (this.encoding === 'utf-8') {
      return new TextEncoder().encode((this.hasBom ? '\uFEFF' : '') + this.text);
    }
    const bytes = new Uint8Array(2 + this.text.length * 2);
    const view = new DataView(bytes.buffer);
    const littleEndian = this.encoding === 'utf-16le';
    view.setUint16(0, 0xfeff, littleEndian);
    for (let i = 0; i < this.text.length; i++) view.setUint16(2 + 2 * i, this.text.charCodeAt(i), littleEndian);
    return bytes;
  }
}
