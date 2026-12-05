import type {UiLanguage} from './i18n.ts';
import type {Appearance} from './theme.ts';
import type {PreviewAssetManifest} from './core/engine.ts';
import type {Shortcuts} from './renderer/format.ts';
import type {PreviewContext} from './core/dialogue.ts';
import type {UiScale} from './ui-scale.ts';

export type ProjectPaths = {content: string; mod: string; extras?: string[]};
export type Preferences = {recent: ProjectPaths[]; contentPath?: string; context: PreviewContext; shortcuts?: Shortcuts; shortcutVersion?: number; appearance?: Appearance; appearanceVersion?: number; uiLanguage?: UiLanguage; uiScale?: UiScale};
export type ProjectInfo = {id: string; paths: ProjectPaths; languages: string[]; manifest: PreviewAssetManifest; dependencyWarnings?: string[]; discoveryLog?: string[]};
export type LanguageFiles = {sourceId: string; bytes: Uint8Array; revision: string; vanilla?: Uint8Array; vanillaId: string; resourceNotes?: string[]; dependencies?: {sourceId: string; label?: string; bytes: Uint8Array}[]};
export type FileMenuItem = {id: string; label: string; enabled: boolean};
export type FileMenu = {title: string; items: FileMenuItem[]; recent: FileMenuItem[]};
export type EditorBridge = {
  syncFileMenu?(menu: FileMenu): Promise<void>;
  preferences(): Promise<Preferences>;
  pickDirectory(kind: 'content' | 'mod'): Promise<string | undefined>;
  pickResource(kind: 'folder' | 'zip'): Promise<string | undefined>;
  openProject(paths: ProjectPaths, context: PreviewContext): Promise<ProjectInfo>;
  setUiLanguage(language: UiLanguage): Promise<void>;
  setAppearance(appearance: Appearance): Promise<void>;
  setUiScale(scale: UiScale): Promise<void>;
  setContext(context: PreviewContext, shortcuts?: Shortcuts, contentPath?: string): Promise<void>;
  readLanguage(project: string, filename: string): Promise<LanguageFiles>;
  readAsset(project: string, path: string): Promise<Uint8Array | undefined>;
  saveLanguage(project: string, filename: string, revision: string, bytes: Uint8Array): Promise<{revision: string}>;
  setDirty(dirty: boolean): void;
  confirmDiscard(scope?: 'project' | 'file'): Promise<boolean>;
};
