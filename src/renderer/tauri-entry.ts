import { invoke } from '@tauri-apps/api/core';
import type { EditorBridge, LanguageFiles } from '../shared.ts';
import { migrateShortcuts, validatedShortcuts } from './format.ts';
import { defaultAppearance, parseAppearance } from '../theme.ts';

type LanguageHeader = Pick<LanguageFiles, 'sourceId' | 'vanillaId' | 'revision'> & {
  length: number;
  vanillaLength: number | null;
  dependencies: { sourceId: string; label: string; length: number }[];
  resourceNotes: string[];
};

async function command<T>(name: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>) {
  try {
    return await invoke<T>(name, args, headers ? { headers } : undefined);
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}

let generation: string | undefined;
let dirtyUpdates = Promise.resolve();
const bridge: EditorBridge = {
  async preferences() {
    const prefs = await command<Awaited<ReturnType<EditorBridge['preferences']>>>('preferences');
    let shortcuts = {};
    try {
      shortcuts = prefs.shortcutVersion === 2
        ? validatedShortcuts(prefs.shortcuts ?? undefined)
        : migrateShortcuts(prefs.shortcuts ?? undefined);
    } catch { /* A stale binding should not discard recent projects. */ }
    return {
      ...prefs, shortcuts,
      appearance: prefs.appearanceVersion === 2 ? parseAppearance(prefs.appearance) : defaultAppearance,
    };
  },
  pickDirectory: kind => command('pick_directory', { kind }),
  pickResource: kind => command('pick_resource', { kind }),
  async openProject(paths, context) {
    const info = await command<Awaited<ReturnType<EditorBridge['openProject']>>>('open_project', { paths, context });
    generation = info.id;
    return info;
  },
  setUiLanguage: uiLanguage => command('set_preferences', { patch: { uiLanguage } }),
  setAppearance: appearance => command('set_preferences', { patch: { appearance: parseAppearance(appearance) } }),
  setContext: (context, shortcuts, contentPath) => command('set_preferences', {
    patch: { context, shortcuts: shortcuts === undefined ? undefined : validatedShortcuts(shortcuts), contentPath },
  }),
  async readLanguage(project, filename) {
    const frame = await command<ArrayBuffer>('read_language', { project, filename });
    if (!(frame instanceof ArrayBuffer) || frame.byteLength < 4) throw new Error('Invalid language response.');
    const offset = 4 + new DataView(frame).getUint32(0, true);
    if (offset > frame.byteLength) throw new Error('Invalid language response header.');
    const { length, vanillaLength, dependencies, ...header }: LanguageHeader =
      JSON.parse(new TextDecoder().decode(new Uint8Array(frame, 4, offset - 4)));
    let cursor = offset;
    const take = (size: number) => {
      if (!Number.isSafeInteger(size) || size < 0 || cursor + size > frame.byteLength) {
        throw new Error('Invalid language response length.');
      }
      const view = new Uint8Array(frame, cursor, size);
      cursor += size;
      return view;
    };
    const bytes = take(length);
    const vanilla = vanillaLength === null ? undefined : take(vanillaLength);
    const layers = dependencies.map(({ length, ...layer }) => ({ ...layer, bytes: take(length) }));
    if (cursor !== frame.byteLength) throw new Error('Invalid language response length.');
    return { ...header, bytes, vanilla, dependencies: layers };
  },
  async readAsset(project, path) {
    const frame = await command<ArrayBuffer>('read_asset', { project, path });
    if (!(frame instanceof ArrayBuffer)) throw new Error('Invalid asset response.');
    return frame.byteLength ? new Uint8Array(frame, 1) : undefined;
  },
  saveLanguage: (project, filename, revision, bytes) => command('save_language', bytes, {
    'x-editor-project': project, 'x-editor-filename': encodeURIComponent(filename), 'x-editor-revision': revision,
  }),
  setDirty(dirty) {
    const project = generation;
    dirtyUpdates = dirtyUpdates.then(() => command<void>('set_dirty', { project, dirty }))
      .catch(error => console.error(error));
  },
  async confirmDiscard(scope) {
    await dirtyUpdates;
    return command('confirm_discard', { scope });
  },
};

window.editor = bridge;
void import('./index.tsx');
