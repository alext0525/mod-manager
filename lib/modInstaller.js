const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const gameStore = require('./gameStore');
const modStore = require('./modStore');
const gameDetect = require('./gameDetect');
const { isSupportedArchive, SUPPORTED_EXTENSIONS } = require('./extractor');
const { getStrategy } = require('./strategies');
const rockstar = require('./strategies/rockstar');
const { isAnyRunning } = require('./gameRunning');
const requirements = require('./requirements');
const scriptConflicts = require('./scriptConflicts');

function assertGameClosed(game) {
  const strategy = getStrategy(game.strategy);
  const known = gameDetect.knownGameFor(game);
  const processes = (known && known.processes) || [strategy.requiresGameClosed].filter(Boolean);
  if (isAnyRunning(processes)) {
    throw new Error(
      `${game.name} is running. Close the game first — changing mod files while it's ` +
        `open can leave its mod list out of sync.`
    );
  }
}

function uniquePath(dir, name, ext = '') {
  let candidate = path.join(dir, name + ext);
  let n = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${name} (${n})${ext}`);
    n += 1;
  }
  return candidate;
}

function listFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out;
}

function removeEmptyDirsUpTo(dir, stopAt) {
  let current = dir;
  while (current.startsWith(stopAt) && current !== stopAt) {
    if (!fs.existsSync(current)) {
      current = path.dirname(current);
      continue;
    }
    const remaining = fs.readdirSync(current);
    if (remaining.length > 0) break;
    fs.rmdirSync(current);
    current = path.dirname(current);
  }
}

// Where a mod's files go: each placement copies unzipped/<from>/ into `to`
// (the game's mods folder when `to` is unset). Mods installed before
// placements existed have a single one covering all of unzipped/.
function placementsOf(mod) {
  const placements = mod.placements || [{ from: '', files: mod.installedFiles || [] }];
  return placements.map((p) => ({ ...p, to: p.to || mod.targetDir }));
}

// Games whose mods only sit in the game folder in modded mode (GTA V, RDR2).
function isSwitchable(game) {
  return Boolean(getStrategy(game.strategy).switchable);
}

// Mods of a switchable game are "in the modded set" (enabled) separately from
// having their files in the game folder (active).
function deployedNow(game) {
  return !isSwitchable(game) || game.mode === 'modded';
}

// Every game file a mod claims, mapped to that mod ({ id, name }): what an
// active mod has put in place, and for switchable games everything an enabled
// mod would put in place in modded mode. Optional side files aren't owned by
// anyone (see strategies/paks.js).
function claimedFiles(exceptModId) {
  const switchableIds = new Set(gameStore.loadGames().filter(isSwitchable).map((g) => g.id));
  const claimed = new Map();
  for (const mod of modStore.loadMods()) {
    if (mod.id === exceptModId) continue;
    const staged = switchableIds.has(mod.gameId);
    if (staged ? mod.enabled === false : mod.active === false) continue;
    for (const p of placementsOf(mod)) {
      if (p.optional) continue;
      const files = staged ? listFiles(path.join(mod.unzippedPath, p.from || '')) : p.files || [];
      for (const rel of files) claimed.set(path.join(p.to, rel).toLowerCase(), { id: mod.id, name: mod.name });
    }
  }
  return claimed;
}

// The mods whose files a plan would land on.
function conflictingMods(modId, plan) {
  const claimed = claimedFiles(modId);
  const owners = new Map();
  for (const p of plan) {
    if (p.optional) continue;
    for (const rel of p.files) {
      const owner = claimed.get(path.join(p.to, rel).toLowerCase());
      if (owner) owners.set(owner.id, owner);
    }
  }
  return [...owners.values()];
}

// Refuses before anything is copied, so a mod can never silently replace
// another mod's file — or one the app didn't put there. Mods in `replacing`
// (an older version this mod takes over from) are ignored.
function assertNoConflicts(modId, modName, plan, replacing = new Set()) {
  const claimed = claimedFiles(modId);
  for (const p of plan) {
    if (p.optional) continue;
    for (const rel of p.files) {
      const dest = path.join(p.to, rel);
      const owner = claimed.get(dest.toLowerCase());
      if (owner && replacing.has(owner.id)) continue;
      if (owner) {
        throw new Error(
          `"${modName}" and "${owner.name}" both contain ${path.basename(rel)}, so only one of them can be ` +
            `in the game at a time. Take "${owner.name}" out first.`
        );
      }
      if (fs.existsSync(dest)) {
        throw new Error(
          `${path.basename(rel)} is already in ${p.to}, but this app didn't put it there (it may have ` +
            `been installed by hand). Delete it from that folder first, then add the mod here.`
        );
      }
    }
  }
}

