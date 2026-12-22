const fs = require('fs');
const path = require('path');
const os = require('os');

const { extractArchive } = require('../extractor');
const {
  walkFiles,
  moveInto,
  expandNestedArchives,
  isUnder,
  findVariants,
  defaultSelection,
  filterSelected,
} = require('./files');

// War Thunder officially supports two kinds of mod:
//   sound mods — .bank files in <game>\sound\mod, which the game only reads
//                with enable_mod:b=yes in the sound block of config.blk
//                (https://wiki.warthunder.com/Sound_modifications)
//   skins      — a folder with a .blk and its textures in <game>\UserSkins,
//                picked per vehicle in the game (https://wiki.warthunder.com/Custom_skins)
// Nothing else in the game folder may be changed: the game has anti-cheat.

const SOUND_MOD_DIR = path.join('sound', 'mod');
const isBank = (f) => /\.bank$/i.test(f);
const isTexture = (f) => /\.(dds|tga|png|jpe?g)$/i.test(f);

// Folders that directly hold a .blk and at least one texture.
function findSkinDirs(files) {
  const dirs = new Set(files.filter((f) => /\.blk$/i.test(f)).map((f) => path.dirname(f)));
  return [...dirs].filter((d) => files.some((f) => isTexture(f) && path.dirname(f) === d));
}

// Sound banks replace the game's own by name, so one the game doesn't have
// is probably from an old version of the game.
function unknownBanks(targetDir, names) {
  let own;
  try {
    own = new Set(fs.readdirSync(path.join(targetDir, 'sound')).map((n) => n.toLowerCase()));
  } catch {
    return [];
  }
  return names.filter((n) => !own.has(n.toLowerCase()));
}

