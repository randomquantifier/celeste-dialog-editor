export type Region = {
  file: string; x: number; y: number; width: number; height: number;
  dx: number; dy: number; frameWidth: number; frameHeight: number;
};

export function readAtlas(bytes: Uint8Array, packed: boolean): Map<string, Region> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  const i16 = () => { const value = view.getInt16(offset, true); offset += 2; return value; };
  const string = () => {
    let length = 0;
    for (let shift = 0; ; shift += 7) {
      if (offset >= bytes.length || shift >= 28) throw new Error('Invalid atlas string');
      const byte = bytes[offset++];
      length |= (byte & 127) << shift;
      if (byte < 128) break;
    }
    if (offset + length > bytes.length) throw new Error('Truncated atlas string');
    const value = new TextDecoder().decode(bytes.subarray(offset, offset + length));
    offset += length;
    return value.replaceAll('\\', '/');
  };
  offset += 4;
  string(); // Packer command line
  offset += 4;
  const regions = new Map<string, Region>();
  const groups = i16();
  for (let group = 0; group < groups; group++) {
    const sheet = string();
    const count = i16();
    for (let index = 0; index < count; index++) {
      const key = string();
      const x = i16(), y = i16(), width = i16(), height = i16();
      const dx = -i16(), dy = -i16(), frameWidth = i16(), frameHeight = i16();
      regions.set(key, {
        file: (packed ? sheet : sheet + '/' + key) + '.data',
        x: packed ? x : 0, y: packed ? y : 0, width, height, dx, dy, frameWidth, frameHeight,
      });
    }
  }
  if (offset < bytes.length && string() === 'LINKS') {
    const count = i16();
    for (let index = 0; index < count; index++) {
      const alias = string();
      const dest = regions.get(string());
      if (dest) regions.set(alias, dest);
    }
  }
  return regions;
}

export function decodeData(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  if (bytes[8] > 1 || width <= 0 || height <= 0 || width * height > 32_000_000) throw new Error('Invalid texture header');
  const hasAlpha = bytes[8] === 1;
  const rgba = new Uint8ClampedArray(width * height * 4);
  let cursor = 9;
  for (let pixel = 0; pixel < width * height;) {
    const count = bytes[cursor++];
    const alpha = hasAlpha ? bytes[cursor++] : 255;
    if (!count || pixel + count > width * height || alpha === undefined) throw new Error('Invalid texture run');
    if (!alpha) { pixel += count; continue; }
    if (cursor + 3 > bytes.length) throw new Error('Truncated texture run');
    const blue = bytes[cursor++], green = bytes[cursor++], red = bytes[cursor++];
    // Packer data is premultiplied. ImageData expects straight alpha.
    const unpremultiply = 255 / alpha;
    for (let i = 0; i < count; i++, pixel++) {
      rgba[pixel * 4] = red * unpremultiply;
      rgba[pixel * 4 + 1] = green * unpremultiply;
      rgba[pixel * 4 + 2] = blue * unpremultiply;
      rgba[pixel * 4 + 3] = alpha;
    }
  }
  return {width, height, rgba};
}

export function animationFrames(spec: string): number[] {
  return spec.split(',').flatMap(part => {
    const item = /^(\d+)(?:([*-])(\d+))?$/.exec(part.trim());
    if (!item) return [];
    const first = Number(item[1]);
    const last = Number(item[3]);
    if (item[2] === '*') return Array(Math.min(last, 10000)).fill(first);
    if (item[2] === '-') {
      return Array.from({length: Math.min(Math.abs(last - first) + 1, 10000)},
        (_, index) => first + index * (last < first ? -1 : 1));
    }
    return [first];
  });
}
