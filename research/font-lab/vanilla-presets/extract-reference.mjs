import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

const [content, root, repo] = process.argv.slice(2);
const {readAtlas, decodeData} = await import(pathToFileURL(join(repo, 'src/core/atlas.ts')));
const {readFont} = await import(pathToFileURL(join(repo, 'src/core/dialogue.ts')));
const atlasRoute = 'Graphics/Atlases/Gui.meta';
const atlas = readFileSync(join(content, atlasRoute));
const regions = readAtlas(atlas, true);
const sheets = new Map();
const hash = data => createHash('sha256').update(data).digest('hex');
for (const [font, config] of Object.entries({
  japanese:'japanese-noto', korean:'korean-noto', russian:'russian-noto', renogare64:'renogare', renogare192:'renogare',
})) {
  const output = join(root, 'reference', font);
  mkdirSync(output, {recursive:true});
  const descriptorPath = 'Dialog/Fonts/' + font + '.fnt';
  const configPath = 'Dialog/Fonts/configs/' + config + '.bmfc';
  const descriptor = readFileSync(join(content, descriptorPath));
  const bmfc = readFileSync(join(content, configPath));
  writeFileSync(join(output, font + '.fnt'), descriptor);
  writeFileSync(join(output, config + '.bmfc'), bmfc);
  const parsed = readFont(descriptor.toString('utf8'), descriptorPath);
  const result = {font: parsed.face, path: descriptorPath, size: parsed.size, glyphs: parsed.glyphs.size,
    sourceHashes: {[descriptorPath]:hash(descriptor), [configPath]:hash(bmfc), [atlasRoute]:hash(atlas)}, pages:[]};
  for (const page of new Set([...parsed.pages.values()])) {
    const region = regions.get(page.replace(/\.png$/i, ''));
    const dest = join(output, page);
    if (!region) {
      const source = 'Dialog/Fonts/' + page;
      const bytes = readFileSync(join(content, source));
      writeFileSync(dest, bytes);
      result.sourceHashes[source] = hash(bytes);
      result.pages.push({page, source, mode:'loose PNG'});
      continue;
    }
    const source = 'Graphics/Atlases/' + region.file;
    if (!sheets.has(source)) {
      const bytes = readFileSync(join(content, source));
      sheets.set(source, {sha256:hash(bytes), ...decodeData(bytes)});
    }
    const sheet = sheets.get(source);
    if (region.x < 0 || region.y < 0 || region.x+region.width > sheet.width || region.y+region.height > sheet.height) {
      throw new Error('Out of bounds for ' + page);
    }
    const {frameWidth:w, frameHeight:h, dx, dy} = region;
    const rgba = Buffer.alloc(w*h*4);
    for (let y = Math.max(0,-dy); y < Math.min(region.height,h-dy); y++) {
      const xStart = Math.max(0,-dx), xEnd = Math.min(region.width,w-dx);
      const from = ((region.y+y)*sheet.width + region.x + xStart)*4;
      rgba.set(sheet.rgba.subarray(from,from+(xEnd-xStart)*4), ((y+dy)*w+dx+xStart)*4);
    }
    execFileSync('python3', ['-B','-c','import sys; from PIL import Image; Image.frombytes("RGBA", tuple(map(int, sys.argv[1:3])), sys.stdin.buffer.read()).save(sys.argv[3])',String(w),String(h),dest], {input:rgba});
    result.sourceHashes[source] = sheet.sha256;
    result.pages.push({page, source, region, mode:'packed GUI region restored onto original frame', sha256:hash(readFileSync(dest))});
  }
  writeFileSync(join(output,'provenance.json'), JSON.stringify(result,null,2)+'\n');
  console.log(font, result.size, result.glyphs, result.pages.map(({page,mode,region})=>[page,mode,region?.frameWidth,region?.frameHeight]));
}
