import {SubstitutionBucket, replacementIssues} from './text-substitution.ts';
import type {DisplayMetric, ReplacementIssue} from './text-substitution.ts';
import {recordTiming} from './performance.ts';
import {compile, fontAtSize, mergeFontLayers, portraitAt, readFont, selectFont} from './dialogue.ts';
import type {Font, Glyph, Language, Metric, PlaybackPosition, Portrait, PreviewContext, Score} from './dialogue.ts';
import {animationFrames, decodeData, readAtlas} from './atlas.ts';
import type {Region} from './atlas.ts';
import type {GlyphCoverage} from './glyphs.ts';

export type PreviewAssetReader = (path: string) => Promise<Blob | undefined>;
export type AssetLayer = {label: string; fonts: string[]; guiTextures?: string[]; portraits: string[]; portraitXml: boolean;
  portraitDefinitions?: string[]; emojis?: string[]};
export type PreviewAssetManifest = {
  layers?: AssetLayer[];
  fonts: string[];
  content: boolean;
};
export type CompiledDialogue = {score: Score; font: Font; faceFonts: Font[]; requestedSize: number; replacementIssues: ReplacementIssue[]};

export const assetPath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

type Animation = {paths: string[]; delay: number; choices: {id: string; weight: number}[]};
type Sprite = {path: string; delay: number; textbox: string; size: number; animations: Map<string, Animation>;
  origin: [number, number]; absoluteOrigin: boolean};
type Image = HTMLCanvasElement | ImageBitmap;
const glyphTileBudget = 32 * 1024 * 1024;
type EmojiAsset = {path?: string; region?: Region; monochrome: boolean; loading?: Promise<void>; image?: Image};
type GlyphBounds = {x: number; y: number; width: number; height: number; glyph: number; time: number};

