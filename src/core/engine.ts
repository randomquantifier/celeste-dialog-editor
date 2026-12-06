import {recordTiming} from './performance.ts';
import {compile, mergeFontLayers, portraitAt, readFont, selectFont} from './dialogue.ts';
import type {Font, Glyph, Language, PlaybackPosition, Portrait, PreviewContext, Score} from './dialogue.ts';
import {animationFrames, decodeData, readAtlas} from './atlas.ts';
import type {Region} from './atlas.ts';
import type {GlyphCoverage} from './glyphs.ts';

export type PreviewAssetReader = (path: string) => Promise<Blob | undefined>;
export type AssetLayer = {label: string; fonts: string[]; portraits: string[]; portraitXml: boolean; portraitDefinitions?: string[]; emojis?: string[]};
export type PreviewAssetManifest = {
  layers?: AssetLayer[];
  fonts: string[];
  content: boolean;
  modFonts?: string[];
  modPortraits?: string[];
  modPortraitXml?: boolean;
};
export type CompiledDialogue = {score: Score; font: Font; faceFonts: Font[]};

export const assetPath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

type Animation = {paths: string[]; delay: number; choices: {id: string; weight: number}[]};
type Sprite = {path: string; delay: number; textbox: string; size: number; animations: Map<string, Animation>;
  origin: [number, number]; absoluteOrigin: boolean};
type Image = HTMLCanvasElement | ImageBitmap;
const glyphTileBudget = 32 * 1024 * 1024;
type EmojiAsset = {path?: string; region?: Region; monochrome: boolean; loading?: Promise<void>; image?: Image};
type GlyphBounds = {x: number; y: number; width: number; height: number; glyph: number; time: number};

