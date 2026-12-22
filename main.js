const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');

// Packaged builds live in a read-only folder, so keep mods and state in
// Documents\Mod Manager instead. Must be set before lib/ is loaded.
if (app.isPackaged && !process.env.MOD_MANAGER_HOME) {
  process.env.MOD_MANAGER_HOME = path.join(app.getPath('documents'), 'Mod Manager');
}

const { DATA_DIR } = require('./lib/paths');
const gameStore = require('./lib/gameStore');
const modStore = require('./lib/modStore');
const modInstaller = require('./lib/modInstaller');
const gameDetect = require('./lib/gameDetect');
const profileStore = require('./lib/profileStore');
const modeSwitch = require('./lib/modeSwitch');
const requirements = require('./lib/requirements');
const crashHelper = require('./lib/crashHelper');
const scriptConflicts = require('./lib/scriptConflicts');
const installedPrograms = require('./lib/installedPrograms');
const settings = require('./lib/settings');
const downloads = require('./lib/downloads');
const gameGuess = require('./lib/gameGuess');
const play = require('./lib/play');
const { getStrategy } = require('./lib/strategies');

const LOG_FILE = path.join(DATA_DIR, 'log.txt');
function log(message) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // logging must never take the app down
  }
}

// Like ipcMain.handle, but every failure is written to log.txt with its stack
// before the message goes back to the window.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log(`${channel} failed: ${err && err.stack ? err.stack : err}`);
      throw err;
    }
  });
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 760,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');
}

// Updates come from GitHub Releases. Only the installed (setup.exe) build can
// update itself; the portable exe and running from source skip this.
function checkForAppUpdates() {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return;
  const { autoUpdater } = require('electron-updater');
  // Errors only keep their first line: electron-updater appends the whole HTTP
  // response, headers and cookies included, which drowns the log.
  const firstLine = (msg) => String(msg && msg.stack ? msg.stack : msg).split('\n')[0];
  autoUpdater.logger = { info: log, warn: log, error: (msg) => log(firstLine(msg)), debug: () => {} };
  autoUpdater.on('update-downloaded', (info) => {
    if (mainWindow) mainWindow.webContents.send('update-ready', info.version);
  });
  autoUpdater.checkForUpdates().catch((err) => log(`update check failed: ${firstLine(err.message)}`));
}

app.whenReady().then(() => {
  try {
    modInstaller.clearStaging();
    gameDetect.refreshKnownGames();
    const added = gameDetect.addAllKnown();
    if (added.length) log(`added installed games: ${added.join(', ')}`);
    const problems = modInstaller.restoreGameConfigs();
    if (problems.length) log(`game settings not checked: ${problems.join('; ')}`);
  } catch (err) {
    log(`refreshing games failed: ${err.stack}`);
  }
  try {
    modeSwitch.recoverModdedGames(onModsTakenOut);
  } catch (err) {
    log(`recovering modded games failed: ${err.stack}`);
  }
  createWindow();
  watchDownloads();
  checkForAppUpdates();
});

// ---------- Downloads folder ----------

function sendOffers(offers) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('download-offers', offers);
  if (offers.length && !mainWindow.isFocused()) mainWindow.flashFrame(true);
}

function watchDownloads() {
  try {
    if (settings.load().watchDownloads) {
      downloads.start(process.env.MOD_MANAGER_DOWNLOADS || app.getPath('downloads'), sendOffers);
    } else {
      downloads.stop();
    }
  } catch (err) {
    log(`watching Downloads failed: ${err.stack}`);
  }
}

handle('get-downloads', () => ({ watching: settings.load().watchDownloads, offers: downloads.list() }));

handle('dismiss-downloads', (files) => downloads.dismiss(files));

handle('set-watch-downloads', (on) => {
  // Switching it back on starts from now, not from everything missed.
  settings.update({ watchDownloads: Boolean(on), downloadsSeenUntil: Date.now() });
  watchDownloads();
});

handle('guess-game', (filePath) => gameGuess.guessGames(filePath));

