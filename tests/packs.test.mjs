import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {compatible, discoverMetadata, discoverPacks, parseModules, resolvePacks, validAssetName} from '../src/main/packs.ts';
import {openProject} from '../src/main/project.ts';
import {compile, readFont} from '../src/core/dialogue.ts';
import {LanguageSession} from '../src/renderer/session.ts';

function zip(entries) {
  const chunks = [], directory = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const filename = Buffer.from(name), bytes = Buffer.from(value);
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (~crc) >>> 0;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, filename, bytes);
    directory.push(central, filename);
    offset += local.length + filename.length + bytes.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, central, end]);
}

test('required and optional modules resolve by name, report duplicates, gaps, cycles and version mismatches', () => {
  const pack = (path, yaml) => ({path, modules: parseModules(yaml), assets: new Map(), read: async () => undefined});
  const active = pack('active', '- Name: Active\n  Dependencies: [{Name: Pack, Version: 1.2}, {Name: Missing}, {Name: Wrong, Version: 2.0}]\n  OptionalDependencies: [{Name: Optional}, {Name: Absent}]');
  const low = pack('low.zip', '- Name: Pack\n  Version: 1.1');
  const high = pack('custom.zip', '- Name: Pack\n  Version: 1.5\n  Dependencies: [{Name: Grandchild}]');
  const grand = pack('grand.zip', '- Name: Grandchild\n  Dependencies: [{Name: Pack}]');
  const optional = pack('optional', '- Name: Optional');
  const wrong = pack('wrong', '- Name: Wrong\n  Version: 3.0');
  const extra = pack('manual.zip', '');
  const result = resolvePacks(active, [low, high, grand, optional, wrong], [extra]);
  assert.deepEqual(result.layers.map(item => item.path), ['grand.zip','custom.zip','optional','manual.zip','active']);
  assert.match(result.diagnostics.join('\n'), /Duplicate module Pack/);
  assert.match(result.diagnostics.join('\n'), /Dependency cycle/);
  assert.match(result.diagnostics.join('\n'), /Missing dependency Missing/);
  assert.match(result.diagnostics.join('\n'), /Wrong requires 2.0/);
  assert.doesNotMatch(result.diagnostics.join('\n'), /Absent/);
  assert.equal(compatible('1.2.0', '1.2'), false);
  assert.equal(compatible('1.2', '0.0.0'), true);
});