async function prepare({ archivePath, stagingDir, modName, targetDir, variants: chosen }) {
  const archiveName = path.basename(archivePath);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-prep-'));
  try {
    await extractArchive(archivePath, scratch);
    await expandNestedArchives(scratch);
    const allFiles = walkFiles(scratch);

    const versions = findVariants(allFiles, isBank, ['sound', 'mod']);
    const selection = chosen || (versions ? defaultSelection(versions) : []);
    const variantInfo = versions && {
      groups: versions.groups.map((g) => ({ ...g, selected: selection.includes(g.id) })),
    };
    if (versions && selection.length === 0) {
      return {
        needsChoice: true,
        variants: variantInfo,
        placements: [],
        kind: `${versions.groups.length} versions inside — pick which to install`,
      };
    }
    const files = filterSelected(allFiles, versions, selection);
    const banks = files.filter(isBank);
    const skinDirs = findSkinDirs(files);
    if (!banks.length && !skinDirs.length) {
      throw new Error(
        `"${archiveName}" isn't a sound mod (.bank files) or a skin (a folder with a .blk file and its ` +
          `textures). Those are the only War Thunder mods this app installs — other changed game files ` +
          `can get an account banned.`
      );
    }

    const used = new Set();
    const put = (rel, dest) => {
      moveInto(path.join(scratch, rel), path.join(stagingDir, dest), archiveName);
      used.add(rel);
    };
    for (const rel of banks) put(rel, path.join(SOUND_MOD_DIR, path.basename(rel)));
    for (const dir of skinDirs) {
      const folder = dir === '.' ? modName : path.basename(dir);
      const inside = files.filter((f) => isUnder(dir, f) && !used.has(f) && (isTexture(f) || /\.blk$/i.test(f)));
      for (const rel of inside) {
        // A skin folder inside this one is its own skin.
        if (skinDirs.some((d) => d !== dir && isUnder(dir, d) && isUnder(d, rel))) continue;
        put(rel, path.join('UserSkins', folder, dir === '.' ? rel : rel.slice(dir.length + 1)));
      }
    }

    const notes = [];
    let warning;
    if (banks.length) {
      notes.push(
        'Sound mods are switched on in config.blk (enable_mod) for you. Close the War Thunder launcher ' +
          'before installing, since it can write its own settings back.'
      );
      const unknown = unknownBanks(targetDir, banks.map((f) => path.basename(f)));
      if (unknown.length) {
        warning =
          `The game has no sound file called ${unknown.slice(0, 3).join(', ')}` +
          `${unknown.length > 3 ? ` (and ${unknown.length - 3} more)` : ''}, so ` +
          `${unknown.length === banks.length ? 'this mod' : 'that part of the mod'} probably won't be heard. ` +
          'It may be made for another version of the game.';
      }
    }
    if (skinDirs.length) {
      notes.push('Pick the skin in the game: Customization → User Skin, on the vehicle it was made for. Only you see it.');
    }

    const kinds = [];
    if (banks.length) kinds.push('Sound mod');
    if (skinDirs.length) kinds.push(skinDirs.length === 1 ? 'Skin' : `${skinDirs.length} skins`);
    const skipped = files.filter((f) => !used.has(f));
    return {
      skipped,
      skippedFiles: skipped.length,
      kind: kinds.join(' + '),
      notes,
      warning,
      warningLabel: warning && 'May not match the game',
      variants: variantInfo || undefined,
    };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const configPath = (gameDir) => path.join(gameDir, 'config.blk');
// Only the top-level block: column 0, as the game writes it.
const SOUND_BLOCK = /^(sound[ \t]*\{)([\s\S]*?)(^\})/m;
const ENABLE_LINE = /^([ \t]*enable_mod:b[ \t]*=[ \t]*)(\w+)/m;

function soundModsEnabled(gameDir) {
  let text;
  try {
    text = fs.readFileSync(configPath(gameDir), 'latin1');
  } catch {
    return false;
  }
  const line = ((text.match(SOUND_BLOCK) || [])[2] || '').match(ENABLE_LINE);
  return Boolean(line && /^(yes|true|on|1)$/i.test(line[2]));
}

// Changes only the enable_mod line. latin1 keeps every other byte as it is.
function setSoundMods(gameDir, on) {
  if (soundModsEnabled(gameDir) === on) return;
  const file = configPath(gameDir);
  if (!fs.existsSync(file)) {
    throw new Error('War Thunder has no config.blk yet. Start the game once, close it, then try again.');
  }
  const text = fs.readFileSync(file, 'latin1');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const value = on ? 'yes' : 'no';
  let next;
  if (SOUND_BLOCK.test(text)) {
    next = text.replace(SOUND_BLOCK, (all, open, body, close) =>
      ENABLE_LINE.test(body)
        ? open + body.replace(ENABLE_LINE, (m, key) => key + value) + close
        : `${open}${eol}  enable_mod:b=${value}${body}${close}`
    );
  } else {
    next = `${text.replace(/\s*$/, '')}${eol}${eol}sound{${eol}  enable_mod:b=${value}${eol}}${eol}`;
  }
  // Written beside it and swapped in, so a crash can't leave half a config.
  const temp = `${file}.modmanager`;
  try {
    fs.writeFileSync(temp, next, 'latin1');
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function installedBanks(gameDir) {
  try {
    return fs.readdirSync(path.join(gameDir, SOUND_MOD_DIR)).filter(isBank);
  } catch {
    return [];
  }
}

// Called after a mod's files went in or out: sound mods are on while there are
// any in sound\mod (the app's or the user's own), and off after the last one.
function syncConfig(gameDir, files) {
  if (!files.some((f) => isUnder(SOUND_MOD_DIR, f))) return;
  setSoundMods(gameDir, installedBanks(gameDir).length > 0);
}

function status(gameDir) {
  if (!installedBanks(gameDir).length) return null;
  return soundModsEnabled(gameDir)
    ? { text: 'Sound mods are switched on in config.blk.' }
    : {
        text: 'Sound mods are switched off in config.blk, so they won\'t be heard. Close the game and its launcher, then restart this app to switch them back on.',
        warn: true,
      };
}

module.exports = {
  id: 'warthunder',
  prepare,
  syncConfig,
  status,
  soundModsEnabled,
  rootLabel: 'Game folder',
  hint: 'Sound mods (.bank) go into sound\\mod and are switched on for you; skins go into UserSkins.',
};
