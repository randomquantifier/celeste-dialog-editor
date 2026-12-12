import type {Substitution} from './text-substitution.ts';
import {DialogueDocument} from './document.ts';
import type {Entry, SourceSpan} from './document.ts';
import {authoredDialogueLines, languageHeaders, portraitShorthand, reportsMissingGlyph, textScale, obfuscation} from './dialogue-syntax.ts';

export type Expansion = {kind: 'insert' | 'runtime'; name: string; source: SourceSpan};
export type Origin = {source: SourceSpan; via: readonly Expansion[]; sourceLineBreak?: boolean};
type MappedText = {text: string; origins: Origin[]};

export type LanguageHeader = {
  id: string; label: string; icon: string; face: string; size: number; split: RegExp; commas: string; periods: string;
};
export type Language = LanguageHeader & {
  entries: {readonly size: number; has(id: string): boolean; get(id: string): string | undefined; keys(): IterableIterator<string>};
  definitions: ReadonlyMap<string, {id: string; sourceId: string}>;
  mappedEntry(id: string): MappedText | undefined;
};

const emptyText = (): MappedText => ({text: '', origins: []});

function append(target: MappedText, part: MappedText) {
  target.text += part.text;
  for (const origin of part.origins) target.origins.push(origin);
}

function portion(value: MappedText, from: number, to: number): MappedText {
  return {text: value.text.slice(from, to), origins: value.origins.slice(from, to)};
}

function extent(value: MappedText, from: number, to: number): Origin {
  const first = value.origins[from];
  const last = value.origins[to - 1];
  const source = first.source.sourceId === last.source.sourceId &&
    (first.via === last.via || first.source.to === last.source.from)
    ? {...first.source, to: last.source.to} : first.source;
  return {source, via: first.via, sourceLineBreak: first.sourceLineBreak};
}

function glyphOrigin(value: MappedText, from: number, to: number) {
  return to === from + 1 ? value.origins[from] : extent(value, from, to);
}

function repeated(text: string, origin: Origin): MappedText {
  return {text, origins: Array(text.length).fill(origin)};
}

function replaceMapped(value: MappedText, pattern: RegExp, replace: (match: RegExpExecArray, origin: Origin) => MappedText) {
  const output = emptyText();
  let offset = 0;
  for (const match of value.text.matchAll(pattern)) {
    append(output, portion(value, offset, match.index));
    offset = match.index + match[0].length;
    append(output, replace(match, extent(value, match.index, offset)));
  }
  if (!offset) return value;
  append(output, portion(value, offset, value.text.length));
  return output;
}

const direct: readonly Expansion[] = [];

function mappedLine(sourceId: string, text: string, start: number): MappedText {
  const raw = {text, origins: Array.from({length: text.length}, (_, index) => ({
    source: {sourceId, from: start + index, to: start + index + 1}, via: direct,
  }))};
  const portraits = text.includes('[') ? replaceMapped(raw, portraitShorthand,
    (match, origin) => repeated('{portrait ' + match[1] + '}', origin)) : raw;
  return text.includes('\\#') ? replaceMapped(portraits, /\\#/g, (_, origin) => repeated('#', origin)) : portraits;
}

function readMappedEntry(document: DialogueDocument, entry: Entry): MappedText {
  const {from, to} = entry.body;
  const output = emptyText();
  let previous = emptyText();
  let previousIsCommandLine = false;
  for (const {text, from: offset, continuation} of authoredDialogueLines(document.text.slice(from, to))) {
    const line = mappedLine(document.sourceId, text, from + offset);
    if (output.text && !/\{(?:n|break)\}$/.test(output.text) && !previousIsCommandLine) {
      const prior = previous.origins.at(-1)!.source;
      const next = line.origins[0].source;
      append(output, repeated('{break}', {source: {...prior, from: prior.to, to: next.from}, via: direct, sourceLineBreak: true}));
    }
    append(output, line);
    previous = line;
    // The game checks the whole header line, including ID=, for command-only lines.
    previousIsCommandLine = continuation && /^(?:\{[^}]*\}\s*)*$/.test(line.text);
  }
  return output;
}

