import { invoke } from '@tauri-apps/api/core';
import type { EditorBridge, LanguageFiles } from '../shared.ts';
import { migrateShortcuts, validatedShortcuts } from './format.ts';
import { defaultAppearance, parseAppearance } from '../theme.ts';

type LanguageHeader = Pick<LanguageFiles, 'sourceId' | 'vanillaId' | 'revision' | 'resourceRevision'> & {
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

function normalizeBinaryResponse(value: unknown, label: string): ArrayBuffer {
  if (value instanceof ArrayBuffer) {
    return value;
  }

  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(
      value.buffer, value.byteOffset, value.byteLength
    );
    return Uint8Array.from(bytes).buffer;
  }

  if (Array.isArray(value) && value.every(
    byte => Number.isInteger(byte) && byte >= 0 && byte <= 255
  )) {
    return Uint8Array.from(value).buffer;
  }

  throw new Error(
    `Invalid ${label} response: unexpected IPC type ` +
    Object.prototype.toString.call(value)
  );
}

let generation: string | undefined;
let dirtyUpdates = Promise.resolve();
const bridge: EditorBridge = {
  fontSources: {
    listPresets: () => command('font_presets'),
    startDownload: id => command('start_font_download', { id }),
    downloadStatus: id => command('font_download_status', { id }),
    cancelDownload: id => command('cancel_font_download', { id }),
    pickLocal: () => command('pick_font_outline'),
    presetForTarget: target => command('font_preset_for_target', {target}),
    async readAsset(project, path) {
      const frame = normalizeBinaryResponse(await command('read_font_asset', {project, path}), 'font asset');
      if (!frame.byteLength) return null;
      if (frame.byteLength < 64) throw new Error('Invalid font asset response.');
      return {digest: new TextDecoder().decode(new Uint8Array(frame, 0, 64)), bytes: new Uint8Array(frame, 64)};
    },
    generate: request => command('start_font_generation', {request}),
    generationStatus: id => command('font_generation_status', {id}),
    discardGeneration: id => command('discard_font_generation', {id}),
    async readStagedAsset(id, path) {
      return new Uint8Array(normalizeBinaryResponse(await command('read_staged_font_asset', {id, path}), 'staged font asset'));
    },
    exportZip: id => command('export_staged_font_zip', {id}),
    reviewInstall: id => command('review_font_install', {id}),
    install: (id, token) => command('install_staged_font', {id, token}),
  },
  syncFileMenu: /mac/i.test(navigator.platform) ? menu => command('sync_file_menu', { menu }) : undefined,
  async preferences() {
    const prefs = await command<Awaited<ReturnType<EditorBridge['preferences']>>>('preferences');
    let shortcuts = {};
    try {
      shortcuts = prefs.shortcutVersion === 2
        ? validatedShortcuts(prefs.shortcuts ?? undefined, true)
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
  setUiScale: uiScale => command('set_preferences', { patch: { uiScale } }),
  setContext: (context, shortcuts, contentPath) => command('set_preferences', {
    patch: { context, shortcuts: shortcuts === undefined ? undefined : validatedShortcuts(shortcuts), contentPath },
  }),
  async readLanguage(project, filename) {
    const response = await command<unknown>('read_language', { project, filename });
    const frame = normalizeBinaryResponse(response, 'language');
    if (frame.byteLength < 4) throw new Error('Invalid language response: truncated frame.');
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
    const response = await command<unknown>('read_asset', { project, path });
    const frame = normalizeBinaryResponse(response, 'asset');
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
