const fs = require('fs');
const path = require('path');
const os = require('os');

const { extractArchive } = require('../extractor');

// GTA V / RDR2 script mods: Script Hook, ASI loaders and the mods that run on
// them all go into the game's install folder, laid out as in the archive. The
// files only sit there while the game is in modded mode (lib/modeSwitch.js).

// Something at this level that only makes sense in the game's root folder.
function isRootLevel(entries) {
  return entries.some((e) =>
    e.isDirectory()
      ? /^(scripts|mods|lml|plugins|update)$/i.test(e.name)
      : /\.(asi|dll)$/i.test(e.name)
  );
}

// Walks through wrapper folders ("MyMod v1.2/...") and Script Hook's "bin"
// folder down to the level that belongs in the game root.
function findRoot(dir, depth = 0) {
  if (depth > 4) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  if (isRootLevel(entries)) return dir;
  const dirs = entries.filter((e) => e.isDirectory());
  const bin = dirs.find((d) => d.name.toLowerCase() === 'bin');
  if (bin) return findRoot(path.join(dir, bin.name), depth + 1);
  if (dirs.length === 1) return findRoot(path.join(dir, dirs[0].name), depth + 1);
  return null;
}

// Readmes, screenshots and installers ride along in most archives. Inside
// mods\ and lml\ everything is game data and is kept.
const DOC_EXTS = /\.(txt|md|pdf|url|png|jpe?g|gif|bmp|webp|html?|rtf|docx?)$/i;
function isLeftOut(relPath) {
  const top = relPath.split(path.sep)[0].toLowerCase();
  if (top === 'mods' || top === 'lml') return false;
  const name = path.basename(relPath).toLowerCase();
  // Script Hook V's args.txt has made the game refuse to start since mid-2025.
  if (name === 'args.txt') return true;
  return DOC_EXTS.test(name) || name.endsWith('.exe');
}

function walkFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out);
    else out.push(path.relative(base, full));
  }
  return out;
}

// Lenny's Mod Loader (RDR2/GTA V) asset mods: a folder holding install.xml, or
// stream\ / replace\ folders. Each goes into the game's lml\<folder name>.
// Returns those folders relative to the archive root ('.' for the root).
function findLmlMods(files) {
  const dirs = new Set();
  for (const f of files) {
    const parts = f.split(path.sep);
    const lower = parts.map((p) => p.toLowerCase());
    if (lower[lower.length - 1] === 'install.xml') {
      dirs.add(parts.slice(0, -1).join(path.sep) || '.');
      continue;
    }
    const i = lower.findIndex((p, n) => n < lower.length - 1 && (p === 'stream' || p === 'replace'));
    if (i !== -1) dirs.add(parts.slice(0, i).join(path.sep) || '.');
  }
  // A folder inside another LML mod folder belongs to that mod.
  const list = [...dirs].sort((a, b) => a.length - b.length);
  return list.filter((d) => !list.some((o) => o !== d && (o === '.' || d.startsWith(o + path.sep))));
}

// Add-on vehicle/content packs: each folder holding a dlc.rpf (e.g. a car mod)
// becomes update\x64\dlcpacks\<name>. Packs already inside a mods\ folder
// are left where the archive has them.
function findDlcPacks(files, archivePath) {
  const packs = [];
  for (const f of files) {
    const parts = f.split(path.sep);
    if (parts[parts.length - 1].toLowerCase() !== 'dlc.rpf') continue;
    if (parts.slice(0, -1).some((p) => p.toLowerCase() === 'mods')) continue;
    let name = parts.length > 1 ? parts[parts.length - 2] : '';
    if (!name || /^(dlcpacks|x64|update|content)$/i.test(name)) {
      name = path.basename(archivePath, path.extname(archivePath)).replace(/[^\w-]/g, '_');
    }
    // Only the pack's own .rpf files; anything beside them (scripts, readmes)
    // is sorted like the rest of the archive.
    const dir = path.dirname(f);
    const own = files.filter((o) => path.dirname(o) === dir && /^dlc\d*\.rpf$/i.test(path.basename(o)));
    packs.push({ name, files: own });
  }
  return packs;
}