type Definitions = Language['definitions'];
const noDefinitions: Definitions = new Map();
const catalogs = new WeakMap<object, WeakMap<Definitions, Definitions>>();

function definitionsFor(document: DialogueDocument, base: Definitions) {
  let merged = catalogs.get(document.catalogKey);
  if (!merged) catalogs.set(document.catalogKey, merged = new WeakMap());
  let definitions = merged.get(base);
  if (!definitions) {
    const next = new Map(base);
    for (const entry of document.entries) {
      const key = entry.id.toLowerCase();
      if (!languageHeaders.has(key)) next.set(key, {id: entry.id, sourceId: document.sourceId});
    }
    merged.set(base, definitions = next);
  }
  return definitions;
}

function readLanguageHeader(document: DialogueDocument, inherited?: LanguageHeader): LanguageHeader {
  const metadata = {id: inherited?.id ?? 'english', label: inherited?.label ?? '', icon: inherited?.icon ?? '',
    face: inherited?.face ?? 'Renogare', size: inherited?.size ?? 64,
    split: inherited?.split ?? /(\s|\{|\})/, commas: inherited?.commas ?? ',', periods: inherited?.periods ?? '.!?'};
  const headers: Entry[] = [];
  for (const key of languageHeaders) {
    const duplicates = document.duplicateIndices.get(key);
    if (duplicates) {
      for (const index of duplicates) headers.push(document.entries[index]);
    } else {
      const entry = document.getEntry(key);
      if (entry) headers.push(entry);
    }
  }
  headers.sort((a, b) => a.key.from - b.key.from);
  for (const entry of headers) {
    const value = mappedLine(document.sourceId, document.text.slice(entry.body.from, entry.body.to).split(/[\r\n]/, 1)[0].trim(), entry.body.from).text;
    switch (entry.id.toLowerCase()) {
      case 'language': {
        const comma = value.indexOf(',');
        metadata.id = comma < 0 ? value : value.slice(0, comma);
        if (comma >= 0) metadata.label = value.slice(comma + 1).trim();
        // Everest clears the font when it encounters a LANGUAGE declaration.
        metadata.face = 'Renogare';
        metadata.size = 64;
        break;
      }
      case 'font': {
        const comma = value.indexOf(',');
        if (comma < 0) break;
        const face = value.slice(0, comma);
        const size = Math.fround(Number(value.slice(comma + 1)));
        if (face && !(Number.isFinite(size) && size > 0)) throw new Error('Invalid bitmap font size: ' + value);
        metadata.face = face || 'Renogare';
        metadata.size = face ? size : 64;
        break;
      }
      case 'icon': metadata.icon = value; break;
      case 'split_regex': metadata.split = new RegExp(value); break;
      case 'commas': metadata.commas = value; break;
      case 'periods': metadata.periods = value; break;
    }
  }
  return metadata;
}

export function readLanguage(source: string | DialogueDocument, base?: Language,
  options?: {header?: LanguageHeader; preserve?: boolean}): Language {
  const document = typeof source === 'string' ? DialogueDocument.fromText('dialogue', source) : source;
  const definitions = definitionsFor(document, base?.definitions ?? noDefinitions);
  const mapped = new Map<string, MappedText>();
  const inherited = options ? options.header : base;
  const metadata = inherited && options?.preserve ? inherited : readLanguageHeader(document, inherited);
  function mappedEntry(id: string) {
    const entry = languageHeaders.has(id) ? undefined : document.getEntry(id);
    if (!entry) return base?.mappedEntry(id);
    const existing = mapped.get(id);
    if (existing) return existing;
    // Large project catalogs are cheap. Only requested dialogue gets per-character origins.
    if (mapped.size >= 96) mapped.delete(mapped.keys().next().value!);
    const result = readMappedEntry(document, entry);
    mapped.set(id, result);
    return result;
  }
  const {id, label, icon, face, size, split, commas, periods} = metadata;
  return {id, label, icon, face, size, split, commas, periods, definitions, mappedEntry, entries: {
    get size() {return definitions.size;},
    has: key => definitions.has(key), get: key => mappedEntry(key)?.text, keys: () => definitions.keys(),
  }};
}

