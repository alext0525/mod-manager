const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./paths');
const { readJson, writeJson } = require('./jsonFile');

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

function load() {
  return { watchDownloads: true, ...readJson(SETTINGS_FILE, {}) };
}

function update(changes) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  writeJson(SETTINGS_FILE, { ...load(), ...changes });
}

module.exports = { load, update };
