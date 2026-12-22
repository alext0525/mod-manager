const fs = require('fs');
const path = require('path');

const settings = require('./settings');
const { guessGames } = require('./gameGuess');
const { SUPPORTED_EXTENSIONS } = require('./extractor');

// Watches the Downloads folder and reports finished files that are clearly
// mods for one of the user's games. Files are only listed and read here, never
// changed. Anything not recognised is ignored: most zips aren't mods.

const EXTS = [...SUPPORTED_EXTENSIONS, '.kspkg'];
const SETTLE_MS = Number(process.env.MOD_MANAGER_SETTLE_MS) || 1500;

let watcher = null;
let timer = null;
let folder = null;
let report = () => {};
let checking = false;
let again = false;
let sizes = new Map(); // size at the last look, to spot files still downloading
const offers = new Map(); // path -> { path, name, gameIds }
const looked = new Map(); // path -> stamp of files already looked into

// When a file arrived. Some browsers keep the server's date as the modified
// time, so the creation time counts too.
const arrived = (stat) => Math.max(stat.birthtimeMs, stat.mtimeMs);

function candidates() {
  const since = settings.load().downloadsSeenUntil;
  return fs
    .readdirSync(folder)
    .filter((n) => EXTS.includes(path.extname(n).toLowerCase()))
    .map((name) => {
      const file = path.join(folder, name);
      try {
        const stat = fs.statSync(file);
        return stat.isFile() && { file, name, size: stat.size, at: arrived(stat) };
      } catch {
        return null; // gone again
      }
    })
    .filter((f) => f && f.size > 0 && f.at > since);
}

async function check() {
  if (checking) {
    again = true;
    return;
  }
  checking = true;
  again = false;
  try {
    let changed = false;
    for (const file of offers.keys()) {
      if (!fs.existsSync(file)) {
        offers.delete(file);
        changed = true;
      }
    }
    const found = candidates();
    const before = sizes;
    sizes = new Map(found.map((f) => [f.file, f.size]));
    for (const f of found) {
      if (before.get(f.file) !== f.size) {
        again = true; // new or still growing: look again once it settles
        continue;
      }
      const stamp = `${f.size}:${f.at}`;
      if (looked.get(f.file) === stamp) continue;
      looked.set(f.file, stamp);
      const { gameIds } = await guessGames(f.file);
      if (!watcher || !gameIds.length || !fs.existsSync(f.file)) continue;
      offers.set(f.file, { path: f.file, name: f.name, gameIds, at: f.at });
      changed = true;
    }
    if (changed) report(list());
  } catch {
    // folder missing or unreadable — nothing to offer
  } finally {
    checking = false;
    if (again) schedule();
  }
}

function schedule() {
  if (!watcher) return;
  clearTimeout(timer);
  timer = setTimeout(check, SETTLE_MS);
}

function start(dir, onOffers) {
  stop();
  folder = dir;
  report = onOffers;
  // Switched on for the first time: only what arrives from now on.
  if (!settings.load().downloadsSeenUntil) settings.update({ downloadsSeenUntil: Date.now() });
  try {
    watcher = fs.watch(dir, schedule);
    watcher.on('error', stop);
  } catch {
    watcher = null;
    return;
  }
  schedule();
}

function stop() {
  clearTimeout(timer);
  if (watcher) watcher.close();
  watcher = null;
  offers.clear();
  looked.clear();
  sizes = new Map();
}

function list() {
  return [...offers.values()].map(({ path: file, name, gameIds }) => ({ path: file, name, gameIds }));
}

// The user has dealt with an offer (installed it or said no). Once none are
// left, everything up to now counts as seen, also after a restart.
function dismiss(files) {
  let newest = settings.load().downloadsSeenUntil || 0;
  for (const file of files) {
    const offer = offers.get(file);
    if (offer) newest = Math.max(newest, offer.at);
    offers.delete(file);
  }
  if (offers.size === 0) settings.update({ downloadsSeenUntil: newest });
  return list();
}

module.exports = { start, stop, list, dismiss };
