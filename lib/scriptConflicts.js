const fs = require('fs');
const path = require('path');

const modStore = require('./modStore');
const { filesOfMod } = require('./requirements');

// The Witcher 3 loads one version of each game script, so two mods changing
// the same .ws file clash even though their files sit in different folders.
// Script Merger combines them into mods\mod0000_MergedFiles.
const MERGED = 'mod0000_mergedfiles';

// Scripts in a list of files relative to the game folder: [{ folder, script }].
function scriptsIn(files) {
  return files
    .map((f) => f.replace(/\\/g, '/').match(/^mods\/([^/]+)\/content\/scripts\/(.+\.ws)$/i))
    .filter(Boolean)
    .map((m) => ({ folder: m[1].toLowerCase(), script: m[2] }));
}

function walkScripts(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkScripts(full, base, out);
    else if (/\.ws$/i.test(entry.name)) out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

// Every script in use: { id, name, addedAt, scripts, folders } per app mod in
// the game, plus one per mod folder that was put there by hand.
function sources(game, mods) {
  const list = mods
    .filter((m) => m.gameId === game.id && modStore.isWanted(m))
    .map((m) => {
      const found = scriptsIn(filesOfMod(m));
      return {
        id: m.id,
        name: m.name,
        addedAt: Date.parse(m.installedAt) || 0,
        scripts: found.filter((s) => s.folder !== MERGED).map((s) => s.script),
        folders: found.map((s) => s.folder),
      };
    });
  const known = new Set(list.flatMap((s) => s.folders));
  let folders = [];
  try {
    folders = fs.readdirSync(path.join(game.modsPath, 'mods'));
  } catch {
    // no mods folder yet
  }
  for (const folder of folders) {
    if (!/^mod/i.test(folder) || folder.toLowerCase() === MERGED || known.has(folder.toLowerCase())) continue;
    const scripts = walkScripts(path.join(game.modsPath, 'mods', folder, 'content', 'scripts'));
    list.push({ id: null, name: folder, addedAt: 0, scripts, folders: [folder.toLowerCase()] });
  }
  return list;
}

// When Script Merger last wrote its version of a script (0 = never).
function mergedAt(game, script) {
  try {
    return fs.statSync(path.join(game.modsPath, 'mods', MERGED, 'content', 'scripts', script)).mtimeMs;
  } catch {
    return 0;
  }
}

function clashes(game, mine, others) {
  const own = new Map(mine.scripts.map((s) => [s.toLowerCase(), s]));
  const found = [];
  for (const other of others) {
    const shared = other.scripts.filter((s) => own.has(s.toLowerCase()));
    // A merge made after both mods were added already covers them.
    const open = shared.filter((s) => mergedAt(game, s) <= Math.max(mine.addedAt, other.addedAt));
    if (open.length) found.push({ mod: other.name, scripts: open.map((s) => path.posix.basename(s)) });
  }
  return found;
}

// For the mod list: Map of mod id -> [{ mod, scripts }].
function conflictsByMod(game, mods) {
  const result = new Map();
  if (game.strategy !== 'witcher3') return result;
  const all = sources(game, mods);
  for (const mine of all) {
    if (mine.id) result.set(mine.id, clashes(game, mine, all.filter((o) => o !== mine)));
  }
  return result;
}

// For the install preview. `waiting`: other mods in the same preview, as
// { name, files }. A merge that exists already can't include the new mod.
function conflictsForNew(game, mods, files, waiting = []) {
  if (game.strategy !== 'witcher3') return [];
  const found = scriptsIn(files);
  const folders = new Set(found.map((s) => s.folder));
  const mine = { scripts: found.filter((s) => s.folder !== MERGED).map((s) => s.script), addedAt: Infinity };
  const others = [
    ...sources(game, mods).filter((s) => s.id || !folders.has(s.folders[0])),
    ...waiting.map((w) => ({ name: w.name, addedAt: Infinity, scripts: scriptsIn(w.files).map((s) => s.script) })),
  ];
  return clashes(game, mine, others);
}

module.exports = { conflictsByMod, conflictsForNew };
