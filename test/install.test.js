const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { at, write, zip, saveGames, planned } = require('./helpers');

const modInstaller = require('../lib/modInstaller');
const modStore = require('../lib/modStore');

const PAKS = at('ron', 'ReadyOrNot', 'Content', 'Paks');
const DL = at('dl', 'ph_ft', 'source');
const BEAMNG = at('beamng', 'mods');
const AC = at('ac');
const W3 = at('w3');
for (const dir of [PAKS, DL, BEAMNG, AC, W3]) fs.mkdirSync(dir, { recursive: true });
write(path.join(DL, 'data0.pak'));
write(path.join(DL, 'data1.pak'));

saveGames([
  { id: 'ready-or-not', name: 'Ready or Not', strategy: 'paks', modsPath: PAKS, catalogId: 'ready-or-not' },
  { id: 'dying-light-the-beast', name: 'DL', strategy: 'chromepaks', modsPath: DL, catalogId: 'dying-light-the-beast' },
  { id: 'beamng-drive', name: 'BeamNG', strategy: 'beamng', modsPath: BEAMNG, catalogId: 'beamng-drive' },
  { id: 'assetto-corsa', name: 'AC', strategy: 'assettocorsa', modsPath: AC, catalogId: 'assetto-corsa' },
  { id: 'witcher-3', name: 'W3', strategy: 'witcher3', modsPath: W3, catalogId: 'witcher-3' },
]);

const stage = (gameId, zipPath, extra) => modInstaller.stageMod({ gameId, zipPath, ...extra });
async function preview(...args) {
  const summary = await stage(...args);
  modInstaller.discardStaged(summary.stageId);
  return summary;
}

test('Ready or Not: a map goes to Paks and SaveGames, the readme is left out', async () => {
  const s = await preview('ready-or-not', zip('map', { 'Map/pakchunk99-Map.pak': 'x', 'Map/Map_WorldGen_1.sav': 'x', 'Map/README.txt': 'x' }));
  assert.equal(s.kind, 'Map');
  assert.deepEqual(planned(s), ['Map_WorldGen_1.sav', 'pakchunk99-Map.pak']);
  assert.equal(s.skipped.length, 1);
});

test('Ready or Not: versions in one archive must be picked', async () => {
  const archive = zip('versions', { 'Normal/a.pak': '1', 'No CCTV/a.pak': '2' });
  const s = await stage('ready-or-not', archive);
  assert.equal(s.needsChoice, true);
  await assert.rejects(modInstaller.commitStaged(s.stageId), /Pick which version/);
  const picked = await stage('ready-or-not', archive, { variants: ['No CCTV'], replacingStageId: s.stageId });
  modInstaller.discardStaged(s.stageId);
  const mod = await modInstaller.commitStaged(picked.stageId);
  assert.equal(fs.readFileSync(path.join(PAKS, 'a.pak'), 'utf8'), '2');
  await modInstaller.removeMod({ modId: mod.id });
  assert.deepEqual(fs.readdirSync(PAKS), []);
});

test("mods can't overwrite each other or hand-installed files", async () => {
  const first = await modInstaller.installMod({ gameId: 'ready-or-not', zipPath: zip('one', { 'gun.pak': '1' }) });
  await assert.rejects(stage('ready-or-not', zip('two', { 'gun.pak': '2' })), /both contain gun\.pak/);
  await modInstaller.removeMod({ modId: first.id });
  write(path.join(PAKS, 'hand.pak'));
  await assert.rejects(stage('ready-or-not', zip('three', { 'hand.pak': '3' })), /didn't put it there/);
  fs.rmSync(path.join(PAKS, 'hand.pak'));
});

test('Dying Light: mods dropped together get different slots', async () => {
  const a = await stage('dying-light-the-beast', zip('a', { 'a.pak': 'x' }));
  const b = await stage('dying-light-the-beast', zip('b', { 'b.pak': 'x' }));
  assert.deepEqual([planned(a), planned(b)], [['data2.pak'], ['data3.pak']]);
  modInstaller.discardStaged(a.stageId);
  modInstaller.discardStaged(b.stageId);
});

test('a copy that fails part-way leaves nothing behind', async () => {
  const s = await stage('dying-light-the-beast', zip('broken', { 'broken.pak': 'x' }));
  const { linkSync, copyFileSync } = fs;
  const fail = (from, to) => {
    copyFileSync(from, to);
    throw new Error('disk full');
  };
  fs.linkSync = () => {
    throw new Error('no links');
  };
  fs.copyFileSync = fail;
  try {
    await assert.rejects(modInstaller.commitStaged(s.stageId), /disk full/);
  } finally {
    Object.assign(fs, { linkSync, copyFileSync });
  }
  assert.deepEqual(fs.readdirSync(DL).sort(), ['data0.pak', 'data1.pak']);
  assert.equal(modStore.loadMods().length, 0);
});

test("BeamNG: a map's own inner zip stays in the map, a pack is split", async () => {
  const inner = fs.readFileSync(zip('main', { 'main/items.level.json': '{}' }));
  const map = await preview('beamng-drive', zip('map', { 'levels/town/info.json': '{}', 'levels/town/main.zip': inner }));
  assert.deepEqual(planned(map), ['map.zip']);
  const car = (n) => fs.readFileSync(zip(n, { [`vehicles/${n}/${n}.jbeam`]: 'x' }));
  const pack = await preview('beamng-drive', zip('pack', { 'carA.zip': car('carA'), 'carB.zip': car('carB') }));
  assert.deepEqual(planned(pack), ['carA.zip', 'carB.zip']);
});

test('Assetto Corsa and The Witcher 3 mods are sorted into their folders', async () => {
  const ac = await preview('assetto-corsa', zip('ac', { 'gt3/data.acd': 'x', 'gt3/ui/ui_car.json': '{}', 'Spa/ui/ui_track.json': '{}', 'Spa/spa.kn5': 'x' }));
  assert.deepEqual(planned(ac), ['content/cars/gt3/data.acd', 'content/cars/gt3/ui/ui_car.json', 'content/tracks/Spa/spa.kn5', 'content/tracks/Spa/ui/ui_track.json']);
  const w3 = await preview('witcher-3', zip('w3', { 'modLoot/content/blob0.bundle': 'x', 'Readme.txt': 'x' }));
  assert.deepEqual(planned(w3), ['mods/modLoot/content/blob0.bundle']);
});

test('a damaged mod list falls back to its backup', async () => {
  const mod = await modInstaller.installMod({ gameId: 'ready-or-not', zipPath: zip('keep', { 'keep.pak': 'x' }) });
  modStore.updateMod(mod.id, { note: 'x' });
  fs.writeFileSync(at('home', 'data', 'installed-mods.json'), '[{"id": "half-writ');
  assert.equal(modStore.loadMods()[0].name, 'keep');
});