function buildPlan(stagingRoot, placements, targetDir) {
  return placements.map((p) => {
    const srcDir = path.join(stagingRoot, p.from);
    return { ...p, to: p.to || targetDir, srcDir, files: listFiles(srcDir) };
  });
}

// Deploys a file to its destination: tries an NTFS hardlink first (instant,
// zero additional disk usage), falling back to standard copy if on another drive.
function deployFile(src, dest) {
  if (fs.existsSync(dest)) {
    try {
      fs.unlinkSync(dest);
    } catch {}
  }
  try {
    fs.linkSync(src, dest);
  } catch {
    fs.copyFileSync(src, dest);
  }
}

function dlcCarNamesInFiles(files = []) {
  const names = new Set();
  for (const rel of files) {
    const match = rel.match(/(?:^|[\\/])update[\\/]x64[\\/]dlcpacks[\\/]([^\\/]+)[\\/]dlc\.rpf$/i);
    if (match) names.add(match[1]);
  }
  return [...names];
}

function syncDlcListForPlacements(game, placements, targetDir, add) {
  if (!game || game.strategy !== 'rockstar') return;
  for (const p of placements || []) {
    const dir = p.to || targetDir;
    for (const carName of dlcCarNamesInFiles(p.files)) {
      if (add) rockstar.injectDlcList(dir, carName);
      else rockstar.removeDlcList(dir, carName);
    }
  }
}

