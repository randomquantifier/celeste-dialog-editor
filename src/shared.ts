import type {UiLanguage} from './i18n.ts';
import type {Appearance} from './theme.ts';
import type {PreviewAssetManifest} from './core/engine.ts';
import type {Shortcuts} from './renderer/format.ts';
import type {PreviewContext} from './core/dialogue.ts';
import type {UiScale} from './ui-scale.ts';
import type {BitmapFontTarget} from './core/glyphs.ts';

export type ProjectPaths = {content: string; mod: string; extras?: string[]};
export type Preferences = {recent: ProjectPaths[]; contentPath?: string; context: PreviewContext; shortcuts?: Shortcuts; shortcutVersion?: number; appearance?: Appearance; appearanceVersion?: number; uiLanguage?: UiLanguage; uiScale?: UiScale};
export type IdTemplateSuggestions = {mapPaths: string[]; collabId?: string | null};
export type ProjectInfo = {id: string; paths: ProjectPaths; languages: string[]; manifest: PreviewAssetManifest; dependencyWarnings?: string[]; discoveryLog?: string[]; idTemplateSuggestions?: IdTemplateSuggestions};
export type LanguageFiles = {sourceId: string; bytes: Uint8Array; revision: string; resourceRevision?: string; vanilla?: Uint8Array; vanillaId: string; resourceNotes?: string[]; dependencies?: {sourceId: string; label?: string; bytes: Uint8Array}[]};
export type FileMenuItem = {id: string; label: string; enabled: boolean};
export type FileMenu = {title: string; items: FileMenuItem[]; recent: FileMenuItem[]};
export type FontPresetId = 'japanese' | 'korean' | 'simplified-chinese' | 'russian';
export type FontPreset = {
  id: FontPresetId;
  label: string;
  family: string;
  status: 'downloadRequired' | 'ready' | 'invalidCache' | 'unverified' | 'licensingUnavailable';
  version: string | null;
  downloadBytes: number | null;
  license: string | null;
};
export type FontDownloadStatus =
  | {state: 'checking' | 'verifying' | 'cancelling' | 'cancelled' | 'ready'}
  | {state: 'downloading'; received: number; total: number}
  | {state: 'failed'; message: string};
export type LocalOutline = {
  id: string;
  name: string;
  faces: {index: number; family: string; style: string; format: 'trueType' | 'cff'; version: string | null}[];
};
export type FontAssetStamp = {route: string; digest: string | null};
export type FontGenerationRequest = {
  project: string;
  language?: {filename: string; revision: string; resourceRevision: string};
  assets: FontAssetStamp[];
  outline: {kind: 'preset'; id: FontPresetId} | {kind: 'local'; id: string; faceIndex: number};
  mode: {kind: 'supplement'; target: BitmapFontTarget} | {kind: 'standalone'; name: string; logicalSize: number};
  characters: string[];
  covered: string[];
  kerningPairs: [string, string][];
};
export type FontGenerationStatus =
  | {state: 'generating'; progress: {phase: 'measure' | 'kerning' | 'rasterize' | 'pack' | 'encode'; completed: number; total: number} | null}
  | {state: 'completed'; virtualPath: string; pages: string[]; generated: number; glyphs: string[]; unsupported: string[]}
  | {state: 'failed'; message: string};
export type FontInstallReview = {token: string; virtualPath: string; extendsExisting: boolean; pages: number};
export type FontSourcesBridge = {
  listPresets(): Promise<FontPreset[]>;
  startDownload(id: FontPresetId): Promise<FontDownloadStatus>;
  downloadStatus(id: FontPresetId): Promise<FontDownloadStatus | null>;
  cancelDownload(id: FontPresetId): Promise<FontDownloadStatus | null>;
  pickLocal(): Promise<LocalOutline | null>;
  presetForTarget(target: BitmapFontTarget): Promise<FontPresetId | null>;
  readAsset(project: string, path: string): Promise<{digest: string; bytes: Uint8Array} | null>;
  generate(request: FontGenerationRequest): Promise<string>;
  generationStatus(id: string): Promise<FontGenerationStatus | null>;
  discardGeneration(id: string): Promise<void>;
  readStagedAsset(id: string, path: string): Promise<Uint8Array>;
  exportZip(id: string): Promise<boolean>;
  reviewInstall(id: string): Promise<FontInstallReview>;
  install(id: string, token: string): Promise<void>;
};
export type EditorBridge = {
  fontSources?: FontSourcesBridge;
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
  setDirty?(dirty: boolean): void;
  confirmDiscard(scope?: 'project' | 'file'): Promise<boolean>;
};
