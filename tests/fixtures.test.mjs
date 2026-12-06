import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readAtlas, decodeData} from '../src/core/atlas.ts';
import {readFont} from '../src/core/dialogue.ts';
import {openProject} from '../src/main/project.ts';
import {createContent, createMod} from './support/fixtures.mjs';
import {withTestDirectory} from './support/process.mjs';

test('generated Content serves bitmap glyphs, portraits, emoji and only the fixture dependency', async () => {
  await withTestDirectory('celeste-fixtures-', async root => {
    const content = await createContent(root);
    const mod = await createMod(root, 'Fixture Test', {'English.txt': 'TEST={+FIXTURE_GREETING}'}, ['FixtureDependency']);
    const project = await openProject({content, mod});
    assert.deepEqual(project.info.manifest.layers.map(layer => layer.label), ['FixtureDependency', 'FixtureTest']);
    const {dependencies} = await project.readLanguage('English.txt');
    assert.match(new TextDecoder().decode(dependencies[0].bytes), /FIXTURE_GREETING=Dependency text :fixture:/);
    const font = readFont(new TextDecoder().decode(await project.readAsset('/fonts/Fonts/fixture.fnt')), 'fixture.fnt');
    assert.equal(font.face, 'Renogare');
    assert.ok(font.glyphs.has('H'.codePointAt(0)));
    const gui = readAtlas(await project.readAsset('/atlas/Gui.meta'), true);
    const bitmap = decodeData(await project.readAsset('/atlas/' + gui.get('fixture-font').file));
    assert.ok(bitmap.rgba.some((value, index) => index % 4 === 3 && value === 255));
    assert.equal(gui.get('emoji/fixture').width, 18);
    const portraits = readAtlas(await project.readAsset('/atlas/Portraits.meta'), false);
    const sprite = decodeData(await project.readAsset('/atlas/' + portraits.get('madeline/normal0').file));
    assert.equal(sprite.width, 144);
  });
});