// While a modded session is being watched the app stays alive without a
// window, so the mods still come out when the game closes; it quits after.
app.on('window-all-closed', () => {
  if (modeSwitch.isWatching()) return;
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ---------- Games ----------

// A tool that starts the game for people who use it (Content Manager for
// Assetto Corsa), if it's installed.
function companionOf(known) {
  return known && known.companion ? installedPrograms.findProtocolExe(known.companion.protocol) : null;
}

handle('get-games', () =>
  gameStore.loadGames().map((g) => {
    const known = gameDetect.knownGameFor(g);
    const crashAt = crashHelper.latestCrashTime(g);
    return {
      ...gameDetect.withLiveInfo(g),
      hint: getStrategy(g.strategy).hint,
      switchable: modeSwitch.isSwitchable(g),
      moddedNote: (known && known.moddedNote) || '',
      hasDiagnostics: Boolean(known && known.diagnostics),
      canPlay: Boolean(play.howToPlay(g)),
      companion: companionOf(known) ? known.companion.name : null,
      newCrashAt: crashAt && crashAt > (g.crashSeenAt || 0) ? crashAt : null,
    };
  })
);

// One line about the game's mods as a whole, e.g. slots used. Null for most games.
handle('get-game-status', (gameId) => {
  const game = gameStore.getGame(gameId);
  const { status } = getStrategy(game.strategy);
  return status ? status(game.modsPath) : null;
});

handle('play-game', (gameId) => {
  log(`starting ${gameId}`);
  return play.play(gameId, (file) => shell.openPath(file));
});

handle('open-companion', async (gameId) => {
  const exe = companionOf(gameDetect.knownGameFor(gameStore.getGame(gameId)));
  if (!exe) throw new Error("Couldn't find it on this PC any more.");
  const problem = await shell.openPath(exe);
  if (problem) throw new Error(problem);
});

handle('copy-text', (text) => clipboard.writeText(String(text)));

handle('detect-games', () => gameDetect.scanSteam());

handle('add-detected-game', (catalogId) => gameDetect.addDetected(catalogId));

handle('guess-game-folder', (folder) => gameDetect.guessFromFolder(folder));

handle('add-game', ({ name, modsPath, strategy, steamAppId }) =>
  gameDetect.addCustom({ name, modsPath, strategy, steamAppId })
);

handle('acknowledge-game-update', (gameId) => gameDetect.acknowledgeUpdate(gameId));

// ---------- Mods ----------

// Each mod comes with the requirements nothing currently provides.
handle('get-mods', (gameId) => {
  const mods = modStore.loadMods();
  const games = new Map(gameStore.loadGames().map((g) => [g.id, g]));
  const conflicts = new Map();
  for (const game of games.values()) {
    if (gameId && game.id !== gameId) continue;
    for (const [id, found] of scriptConflicts.conflictsByMod(game, mods)) conflicts.set(id, found);
  }
  return mods
    .filter((m) => !gameId || m.gameId === gameId)
    .map((m) => ({
      ...m,
      missing: games.has(m.gameId) ? requirements.missingFor(m, games.get(m.gameId), mods) : [],
      scriptConflicts: conflicts.get(m.id) || [],
    }));
});

// Takes every app-installed mod out of the game. The set in use is saved as
// a "Before vanilla" profile first, so one click puts it back. Files the app
// didn't install are left alone.
handle('go-vanilla', (gameId) => {
  const game = gameStore.getGame(gameId);
  log(`going vanilla: ${gameId}`);
  if (modeSwitch.isSwitchable(game)) {
    const result = modeSwitch.setMode(gameId, 'clean');
    return { ...result, profileName: null };
  }
  const inUse = modStore.loadMods().filter((m) => m.gameId === gameId && modStore.isWanted(m));
  const profile = inUse.length ? profileStore.saveCurrentAs({ gameId, name: 'Before vanilla' }) : null;
  const { errors } = modInstaller.applyProfile({ gameId, modIds: [] });
  return { errors, profileName: profile && profile.name };
});

handle('analyze-crash', (gameId) => crashHelper.analyze(gameId));

handle('acknowledge-crash', (gameId) => crashHelper.acknowledgeCrash(gameId));

handle('choose-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

handle('choose-zip', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Mod archives', extensions: ['zip', 'rar', '7z', 'kspkg'] }],
  });
  if (result.canceled) return [];
  return result.filePaths;
});

handle('log', (message) => log(message));

// Installing is two steps: stage-mod unpacks and sorts the archive and returns
// a preview of where every file will go; commit-staged puts it in the game.
// The dropped file's path is kept per stage so it can be tidied away after.
const stagedOriginals = new Map();

function sendInstallProgress(info) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('install-progress', info);
  }
}

handle('stage-mod', async ({ gameId, zipPath, customTargetDir, variants, replacingStageId }) => {
  log(`staging ${zipPath}${variants ? ` (versions: ${JSON.stringify(variants)})` : ''}`);
  const summary = await modInstaller.stageMod({
    gameId,
    zipPath,
    customTargetDir,
    variants,
    replacingStageId,
    onProgress: sendInstallProgress,
  });
  stagedOriginals.set(summary.stageId, zipPath);
  return summary;
});