export function createPreview(canvas: HTMLCanvasElement, readAsset: PreviewAssetReader) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D is unavailable');
  const ctx = context;
  const rawTextures = new Map<string, Promise<Image>>();
  const assetDiagnostics = new Set<string>();
  let textures = new Map<string, Image>();
  const sprites = new Map<string, Sprite>();
  const emojis = new Map<string, EmojiAsset>();
  let guiAtlas: Promise<Map<string, Region>> | undefined;
  const loosePortraits = new Map<string, string>();
  let portraitRegions = new Map<string, Region>();
  let fonts: Font[] = [];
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
  const visibleGlyphs: GlyphBounds[] = [];

  const glyphTiles = new Map<string, HTMLCanvasElement>();
  let glyphTileBytes = 0;
  const fontPages = new Map<string, Image>();
  const fontPageLoads = new Map<string, Promise<void>>();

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

  function loadGuiAtlas() {
    return guiAtlas ??= (async () => readAtlas(new Uint8Array(await (await get('/atlas/Gui.meta')).arrayBuffer()), true))();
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

  async function loadFontPages(available: Font[]) {
    const pageFiles = new Set(available.flatMap(item => [...item.pages.values()]));
    for (const file of pageFiles) {
      if (fontPages.has(file)) continue;
      let pending = fontPageLoads.get(file);
      if (!pending) {
        pending = (async () => {
          const path = file.startsWith('/') ? file : '/fonts/' + assetPath(file);
          const basename = decodeURIComponent(path.split('/').at(-1)!);
          let image: Image;
          try {
            image = await createImageBitmap(await get(path));
          } catch {
            if (path.startsWith('/mod/') || path.startsWith('/layers/')) throw new Error('Mod bitmap page missing: ' + basename);
            const region = (await loadGuiAtlas()).get(basename.replace(/\.[^.]+$/, ''));
            if (!region) throw new Error('Bitmap page missing: ' + file);
            image = surface(region.frameWidth, region.frameHeight);
            drawRegion(image.getContext('2d')!, await loadData(region.file), region, 0, 0);
          }
          fontPages.set(file, image);
        })().finally(() => fontPageLoads.delete(file));
        fontPageLoads.set(file, pending);
      }
      await pending;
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

  function tile(glyph: Glyph, size: Font, font: Font) {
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
    const metric = size.glyphs.get(glyph.metric.id) ?? glyph.metric;
    const page = fontPages.get((size.glyphs.has(metric.id) ? size : font).pages.get(metric.page)!);
    if (!page || !metric.width || !metric.height) return;
    const key = [size.file, metric.id, glyph.color].join('/');
    const image = glyphTile(key, metric.width, metric.height, paint => {
      paint.drawImage(page, metric.x, metric.y, metric.width, metric.height, 0, 0, metric.width, metric.height);
      paint.globalCompositeOperation = 'source-in';
      paint.fillStyle = glyph.color;
      paint.fillRect(0, 0, metric.width, metric.height);
    });
    return {image, metric, size: size.glyphs.has(metric.id) ? size.size : font.size};
  }

  function render(now: number) {
    if (!compiled) return;
    const {score, font, faceFonts} = compiled;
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
      const size = faceFonts.find(item => item.size >= font.size * effectScale) ?? faceFonts.at(-1)!;
      const texture = tile(glyph, size, font);
      if (!texture || fade <= 0) continue;
      const drawScale = font.size / texture.size * effectScale;
      const tick = Math.floor(effectTime * 20);
      const noise = tick * 1009 + glyph.index * 2;
      const shakeX = glyph.shake ? (Math.floor(random(noise) * 3) - 1) * 2 : 0;
      const shakeY = glyph.shake ? (Math.floor(random(noise + 1) * 3) - 1) * 2 : 0;
      const wave = glyph.wave ? Math.sin(glyph.index * 0.25 + effectTime * 8) * 4 : 0;
      ctx.globalAlpha = fade;
      const x = left + glyph.x * textScale + (texture.metric.dx + shakeX) * drawScale;
      const y = top + glyph.y * textScale + (texture.metric.dy + shakeY + wave - 8 * (1 - fade)) * drawScale;
      const width = texture.metric.width * drawScale;
      const height = texture.metric.height * drawScale;
      ctx.drawImage(texture.image, x, y, width, height);
      if (glyph.character.trim()) visibleGlyphs.push({x: x + 56, y: y + 64, width, height, glyph: index, time: glyph.at});
    }
    ctx.restore();
  }

  async function loadAssets(manifest: PreviewAssetManifest) {
    if (loadedAssets || loadingAssets) throw new Error('Create a new preview to change its asset set');
    loadingAssets = true;
    try {
      const layers = manifest.layers
        ? manifest.layers.map((layer, index) => ({...layer, prefix: '/layers/' + index}))
        : [{label: 'Active mod', prefix: '/mod', fonts: manifest.modFonts ?? [],
            portraits: manifest.modPortraits ?? [], portraitXml: Boolean(manifest.modPortraitXml)}];
      const base = await Promise.all(manifest.fonts.map(async file =>
        readFont(await (await get('/fonts/' + assetPath(file))).text(), file)));
      const mod = [];
      for (const layer of layers) {
        for (const file of layer.fonts) {
          const path = layer.prefix + '/fonts/' + assetPath(file);
          try {
            const font = readFont(await (await get(path)).text(), path);
            const directory = file.split('/').slice(0, -1).join('/');
            for (const [id, page] of font.pages) {
              const relative = [directory, page.replaceAll('\\', '/')].filter(Boolean).join('/');
              font.pages.set(id, layer.prefix + '/fonts/' + assetPath(relative));
            }
            mod.push(font);
          } catch {
            fontLayerFailed = true;
            assetDiagnostics.add(layer.label + ' · Cannot load bitmap font ' + file);
          }
        }
        for (const file of layer.portraits) {
          loosePortraits.set(file.replace(/\.png$/i, ''), layer.prefix + '/portraits/' + assetPath(file));
        }
      }
      fonts = mergeFontLayers(base, mod);
      if (manifest.content) {
        try {
          for (const [key, region] of await loadGuiAtlas()) {
            if (key.startsWith('emoji/')) registerEmoji(key.slice(6), {region});
          }
        } catch { /* Loose mod emoji can still be used without the vanilla GUI atlas. */ }
        try {
          portraitRegions = readAtlas(new Uint8Array(await (await get('/atlas/Portraits.meta')).arrayBuffer()), false);
          readSprites(await (await get('/portraits')).text());
        } catch {
          assetDiagnostics.add('Vanilla portrait assets are unavailable.');
        }
      }
      for (const layer of layers) {
        for (const file of layer.emojis ?? []) {
          registerEmoji(file.replace(/\.png$/i, ''), {path: layer.prefix + '/emoji/' + assetPath(file)});
        }
        if (layer.portraitXml) {
          try { readSprites(await (await get(layer.prefix + '/portraits.xml')).text()); }
          catch { assetDiagnostics.add(layer.label + ' · Cannot load Portraits.xml'); }
        }
      }
      // Without an active map, use map-specific banks for additional portrait IDs.
      for (const layer of layers.slice().reverse()) {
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

  async function glyphCoverage(language: Pick<Language, 'face' | 'size'>): Promise<GlyphCoverage | undefined> {
    // An unreadable layer may contain a missing glyph. Treat its coverage as unknown.
    if (!loadedAssets || fontLayerFailed) return;
    let font: Font;
    try {font = selectFont(fonts, language.face, language.size);}
    catch {return;}
    let check = coverageChecks.get(font);
    if (!check) {
      check = (async () => {
        for (const metric of font.glyphs.values()) if (!font.pages.has(metric.page)) return;
        try {await loadFontPages([font]);}
        catch {return;}
        return {glyphs: font.glyphs, emoji: name => emojis.has(name)};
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
    return {score, font, faceFonts};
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
    const [, portraits] = await Promise.all([loadFontPages(result.faceFonts), preloadPortraits(result.score)]);
    return {dialogue: result, portraits};
  }

  async function compileDialogue(language: Language, id: string, context: PreviewContext = {}) {
    return (await prepareDialogue(language, id, context)).dialogue;
  }

  async function updateDialogue(language: Language, id: string, context: PreviewContext = {}, isCurrent = () => true) {
    const request = ++revision;
    const next = await prepareDialogue(language, id, context);
    if (request !== revision || !isCurrent()) return undefined;
    textures = next.portraits;
    compiled = next.dialogue;
    playing = false;
    seek({page: 0, time: 0});
    return compiled.score;
  }

  function seek(position: PlaybackPosition, now = performance.now()) {
    const page = compiled?.score.pages[position.page];
    if (!page || !Number.isFinite(position.time)) throw new RangeError('Invalid playback position');
    visibleGlyphs.length = 0;
    pageIndex = position.page;
    elapsed = Math.max(0, Math.min(page.end + 0.125, position.time));
    lastUpdate = idleTime = now;
  }

  function play(now = performance.now()) {
    if (!compiled || state().finished) return;
    lastUpdate = now;
    playing = true;
  }

  function pause(now = performance.now()) {
    if (playing) render(now);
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
    if (page.glyphs.some(glyph => glyph.at < elapsed && (glyph.wave || glyph.shake))) return true;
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

  return {loadAssets, glyphCoverage, compileDialogue, updateDialogue, render, play, pause, seek, state, hitTest, portraitCatalog, portraitThumbnail, layoutDialogue, needsFrame,
    cancelUpdate() { revision++; },
    get score() { return compiled?.score; },
    get hasPortraitAssets() { return hasPortraitAssets; },
  };
}
