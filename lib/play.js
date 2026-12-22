const fs = require('fs');
const path = require('path');

const steam = require('./steam');
const gameStore = require('./gameStore');
const gameDetect = require('./gameDetect');
const modeSwitch = require('./modeSwitch');
const { isAnyRunning } = require('./gameRunning');

// Starting a game as it is, for games without modded/clean modes (those start
// through modeSwitch.launch, which checks the folder first).

// { steamAppId } or { file }, or null when the app can't start this game.
function howToPlay(game) {
  if (modeSwitch.isSwitchable(game)) return null;
  const known = gameDetect.knownGameFor(game);
  const appId = game.steamAppId || (known && known.steamAppId);
  if (appId && steam.findApp(appId)) return { steamAppId: appId };
  if (known && known.launcher) {
    const file = path.join(game.modsPath, known.launcher);
    if (fs.existsSync(file)) return { file };
  }
  return null;
}

// `openFile` opens a program the way Explorer does, so one that asks for
// administrator rights still can.
async function play(gameId, openFile) {
  const game = gameStore.getGame(gameId);
  const how = howToPlay(game);
  if (!how) throw new Error(`${game.name} can't be started from here.`);
  const known = gameDetect.knownGameFor(game);
  if (isAnyRunning((known && known.processes) || [])) throw new Error(`${game.name} is already running.`);
  if (how.steamAppId) {
    modeSwitch.startThroughSteam(modeSwitch.steamExe(), how.steamAppId, []);
    return { name: game.name, through: 'Steam' };
  }
  if (!process.env.MOD_MANAGER_NO_LAUNCH) {
    const problem = await openFile(how.file);
    if (problem) throw new Error(problem);
  }
  return { name: game.name, through: 'its launcher' };
}

module.exports = { howToPlay, play };