function expandEntry(language: Language, id: string, diagnostics: Set<string>): MappedText {
  function expand(key: string, parents: string[], via: readonly Expansion[]): MappedText {
    const entry = language.mappedEntry(key);
    if (parents.includes(key) || parents.length >= 64 || !entry) {
      diagnostics.add('Unresolved or recursive insert: ' + key);
      const source = via.at(-1)?.source;
      return source ? repeated('[XXX]', {source, via}) : emptyText();
    }
    const value = via.length ? {text: entry.text, origins: entry.origins.map(origin => ({...origin, via}))} : entry;
    return replaceMapped(value, /\{\+\s*(.*?)\}/g, (match, origin) => {
      const target = match[1].toLowerCase();
      return expand(target, [...parents, key], [...via, {kind: 'insert', name: target, source: origin.source}]);
    });
  }
  return expand(id.toLowerCase(), [], []);
}

export function resolveEntry(language: Language, id: string, diagnostics: Set<string>): string {
  return expandEntry(language, id, diagnostics).text;
}

export type PreviewContext = {
  playerName?: string;
  theoSisterName?: string;
  theoSisterDefaultName?: string;
  theoSisterAlternateName?: string;
};

function resolveSavedata(language: Language, font: Font, context: PreviewContext, diagnostics: Set<string>) {
  const localized = (id: string, fallback: string): MappedText => {
    if (!language.entries.has(id)) return {text: fallback, origins: []};
    const value = expandEntry(language, id, diagnostics);
    return replaceMapped(value, /\{[^}]*\}/g, (match, origin) => repeated(/^(?:\{n\}|\{break\})$/.test(match[0]) ? '\n' : '', origin));
  };
  const override = (text: string): MappedText => ({text, origins: []});
  const defaultName = localized('file_default', 'Madeline');
  const playerName = context.playerName ? override(context.playerName) : defaultName;
  const sister = context.theoSisterDefaultName ? override(context.theoSisterDefaultName) : localized('theo_sister_name', 'Alex');
  const alternate = context.theoSisterAlternateName ? override(context.theoSisterAlternateName) : localized('theo_sister_alt_name', 'Maddy');
  const sisterName = context.theoSisterName ? override(context.theoSisterName)
    : playerName.text.toLowerCase().includes(sister.text.toLowerCase()) ? alternate : sister;
  for (const character of playerName.text) {
    if (character !== ' ' && !font.glyphs.has(character.codePointAt(0)!)) {
      return {name: defaultName, theosistername: sisterName};
    }
  }
  return {name: playerName, theosistername: sisterName};
}

function insideSurrogatePair(source: string, offset: number) {
  const low = source.charCodeAt(offset);
  if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
  const high = source.charCodeAt(offset - 1);
  return high >= 0xd800 && high <= 0xdbff;
}

export function splitOffsets(source: string, pattern: RegExp) {
  const tokens: {text: string; from: number; to: number}[] = [];
  function add(from: number, to: number) {
    if (to <= from) return;
    // Language regexes can split a surrogate pair. Keep the scalar whole and
    // retain UTF-16 offsets for the renderer's source maps.
    if (insideSurrogatePair(source, from)) {
      from += tokens[tokens.length - 1]?.to === from + 1 ? 1 : -1;
    }
    if (insideSurrogatePair(source, to)) to++;
    if (to > from) tokens.push({text: source.slice(from, to), from, to});
  }
  let start = 0;
  const regex = new RegExp(pattern.source, pattern.flags.replace(/[dgy]/g, '') + 'dg');
  for (const match of source.matchAll(regex)) {
    const end = match.index + match[0].length;
    if (end === start || (match.index === source.length && end === match.index)) continue;
    add(start, match.index);
    for (const range of match.indices!.slice(1)) {
      if (range) add(...range);
    }
    start = end;
  }
  add(start, source.length);
  return tokens;
}