export function createPreview(canvas: HTMLCanvasElement, readAsset: PreviewAssetReader, drawRandom = Math.random) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D is unavailable');
  const ctx = context;
  const rawTextures = new Map<string, Promise<Image>>();
  const assetDiagnostics = new Set<string>();
  let textures = new Map<string, Image>();
  const sprites = new Map<string, Sprite>();
  const emojis = new Map<string, EmojiAsset>();
  let guiRegions = new Map<string, Region>();
  const guiTextures = new Map<string, string>();
  const loosePortraits = new Map<string, string>();
  let portraitRegions = new Map<string, Region>();
  let fonts: Font[] = [];
  let fontSources: Pick<Font, 'file' | 'face' | 'size' | 'baseline' | 'lineHeight'>[] = [];
  let fontLayerFailed = false;
  const coverageChecks = new WeakMap<Font, Promise<GlyphCoverage | undefined>>();
  let hasPortraitAssets = false;
  let loadedAssets = false;
  let loadingAssets = false;
  let compiled: CompiledDialogue | undefined;
  let pageIndex = 0;
  let elapsed = 0;
  let playing = false;
  let lastUpdate = 0;
  let idleTime = 0;
  let revision = 0;
  let caseTick: number | undefined;
  let caseSelections = new WeakMap<Glyph, boolean>();
  let emojiIndex: Promise<void> | undefined;
  let substitutionBuckets = new WeakMap<Font, SubstitutionBucket>();
  const replacementEmojis = new Map<string, {id: number; width: number; height: number}>();
  const emojiWidths = new Map<number, string[]>();
  const emojiIds = new Map<number, string>();
  const preparedWidths = new Map<number, Promise<void>>();

  const visibleGlyphs: GlyphBounds[] = [];

  const glyphTiles = new Map<string, HTMLCanvasElement>();
  let glyphTileBytes = 0;
  const fontPages = new Map<string, Image>();
  const fontPageLoads = new Map<string, Promise<Image>>();
  const fontChecks = new WeakMap<Font, Promise<void>>();

  async function get(path: string) {
    const asset = await readAsset(path);
    if (!asset) throw new Error('Unavailable: ' + path);
    return asset;
  }

  function surface(width: number, height: number) {
    const image = canvas.ownerDocument.createElement('canvas');
    image.width = width;
    image.height = height;
    return image;
  }

  function loadData(file: string, retain = true) {
    const cached = rawTextures.get(file);
    if (cached) return cached;
    const pending = (async () => {
      const bytes = new Uint8Array(await (await get('/atlas/' + assetPath(file))).arrayBuffer());
      const {width, height, rgba} = decodeData(bytes);
      const image = surface(width, height);
      image.getContext('2d')!.putImageData(new ImageData(rgba, width, height), 0, 0);
      return image;
    })();
    rawTextures.set(file, pending);
    const release = () => {if (rawTextures.get(file) === pending) rawTextures.delete(file);};
    void pending.then(retain ? undefined : release, release);
    return pending;
  }

  function drawRegion(context: CanvasRenderingContext2D, image: Image, region: Region, x: number, y: number) {
    context.drawImage(image, region.x, region.y, region.width, region.height,
      x + region.dx, y + region.dy, region.width, region.height);
  }

  function registerEmoji(key: string, source: Pick<EmojiAsset, 'path' | 'region'>) {
    const monochrome = key.endsWith('.m');
    emojis.set(monochrome ? key.slice(0, -2) : key, {...source, monochrome});
  }

  async function loadEmoji(emoji: EmojiAsset) {
    if (emoji.path) emoji.image = await createImageBitmap(await get(emoji.path));
    else if (emoji.region) {
      const region = emoji.region;
      const image = surface(region.frameWidth, region.frameHeight);
      drawRegion(image.getContext('2d')!, await loadData(region.file), region, 0, 0);
      emoji.image = image;
    }
  }

  // Everest fills every bitmap bucket with registered GUI emoji. Discover their
  // equal-width candidates only for entries that actually need this pool.
  async function indexReplacementEmojis() {
    let id = 0xe000;
    const entries = [...emojis.entries()];
    for (let offset = 0; offset < entries.length; offset += 8) {
      const batch = entries.slice(offset, offset + 8);
      const sizes = await Promise.all(batch.map(async ([, asset]) => {
        if (asset.image) return asset.image;
        if (asset.region) return {width: asset.region.frameWidth, height: asset.region.frameHeight};
        try {
          const header = new DataView(await (await get(asset.path!)).slice(0, 24).arrayBuffer());
          if (header.getUint32(0) === 0x89504e47 && header.getUint32(12) === 0x49484452) {
            return {width: header.getUint32(16), height: header.getUint32(20)};
          }
        } catch { /* Unreadable emoji cannot join a replacement pool. */ }
      }));
      for (const [index, [name]] of batch.entries()) {
        const size = sizes[index];
        if (!size?.width || !size.height) continue;
        while (id <= 0xf8ff && fonts.some(font => font.glyphs.has(id))) id++;
        if (id > 0xf8ff) break;
        const {width, height} = size;
        replacementEmojis.set(name, {id, width, height});
        emojiIds.set(id++, name);
        const group = emojiWidths.get(width);
        if (group) group.push(name);
        else emojiWidths.set(width, [name]);
      }
    }
    substitutionBuckets = new WeakMap();
  }

  async function prepareEmojiImages(names: string[]) {
    for (let offset = 0; offset < names.length; offset += 8) {
      await Promise.all(names.slice(offset, offset + 8).map(async name => {
        const asset = emojis.get(name)!;
        if (asset.image) return;
        await (asset.loading ??= loadEmoji(asset).catch(() => {}));
        if (!asset.image && replacementEmojis.delete(name)) {
          assetDiagnostics.add('Cannot load emoji: ' + name);
          substitutionBuckets = new WeakMap();
        }
      }));
    }
  }

  async function prepareReplacementEmojis(score: Score, face: Font[]) {
    await (emojiIndex ??= indexReplacementEmojis());
    const widths = new Set<number>();
    const caseEmojis = new Set<string>();
    for (const page of score.pages) for (const glyph of page.glyphs) {
      const effect = glyph.substitution;
      if (effect?.kind === 'obfuscate' && !effect.full) {
        if (glyph.emoji) widths.add(replacementEmojis.get(glyph.emoji)?.width ?? 0);
        else for (const size of face) {
          const metric = size.glyphs.get(glyph.metric.id);
          if (metric) widths.add(metric.width);
        }
      } else if (effect?.kind === 'case') {
        const name = glyph.emoji ?? emojiIds.get(glyph.metric.id & 0xffff);
        if (name) caseEmojis.add(name);
      }
    }
    for (const width of widths) {
      let pending = preparedWidths.get(width);
      if (!pending) preparedWidths.set(width, pending = prepareEmojiImages(emojiWidths.get(width) ?? []));
      await pending;
    }
    await prepareEmojiImages([...caseEmojis]);
  }

  function substitutionBucket(font: Font) {
    let bucket = substitutionBuckets.get(font);
    if (bucket) return bucket;
    const metrics = new Map<string, DisplayMetric>();
    for (const [name, image] of replacementEmojis) {
      const id = image.id;
      const scale = Math.min(1, font.lineHeight / image.height);
      const width = image.width * scale, height = image.height * scale;
      metrics.set(name, {id, emoji: name, textureWidth: image.width, page: 0, x: 0, y: 0,
        width, height, advance: width, dx: 0, dy: (font.lineHeight - height) / 2, kerning: new Map()});
    }
    bucket = new SubstitutionBucket(font, metrics);
    substitutionBuckets.set(font, bucket);
    return bucket;
  }

  function loadFontPage(file: string) {
    let pending = fontPageLoads.get(file);
    if (!pending) {
      pending = (async () => {
        const key = file.split('/').at(-1)!.replace(/\.[^.]+$/, '');
        const override = guiTextures.get(key);
        const region = guiRegions.get(key);
        let image: Image | undefined;
        if (override) {
          image = await createImageBitmap(await get(override));
        } else if (!region) {
          const blob = await readAsset('/font-textures/' + assetPath(file));
          if (!blob) throw new Error('Bitmap page missing: ' + file);
          image = await createImageBitmap(blob);
        }
        if (region && (!image || (image.width === region.width && image.height === region.height))) {
          // A same-sized GUI override inherits the packed region's frame.
          const framed = surface(region.frameWidth, region.frameHeight);
          const paint = framed.getContext('2d')!;
          if (image) {
            paint.drawImage(image, region.dx, region.dy);
          } else {
            const sheet = await loadData(region.file);
            if (region.x < 0 || region.y < 0 || region.x + region.width > sheet.width ||
              region.y + region.height > sheet.height) throw new Error('Bitmap atlas region out of bounds: ' + key);
            drawRegion(paint, sheet, region, 0, 0);
          }
          image = framed;
        }
        if (!image) throw new Error('Bitmap page missing: ' + file);
        fontPages.set(file, image);
        return image;
      })().catch(error => {
        throw new Error('Cannot load bitmap page ' + file + ' · ' + String(error));
      });
      fontPageLoads.set(file, pending);
    }
    return pending;
  }

  async function validateFontPages(faceFonts: Font[]) {
    for (const font of faceFonts) {
      let check = fontChecks.get(font);
      if (!check) {
        check = (async () => {
          for (const file of font.pages.values()) {
            if (!file) throw new Error('Bitmap font references an undefined page: ' + font.file);
            await loadFontPage(file);
          }
          for (const glyph of font.glyphs.values()) {
            const file = font.pages.get(glyph.page);
            if (!file) throw new Error('Bitmap font references an undefined page: ' + font.file);
            const image = fontPages.get(file)!;
            const {x, y, width, height} = glyph;
            if (![x, y, width, height].every(value => Number.isInteger(value) && value >= 0) ||
              x + width > image.width || y + height > image.height) {
              throw new Error('Bitmap glyph U+' + glyph.id.toString(16).toUpperCase() + ' out of bounds: ' + file);
            }
          }
        })();
        fontChecks.set(font, check);
      }
      await check;
    }
  }

  function readSprites(xml: string, fallback = false) {
    const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
    if (root.tagName !== 'Sprites') throw new Error('Invalid Portraits.xml');
    const keys = [...new Set([...portraitRegions.keys(), ...loosePortraits.keys()])];
    for (const node of root.children) {
      if (!node.tagName.startsWith('portrait_')) continue;
      const key = node.tagName.slice(9).toLowerCase();
      if (fallback && sprites.has(key)) continue;
      const inherited = sprites.get(key) ?? sprites.get((node.getAttribute('copy') ?? '').slice(9).toLowerCase());
      const base = node.getAttribute('path') ?? inherited?.path ?? '';
      const defaultDelay = Number(node.getAttribute('delay') ?? inherited?.delay ?? 0);
      const origin = node.querySelector(':scope > Origin, :scope > Justify, :scope > Center');
      const coordinate = (axis: string) => Number(origin?.getAttribute(axis) ?? (origin?.tagName === 'Center' ? 0.5 : 0));
      const sprite: Sprite = {path: base, delay: defaultDelay,
        textbox: node.getAttribute('textbox') ?? inherited?.textbox ?? 'default',
        size: Number(node.getAttribute('size') ?? inherited?.size ?? 160),
        origin: origin ? [coordinate('x'), coordinate('y')] : inherited?.origin ?? [0, 0],
        absoluteOrigin: origin ? origin.tagName === 'Origin' : inherited?.absoluteOrigin ?? false,
        animations: new Map(inherited?.animations)};
      for (const animation of node.children) {
        const id = animation.getAttribute('id')?.toLowerCase();
        if (!id || !['Anim', 'Loop'].includes(animation.tagName)) continue;
        const prefix = base + (animation.getAttribute('path') ?? '');
        const actual = new Map<number, string>();
        for (const key of keys) {
          if (!key.startsWith(prefix)) continue;
          const suffix = key.slice(prefix.length);
          if (suffix === '') actual.set(0, key);
          else if (/^\d+$/.test(suffix) && !actual.has(Number(suffix))) actual.set(Number(suffix), key);
        }
        const sequence = animationFrames(animation.getAttribute('frames') ?? '');
        const paths = (sequence.length ? sequence : [...actual.keys()].sort((a, b) => a - b))
          .map(index => actual.get(index) ?? '');
        const targets = animation.tagName === 'Loop' ? id : animation.getAttribute('goto') ?? '';
        const choices = targets.split(',').filter(Boolean).map(part => {
          const [target, weight = '1'] = part.trim().split(':');
          return {id: target.toLowerCase(), weight: Number(weight)};
        }).filter(choice => choice.weight > 0);
        sprite.animations.set(id, {paths, choices, delay: Number(animation.getAttribute('delay') ?? defaultDelay)});
      }
      sprites.set(key, sprite);
    }
  }

  function beginDuration(portrait: Portrait) {
    const animation = sprites.get(portrait.sprite)?.animations.get('begin_' + portrait.expression);
    return animation ? Math.max(0, animation.delay) * animation.paths.length : 0;
  }

  function random(seed: number) {
    let value = (seed ^ 0x6d2b79f5) | 0;
    value ^= value >>> 16;
    value = Math.imul(value, 0x45d9f3b);
    value ^= value >>> 16;
    return (value >>> 0) / 2 ** 32;
  }

  function frame(sprite: Sprite, animationId: string, seconds: number, seed: number): string | undefined {
    let id = animationId;
    let time = seconds;
    for (let cycle = 0; cycle < 4096; cycle++) {
      const anim = sprite.animations.get(id);
      if (!anim?.paths.length) return;
      if (anim.delay <= 0) return anim.paths[0];
      const duration = anim.delay * anim.paths.length;
      if (time < duration) return anim.paths[Math.max(0, Math.floor(time / anim.delay))];
      if (!anim.choices.length) return anim.paths.at(-1);
      if (anim.choices.length === 1 && anim.choices[0].id === id) {
        time %= duration;
        continue;
      }
      time -= duration;
      let roll = random(seed + cycle) * anim.choices.reduce((sum, choice) => sum + choice.weight, 0);
      for (const choice of anim.choices) {
        roll -= choice.weight;
        if (roll < 0) { id = choice.id; break; }
      }
    }
  }

  async function preloadPortraits(model: Score) {
    if (!hasPortraitAssets) return new Map<string, Image>();
    const required = new Set<string>(['textbox/default']);
    for (const page of model.pages) {
      for (const {pose} of page.poses) {
        const portrait = pose.portrait;
        if (!portrait) continue;
        const sprite = sprites.get(portrait.sprite);
        if (!sprite) { model.diagnostics.add('Unknown portrait: ' + portrait.sprite); continue; }
        required.add('textbox/' + sprite.textbox);
        const overlay = 'textbox/' + sprite.textbox + '_overlay';
        if (portraitRegions.has(overlay) || loosePortraits.has(overlay)) required.add(overlay);
        const seen = new Set<string>();
        const queue = ['begin_', 'idle_', 'talk_'].map(prefix => prefix + portrait.expression);
        if (!sprite.animations.has(queue[1]) && !sprite.animations.has(queue[2])) {
          model.diagnostics.add('Unknown expression: ' + portrait.sprite + ' ' + portrait.expression);
        }
        for (const id of queue) {
          if (seen.has(id)) continue;
          seen.add(id);
          const anim = sprite.animations.get(id);
          if (!anim) continue;
          for (const path of anim.paths) {
            if (path) required.add(path);
            else model.diagnostics.add('Missing frame: ' + portrait.sprite + ' ' + id);
          }
          queue.push(...anim.choices.map(choice => choice.id));
        }
      }
    }
    const loaded = await Promise.all([...required].map(async key => {
      const image = await portraitTexture(key, model.diagnostics);
      if (!image) model.diagnostics.add('Missing texture: ' + key);
      return image ? [[key, image] as const] : [];
    }));
    return new Map(loaded.flat());
  }

  async function portraitTexture(key: string, diagnostics?: Set<string>) {
    if (textures.has(key)) return textures.get(key);
    const loose = loosePortraits.get(key);
    const region = portraitRegions.get(key);
    if (loose) {
      try {
        const image = await createImageBitmap(await get(loose));
        portraitRegions.set(key, {file: loose, x: 0, y: 0, dx: 0, dy: 0,
          width: image.width, height: image.height, frameWidth: image.width, frameHeight: image.height});
        return image;
      } catch {
        diagnostics?.add('Cannot load mod texture: ' + key);
      }
    }
    if (region && region.file !== loose) {
      try {
        return await loadData(region.file, false);
      } catch { /* The caller handles the missing texture. */ }
    }
  }

  function portraitCatalog() {
    return [...sprites].map(([character, sprite]) => ({
      character,
      expressions: [...new Set([...sprite.animations.keys()].flatMap(id => {
        const match = /^(idle|talk|begin)_(.+)$/.exec(id);
        return match && !['blink', 'shake'].some(suffix => match[2].includes('_' + suffix)) ? [match[2]] : [];
      }))].sort((a, b) => a === 'normal' ? -1 : b === 'normal' ? 1 : a.localeCompare(b)),
    })).filter(item => item.expressions.length).sort((a, b) => a.character.localeCompare(b.character));
  }

  async function portraitThumbnail(character: string, expression: string) {
    const sprite = sprites.get(character);
    const key = ['idle_', 'talk_', 'begin_'].map(prefix => sprite?.animations.get(prefix + expression)?.paths.find(Boolean)).find(Boolean);
    if (!key) return undefined;
    const image = await portraitTexture(key);
    const region = portraitRegions.get(key);
    if (!image || !region) return undefined;
    const side = 96;
    const scale = side / Math.max(region.frameWidth, region.frameHeight);
    const thumb = surface(side, side);
    const paint = thumb.getContext('2d')!;
    paint.translate((side - region.frameWidth * scale) / 2, (side - region.frameHeight * scale) / 2);
    paint.scale(scale, scale);
    drawRegion(paint, image, region, 0, 0);
    return thumb.toDataURL('image/png');
  }

  function paintTexture(key: string, x: number, y: number) {
    const region = portraitRegions.get(key);
    const image = textures.get(key);
    if (!region || !image) return false;
    drawRegion(ctx, image, region, x, y);
    return true;
  }

  function paintBox(key: string) {
    const region = portraitRegions.get(key);
    return region && paintTexture(key, (1688 - region.frameWidth) / 2, (272 - region.frameHeight) / 2);
  }

  function glyphTile(key: string, width: number, height: number, fill: (paint: CanvasRenderingContext2D) => void) {
    const cached = glyphTiles.get(key);
    if (cached) return cached;
    const image = surface(width, height);
    fill(image.getContext('2d')!);
    const bytes = width * height * 4;
    if (bytes <= glyphTileBudget) {
      while (glyphTiles.size >= 4096 || glyphTileBytes + bytes > glyphTileBudget) {
        const [oldKey, oldImage] = glyphTiles.entries().next().value!;
        glyphTiles.delete(oldKey);
        glyphTileBytes -= oldImage.width * oldImage.height * 4;
      }
      glyphTileBytes += bytes;
      glyphTiles.set(key, image);
    }
    return image;
  }

  function tile(glyph: Pick<Glyph, 'emoji' | 'metric' | 'color'>, size: Font, font: Font) {
    if (glyph.emoji) {
      const emoji = emojis.get(glyph.emoji)!;
      if (!emoji.monochrome) return {image: emoji.image!, metric: glyph.metric, size: font.size};
      const source = emoji.image!;
      const image = glyphTile('emoji/' + glyph.emoji + '/' + glyph.color, source.width, source.height, paint => {
        paint.drawImage(source, 0, 0);
        paint.globalCompositeOperation = 'source-in';
        paint.fillStyle = glyph.color;
        paint.fillRect(0, 0, source.width, source.height);
      });
      return {image, metric: glyph.metric, size: font.size};
    }
    const scaled = size.glyphs.get(glyph.metric.id);
    const source = scaled ? size : font;
    const metric = scaled ?? glyph.metric;
    const image = bitmapTile(source, metric, glyph.color);
    return image && {image, metric, size: source.size};
  }

  function bitmapTile(font: Font, metric: Metric, color: string) {
    const page = fontPages.get(font.pages.get(metric.page)!);
    if (!page || !metric.width || !metric.height) return;
    const key = [font.file, metric.id, color].join('/');
    return glyphTile(key, metric.width, metric.height, paint => {
      paint.drawImage(page, metric.x, metric.y, metric.width, metric.height, 0, 0, metric.width, metric.height);
      paint.globalCompositeOperation = 'source-in';
      paint.fillStyle = color;
      paint.fillRect(0, 0, metric.width, metric.height);
    });
  }

  async function renderFontSample(face: string, size: number, characters: string[], existing: boolean) {
    const font = selectFont(fonts, face, size);
    await validateFontPages([font]);
    const generated = new Set(characters.map(character => character.codePointAt(0)!));
    const added = [...generated].flatMap(id => font.glyphs.get(id) ?? []);
    const firstExisting = existing ? [...font.glyphs.values()].find(metric =>
      metric.width && metric.height && !generated.has(metric.id) && Number.isInteger(metric.id) && metric.id > 32 && metric.id <= 0x10ffff) : undefined;
    const newInk = added.filter(metric => metric.width && metric.height);
    const metrics = [...(firstExisting ? [firstExisting] : []), ...newInk, ...added.filter(metric => !metric.width || !metric.height)].slice(0, 12);
    let x = 0, left = 0, right = 0, top = 0, bottom = font.lineHeight;
    const placed = metrics.map((metric, index) => {
      const position = x + metric.dx;
      x += metric.advance + (metric.kerning.get(metrics[index + 1]?.id) ?? 0);
      left = Math.min(left, position);
      right = Math.max(right, position + metric.width, x);
      top = Math.min(top, metric.dy);
      bottom = Math.max(bottom, metric.dy + metric.height);
      return {metric, position};
    });
    const padding = 18;
    const scale = Math.min(2.5, (canvas.width - 2 * padding) / Math.max(1, right - left), 84 / Math.max(1, bottom - top));
    canvas.height = Math.ceil((bottom - top) * scale) + 2 * padding;
    ctx.imageSmoothingEnabled = false;
    for (const {metric, position} of placed) {
      const image = bitmapTile(font, metric, '#fff');
      if (image) ctx.drawImage(image, padding + (position - left) * scale, padding + (metric.dy - top) * scale,
        metric.width * scale, metric.height * scale);
    }
    return String.fromCodePoint(...metrics.map(metric => metric.id));
  }

  function render(now: number, rawNow = now) {
    if (!compiled) return;
    const {score, font, faceFonts, requestedSize} = compiled;
    const page = score.pages[pageIndex];
    if (playing) {
      elapsed = Math.min(page.end + 0.125, elapsed + Math.max(0, now - lastUpdate) / 1000);
      if (elapsed >= page.end + 0.125) {
        playing = false;
        idleTime = now;
      }
    }
    lastUpdate = now;
    visibleGlyphs.length = 0;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(56, 64);
    const pose = portraitAt(page, elapsed);
    const heldTime = !playing && elapsed >= page.end + 0.125 ? (now - idleTime) / 1000 : 0;
    const rawTick = Math.floor(rawNow / 50);
    const caseInterval = caseTick !== undefined && rawTick !== caseTick;
    caseTick = rawTick;
    const effectTime = page.clockOrigin + elapsed + heldTime;
    const portrait = pose.portrait;
    const sprite = portrait && sprites.get(portrait.sprite);
    const box = 'textbox/' + (sprite ? sprite.textbox : 'default');
    if (!paintBox(box) && !paintBox('textbox/default')) {
      ctx.fillStyle = '#292332';
      ctx.beginPath();
      ctx.roundRect(0, 0, 1688, 272, 14);
      ctx.fill();
    }
    const right = Boolean(portrait?.right);
    if (portrait && sprite) {
      const begin = elapsed < pose.beginUntil;
      const time = (begin ? elapsed - pose.since : elapsed - pose.animationSince) + heldTime;
      const expression = portrait.expression;
      const mode = begin ? 'begin_' : pose.talking ? 'talk_' : 'idle_';
      const spriteFrame = frame(sprite, mode + expression, time, pose.seed) ||
        frame(sprite, 'idle_' + expression, time, 0);
      const region = spriteFrame && portraitRegions.get(spriteFrame);
      if (spriteFrame && region) {
        const spriteScale = 216 / sprite.size;
        const x = sprite.origin[0] * (sprite.absoluteOrigin ? 1 : region.frameWidth);
        const y = sprite.origin[1] * (sprite.absoluteOrigin ? 1 : region.frameHeight);
        ctx.save();
        ctx.translate(right ? 1552 : 136, 136);
        ctx.scale(spriteScale * (right !== portrait.flip ? -1 : 1), spriteScale * (portrait.upsideDown ? -1 : 1));
        paintTexture(spriteFrame, -x, -y);
        ctx.restore();
      }
      ctx.save();
      if (right) { ctx.translate(1688, 0); ctx.scale(-1, 1); }
      paintBox(box + '_overlay');
      ctx.restore();
    }
    const textScale = page.lines >= 4 ? 0.75 : 1;
    const availableWidth = portrait && sprite ? score.maxWidth : 1688 - score.padding * 2;
    const left = score.padding + (sprite && !right ? 256 : 0) + (availableWidth - page.width * textScale) / 2;
    const top = score.padding + (score.slotHeight - page.height * textScale) / 2;
    for (const [index, glyph] of page.glyphs.entries()) {
      if (glyph.at > elapsed) break;
      const fade = Math.min(1, (elapsed - glyph.at) * 8);
      const effectScale = glyph.scale * textScale * (glyph.impact ? 2 - fade : 1);
      const size = fontAtSize(faceFonts, Math.fround(requestedSize * effectScale));
      if (fade <= 0 || effectScale === 0) continue;
      let display: DisplayMetric | undefined;
      let shift = 0;
      if (glyph.substitution) {
        const bucket = substitutionBucket(size);
        if (glyph.substitution.kind === 'obfuscate') {
          display = bucket.choose(glyph, drawRandom);
        } else {
          if (caseInterval) caseSelections.set(glyph, drawRandom() < 0.5);
          const lower = caseSelections.get(glyph);
          if (lower !== undefined) display = bucket.changeCase(glyph, lower);
        }
        if (display) shift = bucket.advanceDifference(glyph, display) / 2;
        // The authored bitmap owns the target, even when the substitute is blank or wider.
        const original = glyph.emoji ? undefined : size.glyphs.get(glyph.metric.id);
        const metric = original ?? glyph.metric;
        const factor = requestedSize / (original ? size.size : font.size) * effectScale;
        addHit(glyph, index, left + glyph.x * textScale + metric.dx * factor,
          top + glyph.y * textScale + metric.dy * factor, metric.width * factor, metric.height * factor);
      }
      const texture = display ? tile({metric: display, emoji: display.emoji, color: glyph.color}, size, size) : tile(glyph, size, font);
      if (!texture) continue;
      const drawScale = requestedSize / texture.size * effectScale;
      const tick = Math.floor(effectTime * 20);
      const noise = tick * 1009 + glyph.index * 2;
      const shakeX = glyph.shake ? (Math.floor(random(noise) * 3) - 1) * 2 : 0;
      const shakeY = glyph.shake ? (Math.floor(random(noise + 1) * 3) - 1) * 2 : 0;
      const wave = glyph.wave ? Math.sin(glyph.index * 0.25 + effectTime * 8) * 4 : 0;
      ctx.globalAlpha = fade;
      const x = left + (glyph.x - shift) * textScale + (texture.metric.dx + shakeX) * drawScale;
      const y = top + glyph.y * textScale + (texture.metric.dy + shakeY + wave - 8 * (1 - fade)) * drawScale;
      const width = texture.metric.width * drawScale;
      const height = texture.metric.height * drawScale;
      if (drawScale < 0) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(-1, -1);
        ctx.drawImage(texture.image, 0, 0, -width, -height);
        ctx.restore();
      } else {
        ctx.drawImage(texture.image, x, y, width, height);
      }
      if (!glyph.substitution) addHit(glyph, index, x, y, width, height);
    }
    ctx.restore();
  }

  function addHit(glyph: Glyph, index: number, x: number, y: number, width: number, height: number) {
    if (glyph.character.trim()) visibleGlyphs.push({x: Math.min(x, x + width) + 56, y: Math.min(y, y + height) + 64,
      width: Math.abs(width), height: Math.abs(height), glyph: index, time: glyph.at});
  }

  async function loadAssets(manifest: PreviewAssetManifest, fontsOnly = false) {
    if (loadedAssets || loadingAssets) throw new Error('Create a new preview to change its asset set');
    loadingAssets = true;
    try {
      const layers = (manifest.layers ?? []).map((layer, index) => ({...layer, prefix: '/layers/' + index}));
      async function loadFont(file: string, prefix: string) {
        const font = readFont(await (await get(prefix + '/fonts/' + assetPath(file))).text(), file);
        const directory = file.slice(0, file.lastIndexOf('/') + 1);
        for (const [id, page] of font.pages) {
          font.pages.set(id, page ? directory + page.replaceAll('\\', '/') : '');
        }
        return font;
      }
      const base = (await Promise.all(manifest.fonts.map(async file => {
        try {return await loadFont(file, '');}
        catch (error) {
          if (!fontsOnly) throw error;
          fontLayerFailed = true;
          return undefined;
        }
      }))).filter((font): font is Font => font !== undefined);
      const mod = [];
      for (const layer of layers) {
        for (const file of layer.fonts) {
          try {
            mod.push(await loadFont(file, layer.prefix));
          } catch {
            fontLayerFailed = true;
            assetDiagnostics.add(layer.label + ' · Cannot load bitmap font ' + file);
          }
        }
        for (const file of layer.guiTextures ?? []) {
          guiTextures.set(file.replace(/\.[^.]+$/, ''), layer.prefix + '/gui/' + assetPath(file));
        }
        for (const file of layer.portraits) {
          loosePortraits.set(file.replace(/\.png$/i, ''), layer.prefix + '/portraits/' + assetPath(file));
        }
      }
      fontSources = [...base, ...mod].map(({file, face, size, baseline, lineHeight}) => ({file, face, size, baseline, lineHeight}));
      fonts = mergeFontLayers(base, mod);
      if (manifest.content) {
        try {
          guiRegions = readAtlas(new Uint8Array(await (await get('/atlas/Gui.meta')).arrayBuffer()), true);
          for (const [key, region] of guiRegions) {
            if (key.startsWith('emoji/')) registerEmoji(key.slice(6), {region});
          }
        } catch { /* Loose mod emoji can still be used without the vanilla GUI atlas. */ }
        if (!fontsOnly) {
          try {
            portraitRegions = readAtlas(new Uint8Array(await (await get('/atlas/Portraits.meta')).arrayBuffer()), false);
            readSprites(await (await get('/portraits')).text());
          } catch {
            assetDiagnostics.add('Vanilla portrait assets are unavailable.');
          }
        }
      }
      for (const layer of layers) {
        for (const file of layer.emojis ?? []) {
          registerEmoji(file.replace(/\.png$/i, ''), {path: layer.prefix + '/emoji/' + assetPath(file)});
        }
        if (!fontsOnly && layer.portraitXml) {
          try { readSprites(await (await get(layer.prefix + '/portraits.xml')).text()); }
          catch { assetDiagnostics.add(layer.label + ' · Cannot load Portraits.xml'); }
        }
      }
      // Without an active map, use map-specific banks for additional portrait IDs.
      for (const layer of fontsOnly ? [] : layers.slice().reverse()) {
        for (const file of (layer.portraitDefinitions ?? []).slice().sort()) {
          try { readSprites(await (await get(layer.prefix + '/portrait-definitions/' + assetPath(file))).text(), true); }
          catch { assetDiagnostics.add(layer.label + ' · Cannot load ' + file); }
        }
      }
      hasPortraitAssets = sprites.size > 0;
      loadedAssets = true;
    } finally {
      loadingAssets = false;
    }
  }

  const hasEmoji = (name: string) => emojis.has(name);

  async function glyphCoverage(language: Pick<Language, 'face' | 'size'>): Promise<GlyphCoverage | undefined> {
    // An unreadable layer may contain a missing glyph. Treat its coverage as unknown.
    if (!loadedAssets || fontLayerFailed) return;
    let font: Font;
    try {font = selectFont(fonts, language.face, language.size);}
    catch {return;}
    let check = coverageChecks.get(font);
    if (!check) {
      check = (async () => {
        try {await validateFontPages(fonts.filter(item => item.face === font.face));}
        catch {return;}
        const sources = fontSources.filter(source => source.face === font.face && source.size === font.size);
        const baseline = font.baseline;
        const target = baseline !== undefined && Number.isInteger(baseline) && baseline >= 0 && baseline <= font.lineHeight
          && sources.length && sources.every(source => source.file === font.file && source.lineHeight === font.lineHeight &&
            (source.baseline === undefined || source.baseline === baseline))
          && fontSources.every(source => source.file !== font.file || source.face === font.face && source.size === font.size)
          ? {virtualPath: 'Dialog/' + font.file, face: font.face, logicalSize: font.size, baseline, lineHeight: font.lineHeight}
          : undefined;
        return {glyphs: font.glyphs, emoji: hasEmoji, target,
          replacements: async (language: Language, id: string) => (await layoutDialogue(language, id, {})).replacementIssues};
      })();
      coverageChecks.set(font, check);
    }
    return check;
  }

  async function buildLayout(language: Language, id: string, context: PreviewContext): Promise<CompiledDialogue> {
    if (!loadedAssets) throw new Error('Load preview assets before compiling dialogue');
    if (!language.entries.has(id.toLowerCase())) throw new Error('Unknown dialogue ID: ' + id);
    const font = selectFont(fonts, language.face, language.size);
    const faceFonts = fonts.filter(item => item.face === font.face).sort((a, b) => a.size - b.size);
    await validateFontPages(faceFonts);
    const requested = new Set<Promise<void>>();
    const errors = new Set<string>();
    const build = () => compile(language, id, font, beginDuration, context, name => {
      const emoji = emojis.get(name);
      if (emoji && !emoji.image) {
        emoji.loading ??= loadEmoji(emoji).catch(() => {});
        requested.add(emoji.loading);
        errors.add(name);
      }
      return emoji?.image;
    });
    let score = build();
    if (requested.size) {
      await Promise.all(requested);
      errors.clear();
      score = build();
    }
    for (const name of errors) score.diagnostics.add('Cannot load emoji: ' + name);
    for (const note of assetDiagnostics) score.diagnostics.add(note);
    let issues: ReplacementIssue[] = [];
    if (score.pages.some(page => page.glyphs.some(g => g.substitution))) {
      const needsEmoji = score.pages.some(page => page.glyphs.some(g => g.substitution &&
        (g.emoji || (g.substitution.kind === 'obfuscate' && !g.substitution.full) ||
          ((g.metric.id & 0xffff) >= 0xe000 && (g.metric.id & 0xffff) <= 0xf8ff))));
      if (needsEmoji && emojis.size) await prepareReplacementEmojis(score, faceFonts);
      issues = replacementIssues(score.pages, faceFonts, language.size, substitutionBucket);
      for (const issue of issues) score.diagnostics.add('Replacement unavailable; showing authored glyph: ' + issue.character);
    }
    return {score, font, faceFonts, requestedSize: language.size, replacementIssues: issues};
  }

  const layouts = new WeakMap<Language, Map<string, Promise<CompiledDialogue>>>();
  async function layoutDialogue(language: Language, id: string, context: PreviewContext) {
    if (!loadedAssets) throw new Error('Load preview assets before compiling dialogue');
    let cache = layouts.get(language);
    if (!cache) layouts.set(language, cache = new Map());
    const key = JSON.stringify([id.toLowerCase(), context.playerName, context.theoSisterName,
      context.theoSisterDefaultName, context.theoSisterAlternateName]);
    let pending = cache.get(key);
    if (!pending) {
      if (cache.size >= 12) cache.delete(cache.keys().next().value!);
      pending = buildLayout(language, id, context);
    }
    cache.delete(key);
    cache.set(key, pending);
    try {
      const layout = await pending;
      // Portrait preload and language comparison add diagnostics to each presentation.
      return {...layout, score: {...layout.score, diagnostics: new Set(layout.score.diagnostics)}};
    } catch (error) {
      if (cache.get(key) === pending) cache.delete(key);
      throw error;
    }
  }

  async function prepareDialogue(language: Language, id: string, context: PreviewContext) {
    const start = performance.now();
    const result = await layoutDialogue(language, id, context);
    recordTiming('compile and layout', performance.now() - start);
    const portraits = await preloadPortraits(result.score);
    return {dialogue: result, portraits};
  }

  async function compileDialogue(language: Language, id: string, context: PreviewContext = {}) {
    return (await prepareDialogue(language, id, context)).dialogue;
  }

  async function updateDialogue(language: Language, id: string, context: PreviewContext = {}, isCurrent = () => true) {
    const request = ++revision;
    const next = await prepareDialogue(language, id, context);
    if (request !== revision || !isCurrent()) return undefined;
    // The user can still navigate the displayed score while assets load.
    // Sample playback immediately before replacing it.
    const previous = state();
    textures = next.portraits;
    compiled = next.dialogue;
    playing = false;
    seek({page: 0, time: 0});
    return {score: compiled.score, previous};
  }

  function seek(position: PlaybackPosition, now = performance.now()) {
    const page = compiled?.score.pages[position.page];
    if (!page || !Number.isFinite(position.time)) throw new RangeError('Invalid playback position');
    visibleGlyphs.length = 0;
    caseTick = undefined;
    caseSelections = new WeakMap();
    pageIndex = position.page;
    elapsed = Math.max(0, Math.min(page.end + 0.125, position.time));
    lastUpdate = idleTime = now;
  }

  function play(now = performance.now()) {
    if (!compiled || state().finished) return;
    lastUpdate = now;
    playing = true;
  }

  function pause(now = performance.now(), rawNow = now) {
    if (playing) render(now, rawNow);
    playing = false;
  }

  function state() {
    const page = compiled?.score.pages[pageIndex];
    return {page: pageIndex, time: elapsed, playing, finished: Boolean(page && elapsed >= page.end + 0.125)};
  }

  function needsFrame() {
    const page = compiled?.score.pages[pageIndex];
    if (!page) return false;
    if (playing) return true;
    if (elapsed < page.end + 0.125) return false;
    if (page.glyphs.some(glyph => glyph.at < elapsed && (glyph.wave || glyph.shake || glyph.substitution && glyph.scale !== 0))) return true;
    const pose = portraitAt(page, elapsed);
    const portrait = pose.portrait;
    const sprite = portrait && sprites.get(portrait.sprite);
    if (!portrait || !sprite) return false;
    const animation = sprite.animations.get('idle_' + portrait.expression);
    return Boolean(animation && animation.delay > 0 &&
      (animation.paths.some(path => path !== animation.paths[0]) ||
        animation.choices.some(choice => choice.id !== 'idle_' + portrait.expression)));
  }

  function hitTest(x: number, y: number) {
    const hit = visibleGlyphs.findLast(glyph => x >= glyph.x && x < glyph.x + glyph.width &&
      y >= glyph.y && y < glyph.y + glyph.height);
    const origin = hit && compiled?.score.pages[pageIndex].glyphs[hit.glyph].origin;
    return hit && origin ? {page: pageIndex, glyph: hit.glyph, time: hit.time, origin} : undefined;
  }

  return {loadAssets, glyphCoverage, hasEmoji, fontSources: () => fontSources, renderFontSample, compileDialogue, updateDialogue, render, play, pause, seek, state, hitTest, portraitCatalog, portraitThumbnail, layoutDialogue, needsFrame,
    cancelUpdate() { revision++; },
    get score() { return compiled?.score; },
    get hasPortraitAssets() { return hasPortraitAssets; },
  };
}
