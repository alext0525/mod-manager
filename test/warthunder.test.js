const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { at, write, zip, saveGames, planned } = require('./helpers');

const modInstaller = require('../lib/modInstaller');
const modStore = require('../lib/modStore');
const gameDetect = require('../lib/gameDetect');
const steam = require('../lib/steam');
const installedPrograms = require('../lib/installedPrograms');
const { soundModsEnabled, status } = require('../lib/strategies/warthunder');

const WT = at('wt');
const CONFIG = path.join(WT, 'config.blk');
const ORIGINAL =
  'yunetwork{\r\n  a:b=no\r\n}\r\n\r\nsound{\r\n  speakerMode:t="speakers7.1"\r\n  fmod_sound_enable:b=yes\r\n}\r\n\r\nother{\r\n  name:t="caf\xe9"\r\n}\r\n';
write(path.join(WT, 'sound', 'tank_engines.assets.bank'));
write(path.join(WT, 'sound', 'tank_engines.bank'));
const reset = () => fs.writeFileSync(CONFIG, ORIGINAL, 'latin1');
const config = () => fs.readFileSync(CONFIG, 'latin1');
reset();
saveGames([{ id: 'war-thunder', name: 'War Thunder', strategy: 'warthunder', modsPath: WT, catalogId: 'war-thunder' }]);

const stage = (zipPath, extra) => modInstaller.stageMod({ gameId: 'war-thunder', zipPath, ...extra });
const install = (zipPath) => modInstaller.installMod({ gameId: 'war-thunder', zipPath });

test('a sound mod goes in sound\\mod, is switched on, and off again when it leaves', async () => {
  const mod = await install(zip('engines', { 'My Mod/tank_engines.assets.bank': 'x', 'My Mod/readme.txt': 'x' }));
  assert.ok(fs.existsSync(path.join(WT, 'sound', 'mod', 'tank_engines.assets.bank')));
  assert.equal(mod.warning, undefined);
  // Only the one line is added; everything else keeps its exact bytes.
  assert.equal(config(), ORIGINAL.replace('sound{\r\n', 'sound{\r\n  enable_mod:b=yes\r\n'));
  assert.equal(status(WT).warn, undefined);

  modInstaller.setModWanted(mod.id, false);
  assert.equal(soundModsEnabled(WT), false);
  assert.ok(!fs.existsSync(path.join(WT, 'sound', 'mod')));
  assert.ok(fs.existsSync(path.join(WT, 'sound', 'tank_engines.bank')));

  modInstaller.setModWanted(mod.id, true);
  assert.equal(soundModsEnabled(WT), true);
  reset(); // a launcher putting its own settings back
  assert.equal(status(WT).warn, true);
  assert.deepEqual(modInstaller.restoreGameConfigs(), []);
  assert.equal(soundModsEnabled(WT), true);

  // One the user added by hand keeps sound mods on.
  const own = write(path.join(WT, 'sound', 'mod', 'mine.bank'));
  await modInstaller.removeMod({ modId: mod.id });
  assert.equal(soundModsEnabled(WT), true);
  assert.ok(fs.existsSync(own));
  fs.rmSync(path.join(WT, 'sound', 'mod'), { recursive: true });
  reset();
});

test('a config without a sound block gets one', async () => {
  fs.writeFileSync(CONFIG, 'graphics{\n  sound{\n    x:i=1\n  }\n}\n');
  const mod = await install(zip('nosound', { 'tank_engines.bank': 'x' }));
  assert.equal(config(), 'graphics{\n  sound{\n    x:i=1\n  }\n}\n\nsound{\n  enable_mod:b=yes\n}\n');
  await modInstaller.removeMod({ modId: mod.id });
  reset();
});

test('if sound mods can\'t be switched on, nothing is left in the game', async () => {
  fs.rmSync(CONFIG);
  await assert.rejects(install(zip('noconfig', { 'tank_engines.bank': 'x' })), /no config\.blk/);
  assert.ok(!fs.existsSync(path.join(WT, 'sound', 'mod')));
  assert.equal(modStore.loadMods().length, 0);
  reset();
});

test('a bank the game doesn\'t have is pointed out', async () => {
  const s = await stage(zip('old', { 'gone_sound.bank': 'x' }));
  assert.match(s.warning, /no sound file called gone_sound\.bank/);
  modInstaller.discardStaged(s.stageId);
});

test('versions of a sound mod must be picked', async () => {
  const s = await stage(zip('versions', { 'Loud/tank_engines.bank': '1', 'Quiet/tank_engines.bank': '2' }));
  assert.equal(s.needsChoice, true);
  modInstaller.discardStaged(s.stageId);
});

test('skins go to UserSkins in their own folder and leave config.blk alone', async () => {
  const mod = await install(
    zip('skins', { 'Pack/tiger_a/tiger.blk': 'x', 'Pack/tiger_a/body.dds': 'x', 'Pack/tiger_a/info.txt': 'x', 'Pack/tiger_b/tiger.blk': 'x', 'Pack/tiger_b/body.tga': 'x' })
  );
  assert.equal(mod.kind, '2 skins');
  assert.ok(fs.existsSync(path.join(WT, 'UserSkins', 'tiger_a', 'body.dds')));
  assert.ok(fs.existsSync(path.join(WT, 'UserSkins', 'tiger_b', 'body.tga')));
  assert.equal(config(), ORIGINAL);
  await modInstaller.removeMod({ modId: mod.id });

  const s = await stage(zip('my_skin', { 'plane.blk': 'x', 'wing.dds': 'x' }));
  assert.deepEqual(planned(s), ['UserSkins/my_skin/plane.blk', 'UserSkins/my_skin/wing.dds']);
  modInstaller.discardStaged(s.stageId);
});

test('anything else for War Thunder is refused', async () => {
  await assert.rejects(stage(zip('hack', { 'aces.vromfs.bin': 'x', 'win64/aces.exe': 'x' })), /isn't a sound mod/);
});

test('War Thunder is found without Steam', () => {
  const real = [steam.findApp, steam.listInstalledApps, installedPrograms.findInstallDir];
  steam.findApp = () => null;
  steam.listInstalledApps = () => [];
  installedPrograms.findInstallDir = (name) => (name === 'War Thunder' ? WT : null);
  try {
    const row = gameDetect.scanSteam().find((g) => g.catalogId === 'war-thunder');
    assert.equal(row.modsPath, WT);
    assert.equal(gameDetect.guessFromFolder(WT).catalogId, 'war-thunder');
    saveGames([]);
    assert.deepEqual(gameDetect.addAllKnown(), ['War Thunder']);
  } finally {
    [steam.findApp, steam.listInstalledApps, installedPrograms.findInstallDir] = real;
  }
});
