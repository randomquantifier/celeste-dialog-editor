import {access, readdir, readFile, stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname, join} from 'node:path';
import {DialogueDocument} from '../../src/core/document.ts';
import {findContent} from '../../src/main/project.ts';

export const realResources = process.env.CELESTE_TEST_REAL === '1';

export class MissingPrerequisite extends Error {}

export async function readable(path, label = path) {
  if (!path) throw new MissingPrerequisite(label + ' was not supplied');
  try {
    await access(path, constants.R_OK);
  } catch (error) {
    throw new MissingPrerequisite(label + ' is unavailable (' + (error.code ?? error.message) + ')');
  }
}

export async function gameContent(path, label = 'CELESTE_CONTENT_DIR') {
  await readable(path, label);
  let content;
  try {
    content = await findContent(path);
  } catch (error) {
    throw new MissingPrerequisite('Celeste Content not found: ' + error.message);
  }
  await Promise.all(['Gui.meta', 'Portraits.meta'].map(file => readable(join(content, 'Graphics', 'Atlases', file))));
  const fonts = await readdir(join(content, 'Dialog', 'Fonts')).catch(() => []);
  if (!fonts.some(file => /\.fnt$/i.test(file))) throw new MissingPrerequisite('Installed bitmap font definitions are unavailable');
  return content;
}

export async function dialogueFile(mod, filename = 'English.txt') {
  await readable(mod, 'Unpacked mod');
  if (!(await stat(mod)).isDirectory()) throw new MissingPrerequisite('Unpacked mod is not a directory: ' + mod);
  const dialog = join(mod, 'Dialog');
  const entries = await readdir(dialog).catch(() => []);
  const name = entries.find(file => file.toLowerCase() === filename.toLowerCase());
  if (!name) throw new MissingPrerequisite(mod + ' needs Dialog/' + filename);
  const path = join(dialog, name);
  await readable(path);
  return path;
}

export async function requireDialogueIds(path, ids) {
  const document = DialogueDocument.fromBytes(path, await readFile(path));
  for (const id of ids) {
    if (id && !document.getEntry(id)) throw new MissingPrerequisite(path + ' is missing dialogue ID ' + id);
  }
}

export async function optionalCheck(label, check) {
  try {
    return await check();
  } catch (error) {
    if (!(error instanceof MissingPrerequisite)) throw error;
    console.log('SKIP ' + label + ' (missing prerequisite): ' + error.message);
  }
}

export function installedMods(content) {
  return join(dirname(content), 'Mods');
}

export async function testPrerequisites(context, check) {
  try {
    return await check();
  } catch (error) {
    if (!(error instanceof MissingPrerequisite)) throw error;
    context.skip('Missing prerequisite: ' + error.message);
  }
}
