const path = require('path');

const gameStore = require('./gameStore');
const { listArchive } = require('./extractor');
const { getKnownGame } = require('./gameCatalog');

// Which game a mod is for, judged from the file names inside it (nothing is
// unpacked). Each rule names the catalog games it fits; rules are tried in
// order and the first match decides, so the surest signs come first. When a
// rule fits several games the user is asked — a guess is never made for them.
const GTA = ['gta-v-enhanced', 'gta-v-legacy'];
const RULES = [
  // Assetto Corsa EVO packages and tracks.
  { games: ['assetto-corsa-evo'], test: /\.kspkg$/ },
  // Unreal: UE4SS, IoStore pairs, and the names Unreal gives its paks.
  { games: ['ready-or-not'], test: /(^|\/)ue4ss\.dll$|\/scripts\/main\.lua$|\.(ucas|utoc)$|(^|\/)pakchunk[^/]*\.pak$|_p\.pak$|(^|\/)logicmods\/.*\.pak$|worldgen[^/]*\.sav$/ },
  // Dying Light's own names for mod paks.
  { games: ['dying-light-the-beast'], test: /(^|\/)data\d\.pak$/ },
  { games: ['ready-or-not', 'dying-light-the-beast'], test: /\.pak$/ },
  { games: ['witcher-3'], test: /(^|\/)(mod|dlc)[^/]*\/content\/.*\.(bundle|ws|store|cache|w3strings)$/ },
  // Original Assetto Corsa. Its cars carry .bank sound files too, so this
  // comes before War Thunder.
  {
    games: ['assetto-corsa'],
    test: /\.kn5$|(^|\/)(data\.acd|ui_car\.json|ui_track\.json|ui_skin\.json)$|(^|\/)content\/(cars|tracks)\/|(^|\/)apps\/(python|lua)\//,
  },
  { games: ['assetto-corsa-evo'], test: /\.track$/ },
  {
    games: ['beamng-drive'],
    test: /\.(jbeam|cdae)$|(^|\/)vehicles\/[^/]+\/.*\.(pc|dae|materials\.json)$|(^|\/)levels\/[^/]+\/.*(info\.json|\.level\.json|\.ter|\.mis|\.prefab|\.dae)$|(^|\/)mod_info\/|(^|\/)lua\/(ge|vehicle)\/|(^|\/)ui\/modules\/apps\//,
  },
  { games: ['rdr2'], test: /(^|\/)scripthookrdr2\.dll$/ },
  { games: GTA, test: /(^|\/)(scripthookv\.dll|scripthookvdotnet[^/]*|dlc\.rpf)$|\.oiv$|(^|\/)scripts\/.*\.(cs|vb|dll)$/ },
  { games: [...GTA, 'rdr2'], test: /\.(asi|rpf|ytd|yft|ydr|ymap|ytyp)$|(^|\/)lml\// },
];

const isWarThunder = (files) =>
  files.some((f) => f.endsWith('.bank')) ||
  files.some((f) => f.endsWith('.blk') && files.some((o) => /\.(dds|tga)$/.test(o) && path.posix.dirname(o) === path.posix.dirname(f)));

// Catalog ids the listed files fit; [] when nothing is recognised.
function gamesFor(names) {
  const files = names.map((f) => f.replace(/\\/g, '/').toLowerCase());
  const rule = RULES.find((r) => files.some((f) => r.test.test(f)));
  if (rule) return rule.games;
  return isWarThunder(files) ? ['war-thunder'] : [];
}

// The user's games a mod file fits: { gameIds, looksLike }. `looksLike` names
// the games it's for even if none of them has been added.
async function guessGames(filePath) {
  let names;
  try {
    names = path.extname(filePath).toLowerCase() === '.kspkg' ? [path.basename(filePath)] : await listArchive(filePath);
  } catch {
    return { gameIds: [], looksLike: [] }; // damaged or locked: installing it says why
  }
  const fits = gamesFor(names);
  const gameIds = gameStore
    .loadGames()
    .filter((g) => fits.includes(g.catalogId || g.id))
    .map((g) => g.id);
  return { gameIds, looksLike: fits.map((id) => getKnownGame(id).name) };
}

module.exports = { gamesFor, guessGames };
