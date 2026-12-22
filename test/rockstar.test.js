const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { at, write, zip, saveGames, planned } = require('./helpers');

const rockstar = require('../lib/strategies/rockstar');
const modInstaller = require('../lib/modInstaller');
const modeSwitch = require('../lib/modeSwitch');
const gameStore = require('../lib/gameStore');
const steam = require('../lib/steam');

const GTA = at('gta');
const PACKS = path.join(GTA, 'update', 'x64', 'dlcpacks');

write(path.join(GTA, 'GTA5_Enhanced.exe'));
write(path.join(GTA, 'common.rpf'));
write(path.join(GTA, 'update', 'update.rpf'));
write(path.join(PACKS, 'mpheist', 'dlc.rpf'));
write(path.join(PACKS, 'patchday27g9ecng', 'dlc.rpf'));
write(at('rdr2', 'RDR2.exe'));

saveGames([
  {
    id: 'gta-v-enhanced', name: 'GTA V Enhanced', strategy: 'rockstar', modsPath: GTA,
    catalogId: 'gta-v-enhanced', steamAppId: '3240220', mode: 'clean', cleanSnapshot: rockstar.takeSnapshot(GTA),
  },
  {
    id: 'rdr2', name: 'RDR2', strategy: 'rockstar', modsPath: at('rdr2'),
    catalogId: 'rdr2', steamAppId: '1174180', mode: 'clean', cleanSnapshot: rockstar.takeSnapshot(at('rdr2')),
  },
]);

const gta = () => gameStore.getGame('gta-v-enhanced');
const stage = (zipPath, gameId = 'gta-v-enhanced') => modInstaller.stageMod({ gameId, zipPath });
async function preview(zipPath, gameId) {
  const summary = await stage(zipPath, gameId);
  modInstaller.discardStaged(summary.stageId);
  return summary;
}

