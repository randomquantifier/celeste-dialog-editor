import {translate, uiLanguage} from '../i18n.ts';
import type {MenuItemConstructorOptions} from 'electron';
import {app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme} from 'electron';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {migrateShortcuts, validatedShortcuts} from '../renderer/format.ts';
import type {Shortcuts} from '../renderer/format.ts';
import {defaultAppearance, parseAppearance, selectedTheme} from '../theme.ts';
import {findContent, openProject} from './project.ts';
import type {Preferences, ProjectPaths} from '../shared.ts';
import type {PreviewContext} from '../core/dialogue.ts';
import {parseUiScale} from '../ui-scale.ts';

const backgroundTest = process.env.CELESTE_SMOKE_BACKGROUND === '1';
if (backgroundTest && process.platform === 'darwin') app.setActivationPolicy('prohibited');

const page = join(__dirname, 'index.html');
const pageUrl = pathToFileURL(page).href;
let window: BrowserWindow | undefined;
let project: Awaited<ReturnType<typeof openProject>> | undefined;
let preferences: Preferences = {recent: [], context: {}};
const authorized = {content: new Set<string>(), mod: new Set<string>()};
const authorizedResources = new Set<string>();
let dirty = false;
let confirmingClose = false;
let persist = Promise.resolve();
const appearanceVersion = 2;
const preferenceFile = () => join(app.getPath('userData'), 'editor-preferences.json');

function names(input: PreviewContext): PreviewContext {
  const value = (name: unknown) => typeof name === 'string' && name.length <= 200 ? name : undefined;
  return {playerName: value(input.playerName), theoSisterName: value(input.theoSisterName),
    theoSisterAlternateName: value(input.theoSisterAlternateName)};
}

async function initializePreferences() {
  try {
    const value = JSON.parse(await readFile(preferenceFile(), 'utf8')) as Preferences;
    let shortcuts: Shortcuts = {};
    try {shortcuts = value.shortcutVersion === 2 ? validatedShortcuts(value.shortcuts, true) : migrateShortcuts(value.shortcuts);}
    catch { /* A stale binding must not discard the recent projects. */ }
    preferences = {shortcutVersion: 2, recent: (Array.isArray(value.recent) ? value.recent : [])
      .filter(paths => typeof paths?.content === 'string' && typeof paths?.mod === 'string').slice(0, 8),
    contentPath: typeof value.contentPath === 'string' ? value.contentPath : undefined,
    context: names(value.context ?? {}), shortcuts, appearance: parseAppearance(value.appearance),
    appearanceVersion: value.appearanceVersion, uiLanguage: uiLanguage(value.uiLanguage), uiScale: parseUiScale(value.uiScale)};
    if (value.appearanceVersion === undefined && value.appearance) {
      try {
        // Retire the old preset list once, with a local recovery copy.
        await writeFile(join(app.getPath('userData'), 'retired-appearance.json'),
          JSON.stringify(value.appearance, null, 2) + '\n', {flag: 'wx', mode: 0o600})
          .catch(error => {if (error.code !== 'EEXIST') throw error;});
        preferences = {...preferences, appearance: defaultAppearance, appearanceVersion};
        await savePreferences();
      } catch (error) {console.error('Cannot migrate appearance preferences:', error);}
    }
  } catch {
    // First launch and invalid preference files both start with a clean local profile.
  }
  if (preferences.contentPath) authorized.content.add(preferences.contentPath);
  for (const paths of preferences.recent) {
    authorized.content.add(paths.content);
    authorized.mod.add(paths.mod);
    for (const path of Array.isArray(paths.extras) ? paths.extras : []) if (typeof path === 'string') authorizedResources.add(path);
  }
}

function savePreferences() {
  const value = JSON.stringify(preferences, null, 2) + '\n';
  const task = persist.then(async () => {
    const path = preferenceFile();
    await mkdir(app.getPath('userData'), {recursive: true});
    await writeFile(path + '.tmp', value, {mode: 0o600});
    await rename(path + '.tmp', path);
  });
  persist = task.catch(error => console.error('Cannot save preferences:', error));
  return task;
}