export type Metric = {
  id: number; page: number; x: number; y: number; width: number; height: number;
  dx: number; dy: number; advance: number; kerning: Map<number, number>;
};
export type Font = {
  file: string; face: string; size: number; lineHeight: number; baseline?: number;
  pages: Map<number, string>; glyphs: Map<number, Metric>;
};

export function readFont(source: string, file: string): Font {
  // BMFont XML uses simple elements with quoted attributes. The preview does not expand XML entities beyond the five predefined ones.
  const font: Font = {file, face: '', size: 0, lineHeight: 0, pages: new Map(), glyphs: new Map()};
  const kernings: {first: number; second: number; amount: number}[] = [];
  const entities: Record<string, string> = {amp: '&', quot: '"', apos: "'", lt: '<', gt: '>'};
  for (const row of source.matchAll(/<(info|common|page|char|kerning)\s+([^>]+)>/g)) {
    const attributes: Record<string, string> = {};
    for (const [, key, , value] of row[2].matchAll(/(\w+)=(["'])(.*?)\2/g)) {
      attributes[key] = value.replace(/&(amp|quot|apos|lt|gt);/g, (_, name: string) => entities[name]);
    }
    const num = (key: string) => Number(attributes[key]);
    switch (row[1]) {
      case 'info': font.face = attributes.face; font.size = Math.fround(num('size')); break;
      case 'common':
        font.lineHeight = num('lineHeight');
        if (attributes.base !== undefined) font.baseline = num('base');
        break;
      case 'page': font.pages.set(num('id'), attributes.file); break;
      case 'char':
        font.glyphs.set(num('id'), {
          id: num('id'), page: Number(attributes.page ?? 0), x: num('x'), y: num('y'),
          width: num('width'), height: num('height'), dx: num('xoffset'), dy: num('yoffset'),
          advance: num('xadvance'), kerning: new Map(),
        });
        break;
      case 'kerning': kernings.push({first: num('first'), second: num('second'), amount: num('amount')}); break;
    }
  }
  for (const {first, second, amount} of kernings) font.glyphs.get(first)?.kerning.set(second, amount);
  if (!font.face || !Number.isFinite(font.size) || !(font.size > 0) ||
    !(font.lineHeight > 1) || !font.pages.size || !font.glyphs.size) {
    throw new Error('Invalid XML bitmap font: ' + file);
  }
  return font;
}

export function mergeFontLayers(base: Font[], mod: Font[]): Font[] {
  const paths = new Map<string, Font[]>();
  // Fonts.Prepare registers the winning mod definition at each virtual path,
  // followed by vanilla paths that have no mod definition.
  for (const font of mod) {
    if (!paths.has(font.file)) paths.set(font.file, []);
    paths.get(font.file)!.push(font);
  }
  for (const font of base) {
    if (!paths.has(font.file)) paths.set(font.file, []);
    paths.get(font.file)!.unshift(font);
  }
  const faces = new Map<string, Font[]>();
  for (const layers of paths.values()) {
    const face = layers.at(-1)!.face;
    let sizes = faces.get(face);
    if (!sizes) faces.set(face, sizes = []);
    let merged: Font | undefined;
    for (const layer of layers) {
      // Monocle reuses a size already loaded from an earlier path. Everest
      // removes it temporarily while it reads the remaining layers at this path.
      const index = sizes.findIndex(font => font.size === layer.size);
      const font = index < 0 ? layer : sizes.splice(index, 1)[0];
      if (!merged) merged = {...font, face, pages: new Map(font.pages), glyphs: new Map(font.glyphs)};
      else extendFont(merged, font);
    }
    sizes.push(merged!);
  }
  return [...faces.values()].flat();
}

function extendFont(existing: Font, font: Font) {
  const pageIds = new Map<number, number>();
  let next = Math.max(-1, ...existing.pages.keys()) + 1;
  for (const [id, glyph] of font.glyphs) {
    if (existing.glyphs.has(id)) continue;
    if (!pageIds.has(glyph.page)) {
      pageIds.set(glyph.page, next);
      existing.pages.set(next++, font.pages.get(glyph.page) ?? '');
    }
    existing.glyphs.set(id, {...glyph, page: pageIds.get(glyph.page)!});
  }
}

export function selectFont(fonts: Font[], face: string, size: number): Font {
  const sizes = fonts.filter(font => font.face === face).sort((a, b) => a.size - b.size);
  if (!sizes.length) throw new Error('Missing bitmap font face: ' + face);
  return fontAtSize(sizes, size);
}

/** Select from a nonempty list of bitmap sizes in ascending order. */
export function fontAtSize(sizes: readonly Font[], size: number): Font {
  return sizes.find(font => font.size >= size) ?? sizes[sizes.length - 1];
}

export type Portrait = {sprite: string; expression: string; right: boolean; flip: boolean; upsideDown: boolean};
type Pose = {seed: number; portrait: Portrait | null; since: number; beginUntil: number; talking: boolean; animationSince: number};
export type Emoji = {width: number; height: number};
export type Glyph = {
  emoji?: string; substitution?: Substitution;
  index: number; origin: Origin; character: string; metric: Metric; x: number; y: number; at: number;
  color: string; scale: number; wave: boolean; shake: boolean; impact: boolean;
};
export type PageBoundary = {kind: 'explicit' | 'source-line' | 'automatic'; origin: Origin};
export type Page = {boundary?: PageBoundary; glyphs: Glyph[]; width: number; height: number; lines: number; end: number; clockOrigin: number; poses: {at: number; pose: Pose}[]};
export type PlaybackPosition = {page: number; time: number; glyph?: number};
export type SourcePosition = PlaybackPosition & {origin: Origin};
export type Score = {pages: Page[]; sourcePositions: SourcePosition[]; diagnostics: Set<string>; padding: number; maxWidth: number; slotHeight: number};

export function compile(language: Language, id: string, font: Font,
  beginDuration: (portrait: Portrait) => number = () => 0, context: PreviewContext = {}, emojiFor?: (name: string) => Emoji | undefined): Score {
  const diagnostics = new Set<string>();
  const expanded = expandEntry(language, id, diagnostics);
  const emojis = new Map<number, {name: string; metric: Metric}>();
  const emojiIds = new Map<string, number>();
  let nextEmoji = 0xe000;
  function substituteEmojis(input: MappedText) {
    if (!emojiFor) return input;
    return replaceMapped(input, /\{[^}]*\}|:([^:\s{}]+):/g, (match, origin) => {
      const name = match[1];
      const image = name && emojiFor(name);
      if (!image) return portion(input, match.index, match.index + match[0].length);
      let id = emojiIds.get(name);
      if (id === undefined) {
        while (nextEmoji <= 0xf8ff && (font.glyphs.has(nextEmoji) || expanded.text.includes(String.fromCharCode(nextEmoji)))) nextEmoji++;
        if (nextEmoji > 0xf8ff) return portion(input, match.index, match.index + match[0].length);
        id = nextEmoji++;
        // Fit oversized GUI art inside a dialogue line.
        const scale = Math.min(1, font.lineHeight / image.height);
        const width = image.width * scale;
        const height = image.height * scale;
        emojis.set(id, {name, metric: {id, page: 0, x: 0, y: 0, width, height,
          dx: 0, dy: (font.lineHeight - height) / 2, advance: width, kerning: new Map()}});
        emojiIds.set(name, id);
      }
      return repeated(String.fromCharCode(id), origin);
    });
  }
  const source = substituteEmojis(expanded);
  const metricFor = (id: number) => emojis.get(id)?.metric ?? font.glyphs.get(id);
  const parts = splitOffsets(source.text, language.split);
  const savedata = resolveSavedata(language, font, context, diagnostics);
  const sourcePositions: SourcePosition[] = [];
  const lineHeight = font.lineHeight - 1;
  const linesPerPage = Math.floor(240 / lineHeight);
  const slotHeight = linesPerPage * lineHeight;
  const padding = (272 - slotHeight) / 2;
  const maxWidth = Math.trunc(1688 - 2 * padding - 272);
  const pages: Page[] = [];
  let pose: Pose = {seed: 0, portrait: null, since: 0, beginUntil: 0, talking: false, animationSince: 0};
  let page: Page;
  let time = 0;
  let x = 0;
  let y = 0;
  let lineScale = 0;
  let lineEnd = 0;
  let index = 0;
  let color = '#d3d3d3';
  const colors: string[] = [];
  let scale = 1;
  let delay = 0.01;
  let wave = false;
  let caseshift: Substitution | undefined;
  let obfuscated: Substitution | undefined;
  let shake = false;
  let impact = false;
  let accumulated = 0;
  let clockOrigin = 0;
  const lastPortrait: [Portrait | null, Portrait | null] = [null, null];

  function openPage(boundary?: PageBoundary) {
    // The preview's clock is local to this page. Carry the portrait and its elapsed phase over the boundary.
    pose = {...pose, since: pose.since - time, beginUntil: pose.beginUntil - time, animationSince: pose.animationSince - time};
    clockOrigin += time;
    time = 0;
    accumulated = 0;
    x = y = lineEnd = lineScale = 0;
    page = {boundary, glyphs: [], width: 0, height: 0, lines: 1, end: 0, clockOrigin, poses: [{at: 0, pose}]};
    pages.push(page);
  }
  function closeLine() {
    page.width = Math.max(page.width, Math.trunc(lineEnd));
  }
  function talk(talking: boolean) {
    if (pose.talking !== talking) {
      pose = {...pose, talking, animationSince: time};
      page.poses.push({at: time, pose});
    }
  }
  function endPage() {
    closeLine();
    page.height = y + lineScale * font.lineHeight;
    talk(false);
    page.end = time;
  }
  function newLine(origin: Origin) {
    closeLine();
    if (page.lines > linesPerPage) {
      endPage();
      openPage({kind: 'automatic', origin});
    } else {
      page.lines++;
      y += (lineScale || 1) * font.lineHeight;
      x = lineEnd = lineScale = 0;
    }
  }
  function wait(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    accumulated += seconds;
    if (accumulated >= 0.016) {
      time += accumulated;
      accumulated = 0;
    }
  }
  function addWord(value: MappedText, from = 0, word = value.text) {
    let width = 0;
    for (let i = 0, next = 0; i < word.length; i = next) {
      const point = word.codePointAt(i)!;
      next = i + (point > 0xffff ? 2 : 1);
      const metric = metricFor(point);
      if (!metric) continue;
      width += metric.advance + (next < word.length ? metric.kerning.get(word.codePointAt(next)!) ?? 0 : 0);
    }
    if (x + Math.max(0, width) * scale > maxWidth && value.origins[from]) {
      newLine(glyphOrigin(value, from, from + (word.codePointAt(0)! > 0xffff ? 2 : 1)));
    }
    for (let i = 0, next = 0; i < word.length; i = next) {
      const point = word.codePointAt(i)!;
      next = i + (point > 0xffff ? 2 : 1);
      if ((!x && point === 32) || point === 92) continue;
      const character = next === i + 1 ? word[i] : word.slice(i, next);
      const metric = metricFor(point);
      if (!metric) {
        if (reportsMissingGlyph(character)) diagnostics.add('Missing glyph U+' + point.toString(16).toUpperCase().padStart(4, '0'));
        continue;
      }
      const punctuation = language.commas.includes(character) ? 0.15 : language.periods.includes(character) ? 0.3 : 0;
      if (!punctuation) talk(true);
      const origin = glyphOrigin(value, from + i, from + next);
      page.glyphs.push({index: index++, origin, character, metric, emoji: emojis.get(metric.id)?.name, x, y, at: time, color, scale, wave, shake, impact, substitution: obfuscated ?? caseshift});
      sourcePositions.push({page: pages.length - 1, time, glyph: page.glyphs.length - 1, origin});
      lineScale = Math.max(lineScale, scale);
      lineEnd = x + metric.advance * scale;
      // FancyText.AddWord positions using the current character as the
      // kerning key. Its separate Measure call uses the following character.
      x = lineEnd + (next < word.length ? (metric.kerning.get(point) ?? 0) * scale : 0);
      wait(impact ? 0.0035 : delay + (next === word.length && word[i - 1] !== '\\' ? punctuation : 0));
    }
  }
  function setPortrait(portrait: Portrait | null) {
    const changed = portrait?.sprite !== pose.portrait?.sprite || portrait?.expression !== pose.portrait?.expression;
    const duration = changed && portrait ? beginDuration(portrait) : 0;
    pose = changed
      ? {seed: pose.seed + 1, portrait, since: time, beginUntil: time + duration, talking: false, animationSince: time + duration}
      : {...pose, portrait};
    page.poses.push({at: time, pose});
    time += duration;
  }

  openPage();
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.text !== '{') {
      addWord(source, part.from, part.text);
      continue;
    }
    let close = i + 1;
    while (close < parts.length && parts[close].text !== '}') close++;
    if (close === parts.length) { diagnostics.add('Unclosed command'); break; }
    const [command, ...args] = parts.slice(i + 1, close).map(part => part.text).filter(part => part.trim());
    const origin = extent(source, part.from, parts[close].to);
    i = close;
    if (!command) continue;
    if (command !== 'savedata' && command !== 'break') {
      sourcePositions.push({page: pages.length - 1, time, origin});
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(command)) {
      talk(false);
      wait(Number(command));
      continue;
    }
    if (command.startsWith('#')) {
      const value = command.slice(1) || args[0];
      const aliases: Record<string, string> = {red: 'ff0000', green: '008000', blue: '0000ff'};
      if (!value) color = colors.pop() ?? '#d3d3d3';
      else if (Object.hasOwn(aliases, value) || /^[a-f\d]{6}$/i.test(value)) {
        colors.push(color);
        color = '#' + (aliases[value] ?? value);
      } else diagnostics.add('Unsupported color: ' + value);
      continue;
    }
    switch (command) {
      case 'n': newLine(origin); break;
      case 'break':
        endPage();
        openPage({kind: origin.sourceLineBreak ? 'source-line' : 'explicit', origin});
        sourcePositions.push({page: pages.length - 1, time, origin});
        break;
      case '~': wave = true; break;
      case '/~': wave = false; break;
      case '*': shake = true; break;
      case '/*': shake = false; break;
      case '!': impact = true; break;
      case '/!': impact = false; break;
      case 'femto_caseshift': caseshift = {kind: 'case'}; break;
      case '/femto_caseshift': caseshift = undefined; break;
      case 'femto_obfuscated': {
        const {percent, full, invalid} = obfuscation(args);
        if (invalid) diagnostics.add('Invalid obfuscation value (using 50): ' + args[0]);
        obfuscated = {kind: 'obfuscate', allowOriginal: Math.fround(percent / 100), full};
        break;
      }
      case '/femto_obfuscated': obfuscated = undefined; break;
      case '^': {
        const parsed = textScale(args[0], Math.max(1688, language.size * 2, font.lineHeight));
        scale = parsed.value;
        if (parsed.issue) diagnostics.add(parsed.issue === 'scale-number'
          ? 'Invalid text scale (using 0): ' + args[0] : 'Unsafe text scale (using 1): ' + args[0]);
        break;
      }
      case '/^': scale = 1; break;
      case 'big': scale = 1.5; break;
      case '/big': scale = 1; break;
      case '>>': delay = Number(args[0]) > 0 ? 0.01 / Number(args[0]) : 0.01; break;
      case '/>>': delay = 0.01; break;
      case 's': x += 5 * (args[0] === undefined ? 1 : Number.parseInt(args[0]) || 0); break;
      case 'portrait': {
        const flags = ['left', 'right', 'flip', 'upsidedown', 'pop'];
        const [sprite, expression = 'normal'] = args.filter(arg => !flags.includes(arg));
        if (!sprite || sprite === 'none') setPortrait(null);
        else {
          const right = args.includes('right');
          const portrait = {sprite: sprite.toLowerCase(), expression: expression.toLowerCase(), right,
            flip: args.includes('flip'), upsideDown: args.includes('upsidedown')};
          lastPortrait[Number(right)] = portrait;
          setPortrait(portrait);
          if (args.includes('pop')) diagnostics.add('Portrait pop is omitted');
        }
        break;
      }
      case 'left': case 'right': setPortrait(lastPortrait[Number(command === 'right')]); break;
      case 'savedata': {
        const name = args[0]?.toLowerCase() ?? '';
        const value = name === 'name' || name === 'theosistername' ? savedata[name] : undefined;
        if (!value) {
          diagnostics.add('Unknown savedata variable: ' + (args[0] ?? ''));
          sourcePositions.push({page: pages.length - 1, time, origin});
          const marker = '[SD:' + (args[0] ?? '') + ']';
          addWord(repeated(marker, origin));
          break;
        }
        const via: Expansion[] = [...origin.via, {kind: 'runtime', name, source: origin.source}];
        const initialPosition = sourcePositions.length;
        const runtime = substituteEmojis({text: value.text, origins: Array.from({length: value.text.length}, (_, index) => ({
          source: value.origins[index]?.source ?? origin.source,
          via: value.origins[index]?.via.length ? [...via, ...value.origins[index].via] : via,
        }))});
        addWord(runtime);
        if (initialPosition === sourcePositions.length) sourcePositions.push({page: pages.length - 1, time, origin});
        break;
      }
      case 'anchor': break; // The standalone view crops to the textbox.
      case 'trigger': case 'silent_trigger': talk(false); break;
      default: diagnostics.add('Unsupported command: ' + command);
    }
  }
  endPage();
  return {pages, diagnostics, padding, maxWidth, slotHeight, sourcePositions};
}