// Copies the plan's files and returns placements ready to store on the mod
// record, each listing what it actually put down.
// If a copy fails part-way (disk full, a locked file), everything copied so
// far is taken back out, so the game never ends up with half a mod that no
// record knows about.
function copyPlan(plan, targetDir, onProgress) {
  const done = [];
  const totalFiles = plan.reduce((sum, p) => sum + p.files.length, 0);
  let copiedCount = 0;
  try {
    return plan.map(({ srcDir, files, ...p }) => {
      const copied = [];
      for (const rel of files) {
        const dest = path.join(p.to, rel);
        if (p.optional && fs.existsSync(dest)) {
          copiedCount += 1;
          continue;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        done.push({ dest, root: p.to });
        deployFile(path.join(srcDir, rel), dest);
        copied.push(rel);
        copiedCount += 1;
        if (onProgress && totalFiles > 0 && (copiedCount === totalFiles || copiedCount % 10 === 0)) {
          onProgress({
            phase: 'Deploying files',
            percent: 50 + Math.round((copiedCount / totalFiles) * 45),
          });
        }
      }
      return { ...p, to: p.to === targetDir ? undefined : p.to, files: copied };
    });
  } catch (err) {
    for (const { dest, root } of done.reverse()) {
      try {
        fs.rmSync(dest, { force: true });
        removeEmptyDirsUpTo(path.dirname(dest), root);
      } catch {
        // best effort — the original error is the one to report
      }
    }
    throw err;
  }
}

// Some games also need a setting switched on for their mods (War Thunder).
function syncGameConfig(game, targetDir, placements) {
  const { syncConfig } = getStrategy(game.strategy);
  if (syncConfig) syncConfig(targetDir, placements.filter((p) => !p.to || p.to === targetDir).flatMap((p) => p.files || []));
}

// Puts a plan's files in the game, with the list entries and settings they
// need. If any of that fails, the files come back out.
function deployPlan(game, plan, targetDir, onProgress) {
  const placements = copyPlan(plan, targetDir, onProgress);
  try {
    syncDlcListForPlacements(game, placements, targetDir, true);
    syncGameConfig(game, targetDir, placements);
  } catch (err) {
    for (const p of placements) {
      const root = p.to || targetDir;
      for (const rel of p.files) {
        try {
          fs.rmSync(path.join(root, rel), { force: true });
          removeEmptyDirsUpTo(path.dirname(path.join(root, rel)), root);
        } catch {
          // best effort — the original error is the one to report
        }
      }
    }
    throw err;
  }
  return placements;
}

// At startup: a game update or launcher can reset the setting mods depend on,
// so it's put back for games whose mods are in.
function restoreGameConfigs() {
  const restored = [];
  for (const game of gameStore.loadGames()) {
    if (!getStrategy(game.strategy).syncConfig) continue;
    const mods = modStore.loadMods().filter((m) => m.gameId === game.id && m.active);
    if (!mods.length) continue;
    try {
      assertGameClosed(game);
      for (const m of mods) syncGameConfig(game, m.targetDir, placementsOf(m));
    } catch (err) {
      restored.push(`${game.name}: ${err.message}`);
    }
  }
  return restored;
}

// Moves a file or folder, falling back to copy + delete when a plain rename
// is refused (another drive, or a virus scanner holding the folder).
function moveSync(from, to) {
  try {
    fs.renameSync(from, to);
  } catch {
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

// Staged mods live in <game>\staging\<id> until they're installed, apart
// from zips\ and unzipped\, so anything left by a closed window or a crash
// can be recognised and cleared at the next start.
function stagingRoot(game) {
  return path.join(path.dirname(game.zipsPath), 'staging');
}

function clearStaging() {
  staged.clear();
  for (const game of gameStore.loadGames()) {
    fs.rmSync(stagingRoot(game), { recursive: true, force: true });
  }
}

// Mods unpacked and checked but not yet in the game, keyed by stage id. An
// install is two steps so the user can see exactly what will go where first.
const staged = new Map();

// What the install preview shows: the detected kind, each destination with
// its files, and everything left out of the archive.
function summarize(stageId, entry) {
  const { mod, plan, targetDir, deploy, prepared } = entry;
  return {
    stageId,
    name: mod.name,
    kind: prepared.kind || '',
    notes: [
      ...(prepared.notes || []),
      ...(deploy ? [] : ['Kept in the app until you press Play modded — the game folder stays clean.']),
    ],
    destinations: plan
      .filter((p) => p.files.length)
      .map((p) => ({
        label: p.label || (p.to === targetDir ? entry.rootLabel : 'Folder'),
        dir: p.to,
        files: p.files,
        optional: Boolean(p.optional),
      })),
    skipped: prepared.skipped || [],
    skippedCount: prepared.skippedFiles || 0,
    warning: prepared.warning || null,
    missing: entry.missing,
    scriptConflicts: entry.scriptConflicts,
    replaces: entry.replaces.map((m) => m.name),
    variants: prepared.variants || null,
    needsChoice: Boolean(prepared.needsChoice),
  };
}

// Step 1: copy the archive into the app, unpack and sort it, and check it
// against the other mods. Nothing touches the game folder.
// Lower-case file names directly in `dir` that are taken: already there, or
// claimed by another mod (for switchable games, even while it's not in).
function takenNamesIn(dir, exceptModId, exceptStageId) {
  const taken = new Set();
  try {
    for (const name of fs.readdirSync(dir)) taken.add(name.toLowerCase());
  } catch {
    // folder missing — nothing taken
  }
  const prefix = dir.toLowerCase() + path.sep;
  for (const file of claimedFiles(exceptModId).keys()) {
    if (file.startsWith(prefix) && !file.slice(prefix.length).includes(path.sep)) taken.add(file.slice(prefix.length));
  }
  // Mods waiting in the same preview count too, or two dropped together
  // would both be given the same name (Dying Light's data2.pak...).
  for (const [id, entry] of staged) {
    if (id === exceptStageId) continue;
    for (const p of entry.plan) {
      if (p.to.toLowerCase() !== dir.toLowerCase()) continue;
      for (const rel of p.files) if (!rel.includes(path.sep)) taken.add(rel.toLowerCase());
    }
  }
  return taken;
}

// `variants`: for archives holding alternative versions, the ones the user
// picked (see strategies/files.js findVariants). Left out the first time.
// `replacingStageId`: when re-sorting with a different version choice, the
// staged entry this one will take over from (it's discarded only after this
// succeeds, so a failed choice keeps the previous one).
async function stageMod({ gameId, zipPath, customTargetDir, variants, replacingStageId, onProgress }) {
  const game = gameStore.getGame(gameId);
  const targetDir = customTargetDir || game.modsPath;
  const strategy = getStrategy(game.strategy);
  const known = gameDetect.knownGameFor(game);

  if (!fs.existsSync(zipPath)) throw new Error(`File not found: ${zipPath}`);
  const extraTypes = strategy.acceptsFiles || [];
  if (!isSupportedArchive(zipPath) && !extraTypes.includes(path.extname(zipPath).toLowerCase())) {
    throw new Error(
      `"${path.basename(zipPath)}" is not a supported file. Supported types: ` +
        `${[...SUPPORTED_EXTENSIONS, ...extraTypes].join(', ')}`
    );
  }
  if (!fs.existsSync(targetDir)) throw new Error(`Target folder not found: ${targetDir}`);
  assertGameClosed(game);

  const ext = path.extname(zipPath).toLowerCase();
  const baseName = path.basename(zipPath, ext);

  // Checked before copying anything — mod archives can be several GB.
  const existing = modStore.loadMods().find((m) => m.gameId === gameId && m.name === baseName);
  if (existing) {
    throw new Error(
      `"${baseName}" is already added` +
        (isWanted(existing) ? '.' : ' (it\'s switched off — turn it back on instead).')
    );
  }
  if (
    [...staged.entries()].some(
      ([id, s]) => id !== replacingStageId && s.mod.gameId === gameId && s.mod.name === baseName
    )
  ) {
    throw new Error(`"${baseName}" is already waiting to be installed.`);
  }

  // 1. Copy the original archive into this game's staging folder
  const modId = crypto.randomUUID();
  const modName = baseName;
  const stageDir = path.join(stagingRoot(game), modId);
  const storedZipPath = path.join(stageDir, baseName + ext);
  const unzippedDir = path.join(stageDir, 'files');
  fs.mkdirSync(unzippedDir, { recursive: true });
  // Nothing reached the game folder, so don't leave half-made copies behind.
  const discard = () => fs.rmSync(stageDir, { recursive: true, force: true });

  try {
    onProgress?.({ phase: 'Copying archive', percent: 15 });
    await fs.promises.copyFile(zipPath, storedZipPath);

    // 2. Let the game's strategy turn the archive into whatever the game
    //    actually wants installed — .pak files for Ready or Not, a game-ready
    //    .zip for BeamNG. It moves to zips/ and unzipped/ when installed.
    onProgress?.({ phase: 'Unpacking mod files', percent: 35 });
    const prepared =
      (await strategy.prepare({
        archivePath: storedZipPath,
        stagingDir: unzippedDir,
        modName,
        sideFiles: (known && known.sideFiles) || [],
        ue4ssBinaries: known && known.ue4ssBinaries ? known.ue4ssBinaries(game.modsPath) : null,
        lml: Boolean(known && known.lml),
        dlcPacks: Boolean(known && known.dlcPacks),
        targetDir,
        takenNames: takenNamesIn(targetDir, modId, replacingStageId),
        variants,
      })) || {};

    onProgress?.({ phase: 'Checking conflicts', percent: 85 });
    const plan = buildPlan(unzippedDir, prepared.placements || [{ from: '' }], targetDir);
    if (!prepared.needsChoice && plan.every((p) => p.optional || p.files.length === 0)) {
      throw new Error(`"${path.basename(zipPath)}" appears to be empty — nothing was installed.`);
    }

    const rootFiles = plan.filter((p) => p.to === targetDir).flatMap((p) => p.files);
    const provides = requirements.providesOf(rootFiles);
    const requires = requirements.requiresOf(rootFiles, game);

    // A newer version of something already installed (e.g. Script Hook V after
    // a game update) takes over from the old one instead of being refused.
    const replaces = conflictingMods(modId, plan).filter((owner) => {
      const old = modStore.getMod(owner.id);
      const oldProvides = old.provides || requirements.providesOf(requirements.filesOfMod(old));
      return provides.some((p) => oldProvides.includes(p));
    });
    assertNoConflicts(modId, modName, plan, new Set(replaces.map((m) => m.id)));

    const mod = {
      id: modId,
      gameId,
      name: modName,
      zipPath: storedZipPath,
      unzippedPath: unzippedDir,
      targetDir,
      kind: prepared.kind || undefined,
      warning: prepared.warning || undefined,
      warningLabel: prepared.warningLabel || undefined,
      provides,
      requires,
      skippedFiles: prepared.skippedFiles || 0,
      installedOnBuild: gameDetect.currentBuildId(game),
      ...(isSwitchable(game) ? { enabled: true } : {}),
    };
    const otherMods = modStore.loadMods().filter((m) => !replaces.some((r) => r.id === m.id));
    // Switchable games in clean mode keep the mod in the app until modded mode.
    const entry = {
      mod,
      plan,
      targetDir,
      deploy: deployedNow(game),
      prepared,
      discard,
      stageDir,
      placements: prepared.placements || [{ from: '' }],
      replaces,
      missing: requirements.missingFor(mod, game, otherMods),
      scriptConflicts: scriptConflicts.conflictsForNew(
        game,
        otherMods,
        rootFiles,
        [...staged.entries()]
          .filter(([id, s]) => id !== replacingStageId && s.mod.gameId === gameId)
          .map(([, s]) => ({ name: s.mod.name, files: s.plan.flatMap((p) => p.files) }))
      ),
      rootLabel: strategy.rootLabel || 'Mods folder',
    };
    staged.set(modId, entry);
    onProgress?.({ phase: 'Ready', percent: 100 });
    return summarize(modId, entry);
  } catch (err) {
    discard();
    throw err;
  }
}

// Step 2: put a staged mod in the game. Conflicts are checked again, since
// other mods may have been installed since it was staged. Older versions it
// replaces are removed first (to the Recycle Bin, via `trash`).
async function commitStaged(stageId, { trash, onProgress } = {}) {
  const entry = staged.get(stageId);
  if (!entry) throw new Error('That install is no longer waiting — add the mod again.');
  const { mod, plan, targetDir, deploy, replaces } = entry;
  if (entry.prepared.needsChoice) throw new Error(`Pick which version of "${mod.name}" to install first.`);
  const game = gameStore.getGame(mod.gameId);
  const replacing = new Set(replaces.map((m) => m.id));
  try {
    assertGameClosed(game);
    assertNoConflicts(mod.id, mod.name, plan, replacing);
  } catch (err) {
    discardStaged(stageId);
    throw err;
  }
  staged.delete(stageId);
  for (const old of replaces) {
    if (modStore.loadMods().some((m) => m.id === old.id)) await removeMod({ modId: old.id, trash });
  }

  // Out of staging, into the app's library.
  const ext = path.extname(mod.zipPath);
  fs.mkdirSync(game.zipsPath, { recursive: true });
  fs.mkdirSync(game.unzippedPath, { recursive: true });
  const zipPath = uniquePath(game.zipsPath, mod.name, ext);
  const unzippedPath = uniquePath(game.unzippedPath, mod.name);
  const dropLibraryCopies = () => {
    fs.rmSync(zipPath, { force: true });
    fs.rmSync(unzippedPath, { recursive: true, force: true });
    fs.rmSync(entry.stageDir, { recursive: true, force: true });
  };
  let placements;
  try {
    onProgress?.({ phase: 'Saving to library', percent: 20 });
    await new Promise((r) => setImmediate(r));
    moveSync(mod.zipPath, zipPath);
    moveSync(mod.unzippedPath, unzippedPath);
    fs.rmSync(entry.stageDir, { recursive: true, force: true });
    const finalPlan = buildPlan(unzippedPath, entry.placements, targetDir);
    if (deploy) {
      onProgress?.({ phase: 'Deploying files', percent: 50 });
      await new Promise((r) => setImmediate(r));
      placements = deployPlan(game, finalPlan, targetDir, onProgress);
    } else {
      placements = finalPlan.map(({ srcDir, files, ...p }) => ({ ...p, to: p.to === targetDir ? undefined : p.to, files: [] }));
    }
  } catch (err) {
    dropLibraryCopies();
    throw err;
  }
  onProgress?.({ phase: 'Installed', percent: 100 });
  const record = {
    ...mod,
    zipPath,
    unzippedPath,
    placements,
    active: deploy,
    installedAt: new Date().toISOString(),
  };
  modStore.addMod(record);
  return record;
}

// Cancels a staged install, removing the app's copies.
function discardStaged(stageId) {
  const entry = staged.get(stageId);
  if (!entry) return;
  staged.delete(stageId);
  entry.discard();
}

// Stage and commit in one go (no preview).
async function installMod(args) {
  const summary = await stageMod(args);
  return commitStaged(summary.stageId, { trash: args.trash, onProgress: args.onProgress });
}

// Deletes a mod's files out of the game folder, leaving the managed
// copies in zips/ and unzipped/ untouched.
function removeFilesFromGame(mod) {
  const game = gameStore.loadGames().find((g) => g.id === mod.gameId);
  const isRockstar = game && game.strategy === 'rockstar';
  const stillClaimed = claimedFiles(mod.id);
  for (const p of placementsOf(mod)) {
    if (p.optional) continue;
    const removedFiles = [];
    for (const rel of p.files || []) {
      const filePath = path.join(p.to, rel);
      // Mods installed before conflict checks could share a file — leave it
      // for the other mod.
      if (stillClaimed.has(filePath.toLowerCase())) continue;
      removedFiles.push(rel);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        removeEmptyDirsUpTo(path.dirname(filePath), p.to);
      }
    }
    if (isRockstar && removedFiles.length > 0) {
      for (const carName of dlcCarNamesInFiles(removedFiles)) {
        rockstar.removeDlcList(p.to, carName);
      }
    }
  }
  if (game && mod.active !== false) syncGameConfig(game, mod.targetDir, placementsOf(mod));
}

function deactivateMod(modId) {
  const mod = modStore.getMod(modId);
  if (!mod.active) return mod;
  assertGameClosed(gameStore.getGame(mod.gameId));
  removeFilesFromGame(mod);
  return modStore.updateMod(modId, { active: false });
}

function activateMod(modId) {
  const mod = modStore.getMod(modId);
  if (mod.active) return mod;
  const game = gameStore.getGame(mod.gameId);
  assertGameClosed(game);

  if (!fs.existsSync(mod.unzippedPath)) {
    throw new Error(`The stored files for "${mod.name}" are missing. Re-add the mod file.`);
  }
  if (!fs.existsSync(mod.targetDir)) {
    throw new Error(`Game folder not found: ${mod.targetDir}`);
  }

  const plan = buildPlan(mod.unzippedPath, mod.placements || [{ from: '' }], mod.targetDir);
  assertNoConflicts(mod.id, mod.name, plan);
  const placements = deployPlan(game, plan, mod.targetDir);
  return modStore.updateMod(modId, {
    active: true,
    placements,
    installedFiles: undefined,
    installedOnBuild: gameDetect.currentBuildId(game),
  });
}

// Removes a mod everywhere: out of the game folder, and out of the app's own
// zips/ and unzipped/ folders. `trash` (supplied by the main process) sends the
// managed copies to the Recycle Bin so a mistaken removal stays recoverable.
async function removeMod({ modId, trash }) {
  const mod = modStore.getMod(modId);
  assertGameClosed(gameStore.getGame(mod.gameId));

  removeFilesFromGame(mod);

  for (const managedPath of [mod.zipPath, mod.unzippedPath]) {
    if (!fs.existsSync(managedPath)) continue;
    if (trash) {
      await trash(managedPath);
    } else {
      fs.rmSync(managedPath, { recursive: true, force: true });
    }
  }

  modStore.removeMod(modId);
  return mod;
}

const { isWanted } = modStore;

// Puts a mod in use or takes it out. For switchable games that means joining
// or leaving the modded set; its files only move right away in modded mode.
function setModWanted(modId, wanted) {
  const mod = modStore.getMod(modId);
  const game = gameStore.getGame(mod.gameId);
  if (!isSwitchable(game)) return wanted ? activateMod(modId) : deactivateMod(modId);

  if (!wanted && mod.active) deactivateMod(modId);
  if (wanted && game.mode === 'modded') {
    // Checked against the other mods in the modded set before it joins it.
    modStore.updateMod(modId, { enabled: true });
    try {
      activateMod(modId);
    } catch (err) {
      modStore.updateMod(modId, { enabled: false });
      throw err;
    }
  } else if (wanted) {
    // Clean mode: nothing is copied, but it still mustn't clash with the rest
    // of the modded set.
    assertNoConflicts(mod.id, mod.name, buildPlan(mod.unzippedPath, mod.placements || [{ from: '' }], mod.targetDir));
  }
  return modStore.updateMod(modId, { enabled: wanted });
}

// Puts exactly `modIds` in use: everything else is taken out first, so
// switching between profiles never trips the conflict check on its own mods.
function applyProfile({ gameId, modIds }) {
  assertGameClosed(gameStore.getGame(gameId));
  const wanted = new Set(modIds);
  const mods = modStore.loadMods().filter((m) => m.gameId === gameId);
  const errors = [];

  for (const m of mods) {
    if (!isWanted(m) || wanted.has(m.id)) continue;
    try {
      setModWanted(m.id, false);
    } catch (err) {
      errors.push(`${m.name}: ${err.message}`);
    }
  }
  for (const m of mods) {
    if (isWanted(m) || !wanted.has(m.id)) continue;
    try {
      setModWanted(m.id, true);
    } catch (err) {
      errors.push(`${m.name}: ${err.message}`);
    }
  }
  return { errors };
}

module.exports = {
  installMod,
  stageMod,
  commitStaged,
  discardStaged,
  clearStaging,
  restoreGameConfigs,
  removeMod,
  activateMod,
  deactivateMod,
  setModWanted,
  applyProfile,
  assertGameClosed,
};
