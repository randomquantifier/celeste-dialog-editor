import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {lstat, mkdir, readFile, realpath, rm, rmdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {addFixtureFont, addFontCompatibilityFixture, addFontGeneratorFixture, addFontLabFixture, createContent, createMod} from './support/fixtures.mjs';
import {processClosed, stopProcess, withTestDirectory} from './support/process.mjs';
import {optionalCheck, readable} from './support/real-resources.mjs';

if (process.platform !== 'darwin') {
  console.log('SKIP packaged Tauri functional test: macOS WKWebView is required');
  process.exit(0);
}
const foreground = process.argv.includes('--foreground');
const repo = fileURLToPath(new URL('..', import.meta.url));
const target = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
const targetDir = resolve(repo, process.env.CELESTE_TAURI_TEST_TARGET_DIR || 'src-tauri/target/functional-test');
const bundle = join(targetDir, target, 'release/bundle/macos/Celeste Dialogue Functional Test.app');
assert.notEqual(targetDir, join(repo, 'src-tauri/target'), 'Test binaries must use a separate Cargo target directory');

const original = '\uFEFF# generated\r\nFIRST=[MADELINE left normal]Hello，friend！{break}Again？\r\nSECOND=Untouched，entry.\r\n' +
  'SPACING=Hello,world!How are you?{break}Hello , world{break}Wait!Really?\r\n' +
  'NUMBERS=3.14 1,000 12:30 https://example.com/a,b?x=1\r\n' +
  'COMMAND_CASE=Hello {anchor Sideways}{s wide}{break extra}{trigger 0}{silent_trigger 3}{^ X}{/^}{femto_obfuscated X}{femto_caseshift extra}{unsupported X}\r\n' +
  'DUP=Shadowed text\r\ndUp=Active text\r\nREF_ONLY=Needs translation\r\nINHERITED=Own\r\nBLANK=English text\r\nSAME=Identical\r\nOVERRIDE=Own\r\n';
const french = 'FIRST=Bonjour, ami.\r\nDUP=Identifiant commun\r\nBLANK=\r\nSAME=Identical\r\nOVERRIDE=Modification\r\n';
const expected = original.replace('Hello，friend！{break}Again？', 'Hello, friend!{break}Again?');
const encode = text => Buffer.concat([Buffer.from([255, 254]), Buffer.from(text.replace(/^\uFEFF/, ''), 'utf16le')]);

async function run(root, phase = 'project', exit) {
  const env = {...process.env, CELESTE_FUNCTIONAL_TEST_ROOT: root};
  if (foreground && !['font-sources', 'fidelity', 'font-generator'].includes(phase)) env.CELESTE_TEST_FOREGROUND = '1';
  else delete env.CELESTE_TEST_FOREGROUND;
  if (exit) env.CELESTE_TEST_EXIT = exit;
  else delete env.CELESTE_TEST_EXIT;
  if (phase === 'fidelity') env.CELESTE_TEST_FIDELITY = '1';
  else delete env.CELESTE_TEST_FIDELITY;
  delete env.CELESTE_FUNCTIONAL_TEST_RESTART;
  delete env.CELESTE_FUNCTIONAL_TEST_EMPTY;
  delete env.CELESTE_FUNCTIONAL_TEST_FONTS;
  delete env.CELESTE_FUNCTIONAL_TEST_FONT_LAB;
  delete env.CELESTE_FUNCTIONAL_TEST_FONT_SOURCES;
  delete env.CELESTE_FUNCTIONAL_TEST_FONT_GENERATOR;
  delete env.CELESTE_FONT_LAB_RESULTS;
  if (phase === 'restart') env.CELESTE_FUNCTIONAL_TEST_RESTART = '1';
  if (phase === 'empty') env.CELESTE_FUNCTIONAL_TEST_EMPTY = '1';
  if (phase === 'fonts') env.CELESTE_FUNCTIONAL_TEST_FONTS = '1';
  if (phase === 'font-lab') env.CELESTE_FUNCTIONAL_TEST_FONT_LAB = '1';
  if (phase === 'font-sources') env.CELESTE_FUNCTIONAL_TEST_FONT_SOURCES = '1';
  if (phase === 'font-generator') env.CELESTE_FUNCTIONAL_TEST_FONT_GENERATOR = '1';
  const child = spawn(join(bundle, 'Contents/MacOS/celeste-dialog-tauri'), ['-ApplePersistenceIgnoreState', 'YES'],
    {cwd: root, env, stdio: ['ignore', 'pipe', 'pipe']});
  const closed = processClosed(child);
  let output = '';
  let launchError;
  child.on('error', error => {launchError = error;});
  for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => {output += bytes;});
  const timeout = setTimeout(() => child.kill('SIGKILL'), 45000);
  try {
    const status = await closed;
    if (launchError) throw launchError;
    if (exit) {
      assert.equal(status.code, 0, exit + '\n' + output);
      const clean = exit.endsWith('-clean');
      assert.equal(output.includes('exit sheet visible'), !clean, exit + '\n' + output);
      if (clean || exit.endsWith('-discard')) {
        assert.match(output, clean ? /exit check false/ : /exit check true/);
        assert.doesNotMatch(output, /CELESTE_FUNCTIONAL_RESULT/);
        console.log('PASS packaged Tauri WKWebView — ' + exit + ' terminated normally');
        return;
      }
    }
    const result = /^CELESTE_FUNCTIONAL_RESULT (.+)$/m.exec(output);
    assert.ok(result, 'Tauri functional probe did not report: ' + JSON.stringify(status) + '\n' + output);
    const report = JSON.parse(result[1]);
    assert.equal(report.ok, true, report.error ?? output);
    assert.equal(status.code, 0, output);
    console.log('PASS packaged Tauri WKWebView — ' + report.phase);
  } finally {
    clearTimeout(timeout);
    await stopProcess(child, closed);
  }
}