// Searches the game folder for any dlclist.xml configuration file.
function findDlcListPath(gameDir) {
  if (!gameDir || !fs.existsSync(gameDir)) return null;
  const candidates = [
    path.join(gameDir, 'dlclist.xml'),
    path.join(gameDir, 'update', 'dlclist.xml'),
    path.join(gameDir, 'update', 'x64', 'data', 'dlclist.xml'),
    path.join(gameDir, 'update', 'update.rpf', 'common', 'data', 'dlclist.xml'),
    path.join(gameDir, 'mods', 'update', 'update.rpf', 'common', 'data', 'dlclist.xml'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// Automatically inserts <Item>dlcpacks:/<carName>/</Item> into dlclist.xml if found.
function injectDlcList(gameDir, carName) {
  const file = findDlcListPath(gameDir);
  if (!file) return false;
  try {
    let content = fs.readFileSync(file, 'utf8');
    const escaped = carName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const itemRegex = new RegExp(`<Item>\\s*dlcpacks:[\\\\/]${escaped}[\\\\/]?\\s*<\\/Item>`, 'i');
    if (itemRegex.test(content)) return true;

    if (/<\/Paths>/i.test(content)) {
      content = content.replace(/([ \t]*)<\/Paths>/i, `$1\t<Item>dlcpacks:/${carName}/</Item>\n$1</Paths>`);
      fs.writeFileSync(file, content, 'utf8');
      return true;
    }
  } catch {}
  return false;
}

// Removes <Item>dlcpacks:/<carName>/</Item> from dlclist.xml. Failing to
// write it throws, so the game isn't called clean with the entry still there.
function removeDlcList(gameDir, carName) {
  const file = findDlcListPath(gameDir);
  if (!file) return false;
  const content = fs.readFileSync(file, 'utf8');
  const escaped = carName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const item = new RegExp(`[\\t ]*<Item>\\s*dlcpacks:[\\\\/]${escaped}[\\\\/]?\\s*<\\/Item>\\r?\\n?`, 'gi');
  const updated = content.replace(item, '');
  if (updated === content) return false;
  fs.writeFileSync(file, updated, 'utf8');
  return true;
}

// What a game-root-level set of files is, for the install preview.
function describeRoot(files) {
  const names = files.map((f) => f.toLowerCase().split(path.sep));
  const kinds = [];
  if (names.some((p) => p[p.length - 1] === 'scripthookv.dll')) kinds.push('Script Hook V');
  if (names.some((p) => p[p.length - 1] === 'scripthookrdr2.dll')) kinds.push('Script Hook RDR2');
  if (names.some((p) => p.length === 1 && p[0].endsWith('.asi'))) kinds.push('ASI plugin');
  if (names.some((p) => p[0] === 'scripts' && p.length > 1)) kinds.push('script mod (scripts\\)');
  if (names.some((p) => p[0] === 'plugins' && p.length > 1)) kinds.push('plugin mod (plugins\\)');
  if (names.some((p) => p[0] === 'lml' && p.length > 1)) kinds.push('Lenny\'s Mod Loader files');
  if (names.some((p) => p[0] === 'mods' && p.length > 1)) kinds.push('mods folder (asset replacements)');
  if (names.some((p) => p.includes('dlcpacks'))) kinds.push('Add-on DLC vehicle/asset pack');
  return kinds.length ? kinds.join(' + ') : 'game folder files';
}

// Moves one unpacked file into staging. Two files wanting the same place are
// alternatives, and one must never silently replace the other.
function put(scratch, rel, stagingDir, destRel, archiveName) {
  const dest = path.join(stagingDir, destRel);
  if (fs.existsSync(dest)) {
    throw new Error(
      `"${archiveName}" has more than one file that belongs at ${destRel} — usually alternative versions ` +
        `of the same mod. Unzip it, re-zip only the version you want, and drop that in.`
    );
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(path.join(scratch, rel), dest);
}

function pruneEmptyDirs(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(dir, entry.name);
    pruneEmptyDirs(full);
    if (fs.readdirSync(full).length === 0) fs.rmdirSync(full);
  }
}

// Sorts what's left of an archive once add-on packs are taken out. Each
// returns { used, kind, notes }, or null when the layout isn't its own.
function sortLml({ files, archivePath, lml, place }) {
  const mods = lml ? findLmlMods(files) : [];
  if (mods.length === 0) return null;
  const used = [];
  for (const dir of mods) {
    const name = dir === '.' ? path.basename(archivePath, path.extname(archivePath)) : path.basename(dir);
    for (const rel of files) {
      if (dir !== '.' && !rel.startsWith(dir + path.sep)) continue;
      const inner = dir === '.' ? rel : rel.slice(dir.length + 1);
      if (isLeftOut(inner) && !inner.includes(path.sep)) continue;
      place(rel, path.join('lml', name, inner));
      used.push(rel);
    }
  }
  return {
    used,
    kind: `Lenny's Mod Loader mod${mods.length > 1 ? 's' : ''}`,
    notes: ['Lenny\'s Mod Loader mods only load with Lenny\'s Mod Loader, Script Hook and an ASI loader installed.'],
  };
}

// Loose .cs/.vb/.lua files: they go into scripts\, and files beside or below
// them keep their place relative to the script.
function sortLooseScripts({ files, place }) {
  const isScript = (f) => /\.(cs|vb|lua)$/i.test(f);
  const dirs = [...new Set(files.filter(isScript).map((f) => path.dirname(f)))].sort((a, b) => b.length - a.length);
  if (dirs.length === 0) return null;
  const used = [];
  for (const rel of files) {
    if (isLeftOut(rel)) continue;
    const home = dirs.find((d) => d === '.' || rel.startsWith(d + path.sep));
    if (home === undefined) continue;
    place(rel, path.join('scripts', home === '.' ? rel : rel.slice(home.length + 1)));
    used.push(rel);
  }
  return {
    used,
    kind: 'script mod (scripts\\)',
    notes: ['Script mod files placed in scripts\\ folder. Requires Script Hook V .NET (for .cs/.vb) or a Lua loader (for .lua).'],
  };
}

function sortGameLayout({ files, scratch, place }) {
  const root = findRoot(scratch);
  if (!root) return null;
  const prefix = path.relative(scratch, root);
  const used = [];
  const kept = [];
  for (const rel of files) {
    if (prefix && !rel.startsWith(prefix + path.sep)) continue;
    const inner = prefix ? rel.slice(prefix.length + 1) : rel;
    if (isLeftOut(inner)) continue;
    place(rel, inner);
    used.push(rel);
    kept.push(inner);
  }
  if (kept.length === 0) return null;
  const notes = kept.some((f) => f.toLowerCase().startsWith('mods' + path.sep))
    ? ['Files in the mods folder only load with OpenIV.asi and an ASI loader installed.']
    : [];
  return { used, kind: describeRoot(kept), notes };
}

// .rpf files that would land on (or beside) the game's own archives. Inside a
// mods\ or lml\ folder, or a Lenny's Mod Loader mod, they're replacements a
// loader reads, and the originals stay untouched.
function looseRpfs(files, lml) {
  const lmlDirs = lml ? findLmlMods(files) : [];
  return files.filter(
    (f) =>
      /\.rpf$/i.test(f) &&
      !f.split(path.sep).slice(0, -1).some((p) => /^(mods|lml)$/i.test(p)) &&
      !lmlDirs.some((d) => d === '.' || f.startsWith(d + path.sep))
  );
}

// `dlcPacks`: whether this game loads add-on packs (GTA V does, RDR2 doesn't).
async function prepare({ archivePath, stagingDir, lml = false, dlcPacks = false, targetDir }) {
  const archiveName = path.basename(archivePath);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rockstar-prep-'));
  try {
    await extractArchive(archivePath, scratch);
    const all = walkFiles(scratch);

    if (all.some((f) => f.toLowerCase().endsWith('.oiv'))) {
      throw new Error(
        `"${archiveName}" is an OpenIV package (.oiv). Those are installed with OpenIV's Package ` +
          `Installer into the game's mods folder, which this app can't switch on and off. If you ` +
          `do install one by hand, the app will see the mods folder and block "Play online" until ` +
          `it's gone.`
      );
    }

    const place = (rel, destRel) => put(scratch, rel, stagingDir, destRel, archiveName);
    const used = new Set();
    const kinds = [];
    const notes = [];
    let warning;

    // 1. Add-on packs.
    const packs = dlcPacks ? findDlcPacks(all, archivePath) : [];
    for (const pack of packs) {
      for (const rel of pack.files) {
        place(rel, path.join('update', 'x64', 'dlcpacks', pack.name, path.basename(rel)));
        used.add(rel);
      }
    }
    if (packs.length) {
      const names = packs.map((p) => p.name);
      kinds.push(`Add-on DLC pack (${names.join(', ')})`);
      notes.push('Add-on packs also need Script Hook V, an ASI loader and Packfile Limit Adjuster.');
      if (findDlcListPath(targetDir)) {
        notes.push('dlclist.xml is updated automatically while the mod is in the game.');
      } else {
        warning =
          `${names.length > 1 ? 'These packs' : 'This pack'} won't show up in the game yet. GTA only loads packs ` +
          `listed in dlclist.xml, and that list is inside update.rpf, which this app can't edit. Using a tool that can ` +
          `edit .rpf files, add ${names.map((n) => `<Item>dlcpacks:/${n}/</Item>`).join(' and ')} to a copy of ` +
          `update.rpf in the game's mods folder. Never change the original: this app can't see changes inside ` +
          `.rpf files, so "Play online" couldn't warn you.`;
      }
    }

    // 2. Everything else in the archive. Folders emptied by step 1 go, or they
    //    would look like part of the layout.
    pruneEmptyDirs(scratch);
    const rest = all.filter((f) => !used.has(f));
    const loose = looseRpfs(rest, lml);
    if (loose.length) {
      throw new Error(
        `"${archiveName}" contains .rpf files that replace the game's own (${loose.slice(0, 3).map((f) => path.basename(f)).join(', ')}` +
          `${loose.length > 3 ? '…' : ''}). They can't go into the game folder without overwriting base game files. ` +
          `Use a version packed as a mods folder${dlcPacks ? ', an add-on pack (dlc.rpf)' : ''} or a Lenny's Mod Loader mod instead.`
      );
    }
    const context = { files: rest, scratch, archivePath, lml, place };
    const sorted = sortGameLayout(context) || sortLml(context) || sortLooseScripts(context);
    if (sorted) {
      sorted.used.forEach((f) => used.add(f));
      kinds.push(sorted.kind);
      notes.push(...sorted.notes);
    } else if (packs.length === 0) {
      throw new Error(
        `"${archiveName}" doesn't look like a mod the app can place: no .asi or .dll file, no ` +
          `scripts, mods, lml or plugins folder` +
          (lml ? ', and no Lenny\'s Mod Loader folder (install.xml, stream or replace).' : '.')
      );
    }

    const skipped = all.filter((f) => !used.has(f));
    return { skipped, skippedFiles: skipped.length, kind: kinds.join(' + '), notes, warning };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// Root-folder names that always mean mods — even ones already there when the
// clean snapshot was taken, e.g. Script Hook copied in by hand.
const MOD_MARKERS = [
  /\.asi$/i,
  // Script Hook, and the DLL names an ASI loader can go by.
  /^(scripthookv|scripthookrdr2|scripthookvdotnet\d*|dinput8|version|dsound|winmm|xinput\d[\d_]*)\.dll$/i,
  /^(scripts|mods|lml|plugins)$/i,
];

function isModMarker(name) {
  return MOD_MARKERS.some((re) => re.test(path.basename(name)));
}

// Folders below the root that are checked too: add-on packs go in dlcpacks.
const DEEP_DIRS = ['update', path.join('update', 'x64'), path.join('update', 'x64', 'dlcpacks')];
const DLCPACKS = DEEP_DIRS[2] + path.sep;

// Rockstar's own packs. The dated names are ones only a game update adds, so
// new ones are accepted; the wider pattern is for the first snapshot only.
const DATED_PACK = /^((mp|patch)20\d\d_\d\d(_g9ec)?|patchday\w*ng)$/i;
const ROCKSTAR_PACK = /^(mp\w+|patch\w+)$/i;

function isNewRockstarPack(name) {
  return name.startsWith(DLCPACKS) && DATED_PACK.test(path.basename(name));
}

function readNames(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return []; // not every game has these folders
  }
}

// Everything in the checked folders below the root, as paths from the root.
function deepEntries(installDir) {
  return DEEP_DIRS.flatMap((dir) => readNames(path.join(installDir, dir)).map((n) => path.join(dir, n))).filter(
    (name) => !DEEP_DIRS.some((d) => d.toLowerCase() === name.toLowerCase())
  );
}

function deepSnapshot(installDir) {
  return deepEntries(installDir).filter(
    (name) => !isModMarker(name) && (!name.startsWith(DLCPACKS) || ROCKSTAR_PACK.test(path.basename(name)))
  );
}

// What the game folder looks like clean: everything there now except anything
// that's obviously a mod. Taken when the game is added.
function takeSnapshot(installDir) {
  return [...fs.readdirSync(installDir).filter((name) => !isModMarker(name)), ...deepSnapshot(installDir)];
}

module.exports = {
  id: 'rockstar',
  prepare,
  isModMarker,
  takeSnapshot,
  deepEntries,
  deepSnapshot,
  isNewRockstarPack,
  findDlcListPath,
  injectDlcList,
  removeDlcList,
  // Files are only in the game folder in modded mode.
  switchable: true,
  rootLabel: 'Game folder',
  hint: 'Script mods (Script Hook, .asi, scripts\\), Lenny\'s Mod Loader mods and GTA V add-on packs — only in the game folder while modded mode is on.',
};