function activeTheme() {
  const appearance = preferences.appearance ?? defaultAppearance;
  return appearance.draft ?? selectedTheme(appearance);
}

function t(message: string) {return translate(uiLanguage(preferences.uiLanguage), message);}

function updateMenu() {
  const mac = process.platform === 'darwin';
  const menu: MenuItemConstructorOptions[] = [
    ...(mac ? [{role: 'appMenu' as const}] : []),
    {role: 'editMenu'}, {role: 'windowMenu'},
  ];
  if (preferences.uiLanguage === 'zh-CN') {
    const item = (role: NonNullable<MenuItemConstructorOptions['role']>, label: string): MenuItemConstructorOptions =>
      ({role, label: t(label)});
    const separator: MenuItemConstructorOptions = {type: 'separator'};
    menu.splice(0, menu.length,
      ...(mac ? [{role: 'appMenu' as const, submenu: [
        item('about', 'About'), separator, item('services', 'Services'), separator, item('hide', 'Hide'),
        item('hideOthers', 'Hide Others'), item('unhide', 'Show All'), separator, item('quit', 'Quit'),
      ]}] : []),
      {role: 'editMenu', label: t('Edit'), submenu: [
        item('undo', 'Undo'), item('redo', 'Redo'), separator, item('cut', 'Cut'), item('copy', 'Copy'), item('paste', 'Paste'),
        ...(mac ? [item('pasteAndMatchStyle', 'Paste and Match Style')] : []),
        item('delete', 'Delete'), item('selectAll', 'Select All'),
      ]},
      {role: 'windowMenu', label: t('Window'), submenu: [
        item('minimize', 'Minimize'), item('zoom', 'Zoom'), item('close', 'Close'),
        ...(mac ? [separator, item('front', 'Bring All to Front')] : []),
      ]});
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
}

function createWindow() {
  const icon = nativeImage.createFromPath(join(__dirname, 'app-icon.png'));
  const main = new BrowserWindow({
    show: !backgroundTest,
    width: 1380, height: 900, minWidth: 850, minHeight: 570, icon, backgroundColor: activeTheme().colors.bg,
    title: t('Celeste Dialogue Editor'),
    webPreferences: {preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false},
  });
  window = main;
  main.webContents.setZoomFactor(parseUiScale(preferences.uiScale) / 100);
  if (process.platform === 'darwin' && !icon.isEmpty()) app.dock?.setIcon(icon);
  updateMenu();
  main.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  main.webContents.on('will-navigate', event => event.preventDefault());
  main.on('close', event => {
    if (!dirty) return;
    event.preventDefault();
    if (confirmingClose) return;
    confirmingClose = true;
    void confirmDiscard().then(discard => {
      if (discard && !main.isDestroyed()) {
        dirty = false;
        main.close();
      }
    }).finally(() => {confirmingClose = false;});
  });
  main.on('closed', () => {
    if (window === main) {
      window = undefined;
      project = undefined;
      dirty = false;
    }
  });
  void main.loadFile(page);
}

async function confirmDiscard(scope: 'file' | 'project' = 'project') {
  if (!window) return false;
  const result = await dialog.showMessageBox(window, {type: 'warning', buttons: [t('Keep editing'), t('Discard changes')],
    defaultId: 0, cancelId: 0, message: t('Discard unsaved dialogue edits?'), detail: scope === 'file' ? t('Unsaved changes in this language file will be lost.') : t('Unsaved changes in all open languages will be lost.')});
  return result.response === 1;
}

function validSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  return Boolean(window && event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === pageUrl);
}

function handle<Args extends unknown[], Result>(channel: string, callback: (...args: Args) => Result) {
  ipcMain.handle('editor:' + channel, (event, ...args) => {
    if (!validSender(event)) throw new Error(t('Unrecognized editor frame.'));
    return callback(...args as Args);
  });
}

function active(id: string) {
  if (!project || project.info.id !== id) throw new Error(t('The active project has changed.'));
  return project;
}