await withTestDirectory('celeste-tauri-functional-', async directory => {
  const root = await realpath(directory);
  const content = await createContent(root);
  const dependency = join(content, '..', 'Mods', 'FixtureDependency');
  await addFixtureFont(dependency);
  await writeFile(join(dependency, 'Dialog', 'French.txt'), 'INHERITED=Inherited translation\nOVERRIDE=Layer override\n');
  const spanish = 'FIRST=Hola.\r\n';
  const mod = await createMod(root, 'Review Mod', {'English.txt': encode(original), 'French.txt': french, 'Spanish.txt': spanish}, ['FixtureDependency']);
  const profile = join(root, 'Profile');
  await mkdir(profile);
  const prefs = join(profile, 'editor-preferences.json');
  await Promise.all([
    mkdir(join(mod, 'Maps', '2021FixtureCollab', '1-Spring'), {recursive: true}),
    writeFile(join(root, '.celeste-test-owned'), ''),
    writeFile(prefs, JSON.stringify({recent: [], context: {}, uiLanguage: 'en'})),
  ]);

  await writeFile(join(mod, 'Maps', '2021FixtureCollab', '1-Spring', 'Entry.bin'), 'Synthetic map path fixture');

  await mkdir(targetDir, {recursive: true});
  const lock = join(targetDir, '.celeste-functional-lock');
  await mkdir(lock);
  try {
    try {
      await lstat(bundle);
      throw new Error('A test bundle already exists at ' + bundle + '. Choose a different CELESTE_TAURI_TEST_TARGET_DIR to preserve it.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      execFileSync(join(repo, 'node_modules/.bin/tauri'),
        ['build', '--ci', '--target', target, '--bundles', 'app', '--features', 'functional-test',
          '--config', 'tests/tauri/tauri.conf.json', '--', '--locked'],
        {cwd: repo, env: {...process.env, CARGO_TARGET_DIR: targetDir, APPLE_SIGNING_IDENTITY: '-'}, stdio: 'inherit'});
      const identity = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print CFBundleIdentifier', join(bundle, 'Contents/Info.plist')],
        {encoding: 'utf8'}).trim();
      assert.equal(identity, 'io.github.randomquantifier.celeste-dialog-functional-test');
      await run(root, 'font-sources');
      if (process.env.CELESTE_TAURI_FONT_SOURCES_ONLY === '1') return;
      const english = join(mod, 'Dialog/English.txt');
      const authored = encode('FIRST={.50}Hi{+ second }{future tag}\r\nSECOND=OK');
      await writeFile(english, authored);
      await writeFile(prefs, JSON.stringify({recent: [{content, mod}], context: {}, uiLanguage: 'en'}));
      await run(root, 'fidelity');
      assert.deepEqual(await readFile(english), authored);
      await writeFile(english, encode(original));
      await addFontGeneratorFixture(content, dependency, mod);
      const generatorFile = join(mod, 'Dialog/Generator.txt');
      const originalGenerator = await readFile(generatorFile);
      const generatorOutline = await readFile(join(repo, 'src-tauri/tests/fixtures/fontgen/fixture.otc'));
      await writeFile(join(profile, 'font-generator.otc'), generatorOutline);
      await writeFile(prefs, JSON.stringify({recent: [{content, mod}], context: {}, uiLanguage: 'en'}));
      await run(root, 'font-generator');
      assert.deepEqual(await readFile(generatorFile), originalGenerator);
      const installed = await readFile(join(mod, 'Dialog/Fonts/chinese.fnt'), 'utf8');
      assert.match(installed, /id="84"/);
      assert.match(installed, /id="131072"/);
      for (const [, page] of installed.matchAll(/file="([^"]+\.png)"/g)) {
        const data = await readFile(join(mod, 'Dialog/Fonts', page));
        assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      }
      const zip = join(profile, 'generated-font.zip');
      const entries = execFileSync('unzip', ['-Z1', zip], {encoding: 'utf8'}).trim().split('\n');
      assert.equal(entries[0], 'Dialog/Fonts/chinese.fnt');
      assert.match(entries[1], /^Dialog\/Fonts\/cde-font-[0-9a-f]+_00\.png$/);
      assert.equal(entries.length, 2);
      assert.match(execFileSync('unzip', ['-p', zip, entries[0]], {encoding: 'utf8'}), /id="131072"/);
      if (process.env.CELESTE_TAURI_FONT_GENERATOR_ONLY === '1') return;
      await writeFile(prefs, JSON.stringify({recent: [], context: {}, uiLanguage: 'en'}));
      if (!foreground) {
        console.log('SKIP AppKit shortcuts, exit sheets, project/restart and focus tests require --foreground');
        return;
      }
      await run(root, 'empty');
      await writeFile(prefs, JSON.stringify({recent: [{content, mod}], context: {}, uiLanguage: 'en'}));
      for (const scenario of ['quit-immediate', 'quit-delayed', 'quit-held', 'quit-failed', 'quit-unknown',
        'close-held', 'exit-immediate', 'quit-discard', 'close-clean', 'quit-clean']) {
        await run(root, 'project', scenario);
        assert.deepEqual(await readFile(join(mod, 'Dialog/English.txt')), encode(original));
      }
      await run(root);
      assert.deepEqual(await readFile(join(mod, 'Dialog/English.txt')), encode(expected));
      assert.equal(await readFile(join(mod, 'Dialog/French.txt'), 'utf8'), french);
      assert.equal(await readFile(join(mod, 'Dialog/Spanish.txt'), 'utf8'), spanish);
      const saved = JSON.parse(await readFile(prefs, 'utf8'));
      assert.equal(saved.uiLanguage, 'zh-CN');
      assert.deepEqual(saved.recent.map(({content, mod}) => [content, mod]), [[content, mod]]);
      await run(root, 'restart');
      await addFontCompatibilityFixture(content, mod);
      await writeFile(prefs, JSON.stringify({recent: [{content, mod}], context: {}, uiLanguage: 'en'}));
      await run(root, 'fonts');
      assert.match(await readFile(join(mod, 'Dialog/Unicode Inherited.txt'), 'utf8'), /\{\^ 2\}𐀀\{\/\^\}/);
      assert.match(await readFile(join(mod, 'Dialog/Effects Check.txt'), 'utf8'), /\{femto_obfuscated 0 full\}K/);
      if (process.env.CELESTE_FONT_LAB_RESULTS) {
        const results = resolve(process.env.CELESTE_FONT_LAB_RESULTS);
        const available = await optionalCheck('font lab WKWebView', async () => {
          await Promise.all(['base', 'round1', 'round2', 'otc-face-1'].map(folder =>
            readable(join(results, folder, 'Dialog/Fonts/font-lab.fnt'))));
          return true;
        });
        if (available) {
          await addFontLabFixture(results, content, mod);
          await writeFile(prefs, JSON.stringify({recent: [{content, mod}], context: {}, uiLanguage: 'en'}));
          await run(root, 'font-lab');
        }
      }
    } finally {
      // Only this specific bundle, known absent before this test, is disposable.
      await rm(bundle, {recursive: true, force: true, maxRetries: 3});
    }
  } finally {
    await rmdir(lock);
  }
});
