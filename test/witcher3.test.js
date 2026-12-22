const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { at, write, zip, saveGames } = require('./helpers');

const modInstaller = require('../lib/modInstaller');
const modStore = require('../lib/modStore');
const gameStore = require('../lib/gameStore');
const { conflictsByMod } = require('../lib/scriptConflicts');
const { status } = require('../lib/strategies/chromepaks');

const W3 = at('w3');
fs.mkdirSync(W3, { recursive: true });
saveGames([{ id: 'witcher-3', name: 'W3', strategy: 'witcher3', modsPath: W3, catalogId: 'witcher-3' }]);

const script = (mod, name) => ({ [`${mod}/content/scripts/game/${name}`]: 'x' });
const stage = (zipPath) => modInstaller.stageMod({ gameId: 'witcher-3', zipPath });
const listed = (id) => conflictsByMod(gameStore.getGame('witcher-3'), modStore.loadMods()).get(id);

test('Witcher 3: mods changing the same script are flagged until merged', async () => {
  const a = await modInstaller.commitStaged((await stage(zip('A', script('modA', 'player.ws')))).stageId);
  assert.deepEqual(listed(a.id), []);

  const other = await stage(zip('Other', script('modOther', 'horse.ws')));
  assert.deepEqual(other.scriptConflicts, []);
  modInstaller.discardStaged(other.stageId);

  const s = await stage(zip('B', script('modB', 'Player.ws')));
  assert.deepEqual(s.scriptConflicts, [{ mod: 'A', scripts: ['player.ws'] }]);
  // Two in the same preview see each other too.
  const c = await stage(zip('C', script('modC', 'player.ws')));
  assert.deepEqual(c.scriptConflicts.map((x) => x.mod), ['A', 'B']);
  modInstaller.discardStaged(c.stageId);

  const b = await modInstaller.commitStaged(s.stageId);
  assert.equal(listed(a.id)[0].mod, 'B');
  assert.equal(listed(b.id)[0].mod, 'A');

  // A merge from before the mods were added doesn't cover them; a later one does.
  const merged = write(path.join(W3, 'mods', 'mod0000_MergedFiles', 'content', 'scripts', 'game', 'player.ws'));
  fs.utimesSync(merged, new Date(2020, 1, 1), new Date(2020, 1, 1));
  assert.equal(listed(a.id).length, 1);
  const later = new Date(Date.now() + 60000);
  fs.utimesSync(merged, later, later);
  assert.deepEqual(listed(a.id), []);
  fs.rmSync(path.join(W3, 'mods', 'mod0000_MergedFiles'), { recursive: true });

  modInstaller.setModWanted(b.id, false);
  assert.deepEqual(listed(a.id), []);
});

test('Witcher 3: a mod copied in by hand counts too', async () => {
  write(path.join(W3, 'mods', 'modHand', 'content', 'scripts', 'game', 'signs.ws'));
  const s = await stage(zip('Signs', script('modSigns', 'signs.ws')));
  assert.deepEqual(s.scriptConflicts, [{ mod: 'modHand', scripts: ['signs.ws'] }]);
  modInstaller.discardStaged(s.stageId);
});

test('Dying Light: used slots are counted, the game\'s own paks aren\'t', () => {
  const dir = at('dl');
  for (const n of ['data0.pak', 'data1.pak', 'data2.pak', 'data5.pak', 'data8.pak']) write(path.join(dir, n));
  assert.match(status(dir).text, /^2 of 6/);
  for (const n of [3, 4, 6, 7]) write(path.join(dir, `data${n}.pak`));
  assert.equal(status(dir).warn, true);
});