test('ZIP dependency resources are read lazily by indexed paths and editable dialogue wins over dependencies', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'dialogue-packs-'));
  context.after(() => rm(folder, {recursive:true, force:true}));
  const content = join(folder, 'Content'), mod = join(folder, 'Active'), extra = join(folder, 'Extra.zip');
  async function file(path, data) {await mkdir(dirname(path), {recursive:true}); await writeFile(path, data);}
  const portrait = 'Graphics/Atlases/Portraits/custom/normal00.png';
  const badComment = Buffer.concat([zip([['everest.yaml', '- Name: Unrelated']]), Buffer.of(0)]);
  const badAfterMetadata = zip([['everest.yaml','- Name: LaterBroken'], ['Dialog/English.txt','NO=unread']]);
  const central = badAfterMetadata.readUInt32LE(badAfterMetadata.length - 6);
  badAfterMetadata.writeUInt32LE(0, central + 46 + 'everest.yaml'.length);
  await Promise.all([
    file(join(content, 'Dialog', 'English.txt'), 'LANGUAGE=english,English\nFONT=Renogare,64\nVANILLA=base\n'), mkdir(join(content, 'Graphics'), {recursive:true}),
    file(join(mod, 'everest.yaml'), '- Name: Active\n  Dependencies: [{Name: InternalName, Version: 1.0}, {Name: MissingGameplay}, {Name: LaterBroken}]'),
    file(join(mod, 'Dialog', 'English.txt'), 'EDITABLE={+DEPENDENCY}\nSHARED=active\n'),
    file(join(folder, 'Mods', 'filename-unrelated.zip'), zip([
      ['Effects/Source\\Common.fxh','unrelated Windows-style member'],
      ['everest.yaml','- Name: InternalName\n  Version: 1.3\n  Dependencies: [{Name: Transitive}]'],
      ['Dialog/English.txt','DEPENDENCY={+NESTED}\nSHARED=zip\nFONT=Unknown,64\n'], ['Dialog/Fonts/Custom.fnt','font XML'],
      ['Graphics/Portraits.xml','<Sprites/>'],
      ['Graphics/Maps/Nested/Portraits.xml','<Sprites/>'],
      ['Graphics/Atlases/Gui/emoji/phone.png','emoji bytes'], [portrait.replaceAll('/', '\\'),'original dependency pixels'],
      ['Graphics/Atlases/Portraits/custom/../../../../Dialog/English.txt','unsafe alias'],
      ['Graphics/Atlases/Portraits/textbox/custom.png','box'], ['unrelated.dll','unread'],
    ])),
    file(join(folder, 'Mods', 'grand', 'everest.yaml'), '- Name: Transitive'),
    file(join(folder, 'Mods', 'grand', 'Dialog', 'English.txt'), 'NESTED=from grandchild\n'),
    file(extra, zip([[portrait,'newest pixels']])),
    file(join(folder, 'Mods', 'unsafe.zip'), zip([['../evil.png','bad']])),
    file(join(folder, 'Mods', 'Unrelated.zip'), badComment),
    file(join(folder, 'Mods', 'LaterBroken.zip'), badAfterMetadata),
  ]);
  const discovered = await discoverMetadata(join(folder, 'Mods', 'LaterBroken.zip'));
  assert.equal(discovered.modules[0].name, 'LaterBroken');
  assert.equal(discovered.issue, undefined);
  assert.equal('assets' in discovered, false);
  const assets = await discoverPacks(content, mod, [extra]);
  assert.ok(assets.discoveryLog.some(note => /Unrelated.zip.*Invalid comment length.*Expected: 1.*Found: 0/.test(note)));
  assert.ok(assets.warnings.some(note => /LaterBroken.zip.*Asset indexing failed.*central directory/i.test(note)));
  assert.ok(assets.warnings.some(note => note.includes('Missing dependency MissingGameplay')));
  assert.ok(!assets.warnings.some(note => note.includes('Unrelated.zip')));
  assert.equal(assets.layers[1].modules[0].name, 'InternalName');
  assert.equal(assets.layers[1].assets.has('unrelated.dll'), false);
  assert.equal(validAssetName('../evil.png'), false);
  assert.equal(validAssetName('x\\evil.png'), false);
  const project = await openProject({content, mod, extras:[extra]});
  assert.deepEqual(project.info.languages, ['English.txt']);
  assert.equal(project.info.manifest.layers[1].portraitXml, true);
  assert.deepEqual(project.info.manifest.layers[1].portraitDefinitions, ['Graphics/Maps/Nested/Portraits.xml']);
  assert.deepEqual(project.info.manifest.layers[1].emojis, ['phone.png']);
  assert.equal(Buffer.from(await project.readAsset('/layers/1/portrait-definitions/Graphics/Maps/Nested/Portraits.xml')).toString(), '<Sprites/>');
  assert.equal(Buffer.from(await project.readAsset('/layers/1/emoji/phone.png')).toString(), 'emoji bytes');
  assert.equal(await project.readAsset('/layers/1/emoji/../portraits.xml'), undefined);
  await assert.rejects(openProject({content, mod: join(folder, 'Mods', 'filename-unrelated.zip')}), /Select a folder/);
  await assert.rejects(openProject({content, mod: join(folder, 'Mods')}), /Choose an unpacked mod folder/);
  assert.deepEqual(project.info.manifest.layers[1].fonts, ['Custom.fnt']);
  assert.equal(Buffer.from(await project.readAsset('/layers/1/portraits/custom/normal00.png')).toString(), 'original dependency pixels');
  assert.equal(Buffer.from(await project.readAsset('/layers/2/portraits/custom/normal00.png')).toString(), 'newest pixels');
  assert.equal(await project.readAsset('/layers/1/portraits/../unrelated.dll'), undefined);
  const session = new LanguageSession(await project.readLanguage('English.txt'));
  assert.equal(session.language().face, 'Renogare');
  assert.equal(session.language().entries.get('nested'), 'from grandchild');
  assert.equal(session.language().entries.get('dependency'), '{+NESTED}');
  assert.equal(session.language().entries.get('shared'), 'active');
  assert.ok(project.info.discoveryLog.some(note => note.includes('Unrelated.zip')));
  assert.ok(!project.info.dependencyWarnings.some(note => note.includes('Unrelated.zip')));
  const font = readFont('<font><info face="Renogare" size="64"/><common lineHeight="64"/><page id="0" file="x.png"/>' +
    '<char id="102" page="0" x="0" y="0" width="1" height="1" xoffset="0" yoffset="0" xadvance="15"/></font>', 'x.fnt');
  const preview = compile(session.language(), 'EDITABLE', font);
  assert.ok(preview.pages[0].glyphs.some(glyph => glyph.character === 'f'));
  assert.ok(![...preview.diagnostics].some(note => /MissingGameplay|Unrelated.zip|LaterBroken/.test(note)));
});


import {gameContent, installedMods, readable, realResources, testPrerequisites} from './support/real-resources.mjs';

test('installed CanvasContest resolves LuckyHelper 0.33.4 and logs Soupeline64 separately', {skip: !realResources && 'Set CELESTE_TEST_REAL=1 to opt in'}, async context => {
  const installedContent = await testPrerequisites(context, () => gameContent(process.env.CELESTE_CONTENT_DIR));
  if (!installedContent) return;
  const mods = installedMods(installedContent);
  const lucky = join(mods, '[Helper] LuckyHelper.zip');
  const soup = join(mods, 'Soupeline64.zip');
  const canvas = join(mods, 'CanvasContest');
  if (!await testPrerequisites(context, async () => {
    await Promise.all([lucky, soup, join(canvas, 'everest.yaml')].map(file => readable(file)));
    return true;
  })) return;
  const metadata = await discoverMetadata(lucky);
  assert.equal(metadata.issue, undefined);
  assert.equal(metadata.modules[0].name, 'LuckyHelper');
  assert.ok(compatible('0.32.4', metadata.modules[0].version));
  assert.equal(compatible('0.32.4', '0.33.4'), true);
  assert.equal(compatible('0.33.5', '0.33.4'), false);
  const project = await openProject({content: installedContent, mod: canvas});
  assert.ok(project.info.manifest.layers.some(layer => layer.label === 'LuckyHelper'));
  assert.ok(!project.info.manifest.layers.some(layer => layer.label === 'Soupeline64'));
  assert.ok(!project.info.dependencyWarnings.some(note => /Missing dependency LuckyHelper|Soupeline64/.test(note)));
  assert.ok(project.info.discoveryLog.some(note => /Soupeline64.zip.*Invalid comment length/.test(note)));
});