handle('preferences', () => preferences);
handle('ui-language', async (language: unknown) => {
  preferences = {...preferences, uiLanguage: uiLanguage(language)};
  window?.setTitle(t('Celeste Dialogue Editor'));
  updateMenu();
  await savePreferences();
});
handle('appearance', async (appearance: unknown) => {
  preferences = {...preferences, appearance: parseAppearance(appearance), appearanceVersion};
  const theme = activeTheme();
  nativeTheme.themeSource = theme.scheme;
  window?.setBackgroundColor(theme.colors.bg);
  await savePreferences();
});
handle('ui-scale', async (value: unknown) => {
  const uiScale = parseUiScale(value);
  preferences = {...preferences, uiScale};
  window?.webContents.setZoomFactor(uiScale / 100);
  await savePreferences();
});
handle('pick', async (kind: 'content' | 'mod') => {
  if (!window || (kind !== 'content' && kind !== 'mod')) return undefined;
  const result = await dialog.showOpenDialog(window, {properties: ['openDirectory', 'treatPackageAsDirectory'],
    title: kind === 'content' ? t('Choose Celeste installation or Content') : t('Choose unpacked mod folder'),
    defaultPath: kind === 'content' ? preferences.contentPath ?? preferences.recent[0]?.content : preferences.recent[0]?.mod});
  const path = result.canceled ? undefined : result.filePaths[0];
  if (path) authorized[kind].add(path);
  return path;
});
handle('pick-resource', async (kind: 'folder' | 'zip') => {
  if (!window || (kind !== 'folder' && kind !== 'zip')) return undefined;
  const result = await dialog.showOpenDialog(window, kind === 'folder'
    ? {title: t('Choose a read-only resource directory'), properties: ['openDirectory']}
    : {title: t('Choose a read-only ZIP resource pack'), properties: ['openFile'], filters: [{name: t('ZIP mods'), extensions: ['zip']}]});
  const file = result.canceled ? undefined : result.filePaths[0];
  if (file) authorizedResources.add(file);
  return file;
});
handle('open', async (paths: ProjectPaths, context: PreviewContext) => {
  if (!authorized.content.has(paths.content) || !authorized.mod.has(paths.mod) || (paths.extras ?? []).some(path => !authorizedResources.has(path))) {
    throw new Error(t('Choose Celeste in Settings and open an unpacked mod from the File menu.'));
  }
  const next = await openProject(paths);
  const normalized = next.info.paths;
  preferences = {...preferences, context: names(context), contentPath: normalized.content, recent: [normalized, ...preferences.recent.filter(item =>
    item.content !== normalized.content || item.mod !== normalized.mod)].slice(0, 8)};
  authorized.content.add(normalized.content);
  authorized.mod.add(normalized.mod);
  for (const path of normalized.extras ?? []) authorizedResources.add(path);
  await savePreferences();
  project = next;
  dirty = false;
  return next.info;
});
handle('context', async (context: PreviewContext, shortcuts?: Shortcuts, contentPath?: string) => {
  if (contentPath && !authorized.content.has(contentPath)) throw new Error(t('Choose the Celeste folder in Settings.'));
  const content = contentPath ? await findContent(contentPath) : preferences.contentPath;
  if (content) authorized.content.add(content);
  preferences = {...preferences, contentPath: content, shortcutVersion: 2, context: names(context), shortcuts: validatedShortcuts(shortcuts ?? preferences.shortcuts)};
  await savePreferences();
});
handle('language', (id: string, filename: string) => active(id).readLanguage(filename));
handle('asset', (id: string, path: string) => active(id).readAsset(path));
handle('save', (id: string, filename: string, revision: string, bytes: Uint8Array) =>
  active(id).saveLanguage(filename, revision, bytes));
handle('discard', confirmDiscard);
ipcMain.on('editor:dirty', (event, value: boolean) => {
  if (validSender(event)) dirty = value === true;
});

app.whenReady().then(async () => {
  await initializePreferences();
  nativeTheme.themeSource = activeTheme().scheme;
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
