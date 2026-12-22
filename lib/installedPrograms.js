const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Programs installed outside Steam, read from the registry (read only).

const UNINSTALL_KEYS = [
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
];

function reg(args) {
  if (process.platform !== 'win32') return '';
  try {
    return execFileSync('reg', ['query', ...args], {
      encoding: 'utf-8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return ''; // key not there, or nothing matched
  }
}

const cache = new Map();

// The folder of a program from Windows' list of installed apps, or null.
function findInstallDir(displayName) {
  if (cache.has(displayName) && fs.existsSync(cache.get(displayName))) return cache.get(displayName);
  for (const root of UNINSTALL_KEYS) {
    let key = null;
    for (const line of reg([root, '/s', '/f', displayName, '/d']).split(/\r?\n/)) {
      if (/^HKEY_/.test(line)) key = line.trim();
      const name = line.match(/^\s+DisplayName\s+REG_SZ\s+(.+?)\s*$/);
      if (!key || !name || !name[1].toLowerCase().startsWith(displayName.toLowerCase())) continue;
      const location = reg([key, '/v', 'InstallLocation']).match(/REG_SZ\s+(.+?)\s*$/m);
      const dir = location && path.resolve(location[1].replace(/"/g, ''));
      if (dir && fs.existsSync(dir)) {
        cache.set(displayName, dir);
        return dir;
      }
    }
  }
  return null;
}

// The program that opens a link type such as acmanager://, or null.
function findProtocolExe(protocol) {
  const out = reg([`HKCU\\Software\\Classes\\${protocol}\\shell\\open\\command`, '/ve']);
  const exe = out.match(/REG_SZ\s+"([^"]+\.exe)"/i);
  return exe && fs.existsSync(exe[1]) ? exe[1] : null;
}

module.exports = { findInstallDir, findProtocolExe };
