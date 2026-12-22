const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
process.env.MOD_MANAGER_SETTLE_MS = '60';
const { at, write, zip, saveGames } = require('./helpers');

const { gamesFor, guessGames } = require('../lib/gameGuess');
const downloads = require('../lib/downloads');
const settings = require('../lib/settings');
const play = require('../lib/play');
const steam = require('../lib/steam');

const WT = at('wt');
write(path.join(WT, 'launcher.exe'));
fs.mkdirSync(at('gta'), { recursive: true });
saveGames([
  { id: 'ready-or-not', name: 'Ready or Not', strategy: 'paks', modsPath: at('ron'), catalogId: 'ready-or-not' },
  { id: 'beamng-drive', name: 'BeamNG', strategy: 'beamng', modsPath: at('bng'), catalogId: 'beamng-drive', steamAppId: '284160' },
  { id: 'gta-v-enhanced', name: 'GTA', strategy: 'rockstar', modsPath: at('gta'), catalogId: 'gta-v-enhanced' },
  { id: 'rdr2', name: 'RDR2', strategy: 'rockstar', modsPath: at('gta'), catalogId: 'rdr2' },
  { id: 'war-thunder', name: 'War Thunder', strategy: 'warthunder', modsPath: WT, catalogId: 'war-thunder' },
]);

test('each game\'s mods are recognised from their file names', () => {
  const cases = [
    [['Map/pakchunk99-Map.pak', 'readme.txt'], ['ready-or-not']],
    [['Mod/Scripts/main.lua'], ['ready-or-not']],
    [['data3.pak'], ['dying-light-the-beast']],
    [['CoolMod.pak'], ['ready-or-not', 'dying-light-the-beast']],
    [['vehicles/car/car.jbeam'], ['beamng-drive']],
    [['Wrap/levels/city/info.json'], ['beamng-drive']],
    [['my_car/data.acd', 'my_car/car.kn5', 'my_car/sfx/my_car.bank'], ['assetto-corsa']],
    [['content\\tracks\\t\\ui\\ui_track.json'], ['assetto-corsa']],
    [['car.kspkg'], ['assetto-corsa-evo']],
    [['modX/content/scripts/game/player.ws'], ['witcher-3']],
    [['tank_engines.assets.bank'], ['war-thunder']],
    [['skin/tiger.blk', 'skin/body.dds'], ['war-thunder']],
    [['bin/ScriptHookV.dll', 'bin/dinput8.dll'], ['gta-v-enhanced', 'gta-v-legacy']],
    [['ScriptHookRDR2.dll', 'x.asi'], ['rdr2']],
    [['Trainer.asi'], ['gta-v-enhanced', 'gta-v-legacy', 'rdr2']],
    [['holiday/photo1.jpg', 'notes.docx', 'config.json'], []],
    [['setup.exe', 'lib/a.dll'], []],
  ];
  for (const [files, expected] of cases) assert.deepEqual(gamesFor(files), expected, files.join(', '));
});

test('only games in the user\'s list are offered, damaged files are not', async () => {
  const s = await guessGames(zip('asi', { 'Trainer.asi': 'x' }));
  assert.deepEqual(s.gameIds, ['gta-v-enhanced', 'rdr2']);
  const w = await guessGames(zip('witcher', { 'modX/content/blob0.bundle': 'x' }));
  assert.deepEqual(w, { gameIds: [], looksLike: ['The Witcher 3: Wild Hunt'] });
  assert.deepEqual((await guessGames(write(at('bad.zip'), 'not a zip'))).gameIds, []);
});

const until = async (what) => {
  for (let i = 0; i < 100; i += 1) {
    if (what()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};
const quiet = () => new Promise((r) => setTimeout(r, 700));

test('new mods in Downloads are offered once; old and other files are not', async () => {
  const dir = at('downloads');
  const mod = zip('car', { 'vehicles/car/car.jbeam': 'x' });
  fs.mkdirSync(dir);
  fs.copyFileSync(mod, path.join(dir, 'old.zip'));
  await new Promise((r) => setTimeout(r, 50));
  downloads.start(dir, () => {});
  try {
    await quiet();
    assert.deepEqual(downloads.list(), []);

    const holiday = path.join(dir, 'photos.zip');
    fs.copyFileSync(zip('photos', { 'a.jpg': 'x' }), holiday);
    // As a browser does it: a part file, renamed when finished.
    fs.copyFileSync(mod, path.join(dir, 'new.zip.crdownload'));
    await quiet();
    assert.deepEqual(downloads.list(), []);
    fs.renameSync(path.join(dir, 'new.zip.crdownload'), path.join(dir, 'new.zip'));
    await until(() => downloads.list().length === 1);
    assert.deepEqual(downloads.list()[0], { path: path.join(dir, 'new.zip'), name: 'new.zip', gameIds: ['beamng-drive'] });

    // Still offered after a restart until it's dealt with, then never again.
    downloads.start(dir, () => {});
    await until(() => downloads.list().length === 1);
    assert.deepEqual(downloads.dismiss([path.join(dir, 'new.zip')]), []);
    downloads.start(dir, () => {});
    await quiet();
    assert.deepEqual(downloads.list(), []);

    // One that's deleted or moved away is dropped.
    fs.copyFileSync(mod, path.join(dir, 'gone.zip'));
    await until(() => downloads.list().length === 1);
    fs.rmSync(path.join(dir, 'gone.zip'));
    await until(() => downloads.list().length === 0);
    assert.ok(fs.existsSync(holiday));
  } finally {
    downloads.stop();
  }
  assert.equal(settings.load().watchDownloads, true);
});

test('Play: Steam games through Steam, War Thunder through its launcher, GTA not from here', async () => {
  const real = steam.findApp;
  steam.findApp = (id) => (id === '284160' ? { appId: id } : null);
  try {
    assert.deepEqual(await play.play('beamng-drive'), { name: 'BeamNG', through: 'Steam' });
    assert.deepEqual(await play.play('war-thunder'), { name: 'War Thunder', through: 'its launcher' });
    // GTA must go through the modded/clean check.
    await assert.rejects(play.play('gta-v-enhanced'), /can't be started from here/);
    await assert.rejects(play.play('ready-or-not'), /can't be started from here/);
  } finally {
    steam.findApp = real;
  }
});