test('add-on car goes to dlcpacks and says it needs a dlclist.xml entry', async () => {
  const s = await preview(zip('supra', { 'supra/dlc.rpf': 'x', 'supra/readme.txt': 'x' }));
  assert.deepEqual(planned(s), ['update/x64/dlcpacks/supra/dlc.rpf']);
  assert.match(s.warning, /won't show up in the game yet/);
  assert.match(s.warning, /<Item>dlcpacks:\/supra\/<\/Item>/);
});

test('scripts packed with an add-on car are installed too', async () => {
  const beside = await preview(zip('car1', { 'car/dlc.rpf': 'x', 'scripts/CarMenu.dll': 'x' }));
  assert.deepEqual(planned(beside), ['scripts/CarMenu.dll', 'update/x64/dlcpacks/car/dlc.rpf']);
  assert.deepEqual(beside.skipped, []);
  assert.ok(beside.missing.includes('Script Hook V .NET'));

  const inside = await preview(zip('car2', { 'car/dlc.rpf': 'x', 'car/scripts/CarMenu.dll': 'x' }));
  assert.deepEqual(planned(inside), ['scripts/CarMenu.dll', 'update/x64/dlcpacks/car/dlc.rpf']);

  const wrapped = await preview(zip('car3', { 'car/dlc.rpf': 'x', 'Extras/scripts/CarMenu.dll': 'x' }));
  assert.deepEqual(planned(wrapped), ['scripts/CarMenu.dll', 'update/x64/dlcpacks/car/dlc.rpf']);
});

test('mods-folder replacements are accepted, loose ones refused', async () => {
  const s = await preview(zip('modsfolder', { 'mods/update/update.rpf': 'x', 'mods/update/x64/dlcpacks/car/dlc.rpf': 'x' }));
  assert.deepEqual(planned(s), ['mods/update/update.rpf', 'mods/update/x64/dlcpacks/car/dlc.rpf']);
  assert.ok(s.missing.includes('OpenIV.asi'));
  assert.equal(s.warning, null);

  await assert.rejects(stage(zip('loose', { 'update/update.rpf': 'x' })), /replace the game's own \(update\.rpf\)/);
  await assert.rejects(stage(zip('loose2', { 'x64e.rpf': 'x' })), /replace the game's own/);
});

test("RDR2 doesn't take GTA add-on packs", async () => {
  await assert.rejects(stage(zip('supra', { 'supra/dlc.rpf': 'x' }), 'rdr2'), /replace the game's own/);
});

test('loose scripts keep their data files and never overwrite each other', async () => {
  const s = await preview(zip('script', { 'My Mod/main.cs': 'x', 'My Mod/data/cars.xml': 'x', 'My Mod/readme.txt': 'x' }));
  assert.deepEqual(planned(s), ['scripts/data/cars.xml', 'scripts/main.cs']);
  await assert.rejects(stage(zip('twice', { 'A/main.cs': 'a', 'B/main.cs': 'b' })), /more than one file/);
});

test("Lenny's Mod Loader mods go to lml", async () => {
  const s = await preview(zip('horse', { 'Horse/install.xml': 'x', 'Horse/stream/horse.ytd': 'x' }), 'rdr2');
  assert.deepEqual(planned(s), ['lml/Horse/install.xml', 'lml/Horse/stream/horse.ytd']);
});

test('a modded session puts the pack in and takes it out again', async () => {
  const s = await stage(zip('skyline', { 'skyline/dlc.rpf': 'x' }));
  const mod = await modInstaller.commitStaged(s.stageId);
  assert.ok(mod.warning, 'the warning is kept on the installed mod');
  const file = path.join(PACKS, 'skyline', 'dlc.rpf');
  assert.ok(!fs.existsSync(file), 'clean mode leaves the game folder alone');

  assert.equal(modeSwitch.launch('gta-v-enhanced', 'modded').launched, true);
  assert.ok(fs.existsSync(file));
  assert.equal(modeSwitch.checkFolder(gta()).clean, false);

  assert.equal(modeSwitch.launch('gta-v-enhanced', 'online').launched, true);
  assert.ok(!fs.existsSync(path.dirname(file)));
  await modInstaller.removeMod({ modId: mod.id });
});

test('Play modded without Steam fails before any mod goes in', async () => {
  const mod = await modInstaller.installMod({ gameId: 'gta-v-enhanced', zipPath: zip('nosteam', { 'NoSteam.asi': 'x' }) });
  const { findSteamRoot } = steam;
  steam.findSteamRoot = () => null;
  delete process.env.MOD_MANAGER_NO_LAUNCH;
  try {
    assert.throws(() => modeSwitch.launch('gta-v-enhanced', 'modded'), /Couldn't find Steam/);
  } finally {
    steam.findSteamRoot = findSteamRoot;
    process.env.MOD_MANAGER_NO_LAUNCH = '1';
  }
  assert.ok(!fs.existsSync(path.join(GTA, 'NoSteam.asi')));
  assert.equal(gta().mode, 'clean');
  await modInstaller.removeMod({ modId: mod.id });
});

test('Play online is refused over a hand-added pack or ASI loader', () => {
  write(path.join(PACKS, 'handmade', 'dlc.rpf'));
  const refused = modeSwitch.launch('gta-v-enhanced', 'online');
  assert.equal(refused.launched, false);
  assert.deepEqual(refused.unexpected, [{ name: path.join('update', 'x64', 'dlcpacks', 'handmade'), isMod: false }]);
  fs.rmSync(path.join(PACKS, 'handmade'), { recursive: true });

  const loader = write(path.join(GTA, 'xinput1_4.dll'));
  assert.deepEqual(modeSwitch.checkFolder(gta()).unexpected, [{ name: 'xinput1_4.dll', isMod: true }]);
  assert.deepEqual(modeSwitch.trustFiles('gta-v-enhanced', ['xinput1_4.dll']), [], "a mod file can't be marked as a game file");
  fs.rmSync(loader);
  assert.equal(modeSwitch.checkFolder(gta()).clean, true);
});

test('packs from a game update are accepted, other new files can be trusted', () => {
  write(path.join(PACKS, 'mp2027_01_G9EC', 'dlc.rpf'));
  assert.equal(modeSwitch.checkFolder(gta()).clean, true);
  write(path.join(GTA, 'update', 'update3.rpf'));
  const name = path.join('update', 'update3.rpf');
  assert.deepEqual(modeSwitch.checkFolder(gta()).unexpected, [{ name, isMod: false }]);
  modeSwitch.trustFiles('gta-v-enhanced', [name]);
  assert.equal(modeSwitch.checkFolder(gta()).clean, true);
});

test('a snapshot from before update\\ was checked is completed, without trusting added packs', () => {
  write(path.join(PACKS, 'supra_addon', 'dlc.rpf'));
  gameStore.updateGame('gta-v-enhanced', { cleanSnapshot: gta().cleanSnapshot.filter((n) => !n.includes(path.sep)) });
  assert.deepEqual(modeSwitch.checkFolder(gta()).unexpected.map((u) => path.basename(u.name)), ['supra_addon']);
  fs.rmSync(path.join(PACKS, 'supra_addon'), { recursive: true });
  assert.equal(modeSwitch.checkFolder(gta()).clean, true);
});

test('dlclist.xml entries are added and removed cleanly, and a failed removal is reported', () => {
  const list = write(at('dlc', 'dlclist.xml'), '<Paths>\r\n\t<Item>dlcpacks:/mpheist/</Item>\r\n</Paths>');
  const before = fs.readFileSync(list, 'utf8');
  rockstar.injectDlcList(at('dlc'), 'supra');
  assert.match(fs.readFileSync(list, 'utf8'), /dlcpacks:\/supra\//);
  fs.chmodSync(list, 0o444);
  assert.throws(() => rockstar.removeDlcList(at('dlc'), 'supra'));
  fs.chmodSync(list, 0o666);
  rockstar.removeDlcList(at('dlc'), 'supra');
  assert.equal(fs.readFileSync(list, 'utf8'), before);
});
