const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { path7za } = require('7zip-bin');

// Every test file gets its own temp folder standing in for Documents\Mod
// Manager, AppData and the games. Require this before anything in lib/, which
// reads MOD_MANAGER_HOME when it loads. MOD_MANAGER_NO_LAUNCH keeps "Play"
// from starting a real game.
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-manager-test-'));
process.env.MOD_MANAGER_HOME = path.join(ROOT, 'home');
process.env.LOCALAPPDATA = path.join(ROOT, 'localappdata');
process.env.MOD_MANAGER_NO_LAUNCH = '1';
process.on('exit', () => fs.rmSync(ROOT, { recursive: true, force: true }));

const at = (...parts) => path.join(ROOT, ...parts);

function write(file, text = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// Builds <name>.zip from { 'path/in/zip': 'contents' }.
let built = 0;
function zip(name, files) {
  built += 1;
  const dir = at('archives', String(built));
  for (const [rel, text] of Object.entries(files)) write(path.join(dir, 'src', rel), text);
  const out = path.join(dir, `${name}.zip`);
  execFileSync(path7za, ['a', '-bso0', out, '.'], { cwd: path.join(dir, 'src') });
  return out;
}

function saveGames(games) {
  write(at('home', 'data', 'games.json'), JSON.stringify(games));
}

// The files a preview would put in place, with forward slashes, sorted.
function planned(summary) {
  return summary.destinations.flatMap((d) => d.files.map((f) => f.replace(/\\/g, '/'))).sort();
}

module.exports = { at, write, zip, saveGames, planned };