export function portraitAt(page: Page, time: number): Pose {
  let low = 0;
  let high = page.poses.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (page.poses[mid].at <= time) low = mid;
    else high = mid;
  }
  return page.poses[low].pose;
}

export function originAtGlyph(score: Score, page: number, glyph: number): Origin | undefined {
  return score.pages[page]?.glyphs[glyph]?.origin;
}

export function positionsAtSource(score: Score, sourceId: string, offset: number): SourcePosition[] {
  return score.sourcePositions.filter(({origin}) => [origin.source, ...origin.via.map(expansion => expansion.source)]
    .some(span => span.sourceId === sourceId && span.from <= offset && offset < span.to));
}

export function positionAtSource(score: Score, sourceId: string, offset: number): SourcePosition | undefined {
  let after: SourcePosition | undefined;
  let before: SourcePosition | undefined;
  let afterOffset = Infinity;
  let beforeOffset = -Infinity;
  for (const position of score.sourcePositions) {
    const {source, via} = position.origin;
    for (let index = -1; index < via.length; index++) {
      const span = index === -1 ? source : via[index].source;
      if (span.sourceId !== sourceId) continue;
      if (span.from <= offset && offset < span.to) return position;
      if (span.from >= offset && span.from < afterOffset) {
        after = position;
        afterOffset = span.from;
      } else if (span.to <= offset && span.to >= beforeOffset) {
        before = position;
        beforeOffset = span.to;
      }
    }
  }
  return after ?? before;
}