handle('discard-staged', (stageId) => {
  stagedOriginals.delete(stageId);
  modInstaller.discardStaged(stageId);
});

handle('commit-staged', async (stageId) => {
  const zipPath = stagedOriginals.get(stageId);
  stagedOriginals.delete(stageId);
  const mod = await modInstaller.commitStaged(stageId, {
    trash: (target) => shell.trashItem(target),
    onProgress: sendInstallProgress,
  });
  log(`installed "${mod.name}": ${JSON.stringify(mod.placements)}`);
  return { ...mod, ...(await trashOriginal(zipPath, mod)) };
});

handle('install-mod', async ({ gameId, zipPath, customTargetDir }) => {
  log(`installing ${zipPath}`);
  const mod = await modInstaller.installMod({
    gameId,
    zipPath,
    customTargetDir,
    trash: (target) => shell.trashItem(target),
    onProgress: sendInstallProgress,
  });
  log(`installed "${mod.name}": ${JSON.stringify(mod.placements)}`);
  return { ...mod, ...(await trashOriginal(zipPath, mod)) };
});

async function trashOriginal(zipPath, mod) {
  // The archive is now safely stored in the game's zips/ folder, so clear away
  // the file the user dragged in. Recycle Bin, not permanent delete — a bad
  // download or a mis-drag should always be recoverable.
  if (!zipPath) return { originalRemoved: false, originalRemoveError: null };
  let originalRemoved = false;
  let originalRemoveError = null;
  try {
    const original = path.resolve(zipPath);
    const stored = path.resolve(mod.zipPath);
    const insideManagedFolder = original
      .toLowerCase()
      .startsWith(path.resolve(mod.zipPath, '..').toLowerCase() + path.sep);

    if (original !== stored && !insideManagedFolder && fs.existsSync(original)) {
      await shell.trashItem(original);
      originalRemoved = true;
    }
  } catch (err) {
    originalRemoveError = err.message;
  }

  return { originalRemoved, originalRemoveError };
}

handle('remove-mod', ({ modId }) =>
  modInstaller.removeMod({
    modId,
    trash: (target) => shell.trashItem(target),
  })
);

handle('set-mod-active', ({ modId, active }) => modInstaller.setModWanted(modId, active));

// ---------- Modded / clean (GTA V, RDR2) ----------

handle('check-game-folder', (gameId) => modeSwitch.checkFolder(gameStore.getGame(gameId)));

handle('set-game-mode', ({ gameId, mode }) => {
  log(`switching ${gameId} to ${mode}`);
  const result = modeSwitch.setMode(gameId, mode);
  return { ...result, ...modeSwitch.checkFolder(gameStore.getGame(gameId)) };
});

// Called when a modded session has ended and the mods have been taken out.
function onModsTakenOut({ gameId, errors, started, atStartup }) {
  log(
    `mods taken out of ${gameId} ` +
      (atStartup ? 'at startup (left in modded mode)' : started ? 'after the game closed' : '(the game never started)') +
      (errors.length ? ` — problems: ${errors.join('; ')}` : '')
  );
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mods-taken-out', { gameId, errors, started });
  } else if (app.isReady() && BrowserWindow.getAllWindows().length === 0 && !modeSwitch.isWatching()) {
    // The window was closed during the session; the job is done.
    app.quit();
  }
}

handle('launch-game', ({ gameId, mode }) => {
  log(`launching ${gameId} ${mode}`);
  const result = modeSwitch.launch(gameId, mode);
  if (!result.launched) log(`launch refused: ${JSON.stringify(result)}`);
  else if (mode === 'modded') modeSwitch.watchModdedSession(gameId, onModsTakenOut);
  return result;
});

handle('trust-game-files', ({ gameId, names }) => modeSwitch.trustFiles(gameId, names));

handle('open-game-folder', (gameId) => shell.openPath(gameStore.getGame(gameId).modsPath));

// ---------- Profiles ----------

handle('get-profiles', (gameId) => profileStore.listProfiles(gameId));

handle('save-profile', ({ gameId, name }) => profileStore.saveCurrentAs({ gameId, name }));

handle('delete-profile', (profileId) => profileStore.deleteProfile(profileId));

handle('apply-profile', (profileId) => {
  const profile = profileStore.getProfile(profileId);
  return modInstaller.applyProfile({ gameId: profile.gameId, modIds: profile.modIds });
});

// ---------- App updates ----------

handle('install-app-update', () => {
  const { autoUpdater } = require('electron-updater');
  autoUpdater.quitAndInstall();
});
