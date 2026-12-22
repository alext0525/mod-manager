# Mod Manager — Project Notes & Handoff Guide

> **Current Version:** `v1.9.1` (synced across source repo, GitHub `main`, GitHub Releases, and the locally installed `app.asar`).
> **Last Updated:** 2026-12-22

This document summarizes the local setup, architecture, recent changes (`v1.7.0`–`v1.9.1`), known limitations, and maintenance workflows so any future chat or developer can pick up immediately.

---

## 1. Local Folders & Repos

| Purpose | Path / URL |
|---|---|
| **Source code (Git repo)** | `C:\Software\Apps Built\mod-manager` → `https://github.com/alext0525/mod-manager` (private) |
| **Installed Electron app** | `C:\Software\Apps Built\Mod Manager` (runs from `resources\app.asar`, **not** from source files) |
| **User data & mod library** | `C:\Users\alext\Documents\Mod Manager\` (`data\games.json`, `data\installed-mods.json`, `data\log.txt`, plus per-game `zips\` & `unzipped\`) |
| **Public Releases repo (auto-updater)** | `https://github.com/alext0525/mod-manager-releases` (public; CI publishes `.exe` + `latest.yml` here) |

> **Why are there two Mod Manager folders in `C:\Software\Apps Built\`?**
> - `mod-manager` (lowercase) is the Git source repository where code changes are made.
> - `Mod Manager` (capitalized) is the installed Windows Electron app built from the source. Updating code in `mod-manager` does **not** affect the installed app until either a new GitHub Release is auto-downloaded or `resources\app.asar` is repacked from source.

---

## 2. Recent Changes (`v1.7.0` → `v1.9.1`)

### `v1.9.1` (`a86bc5b`) — Polish & Bug Fixes
- **Non-blocking archive copy (`lib/modInstaller.js`)**: Replaced `fs.copyFileSync()` with `await fs.promises.copyFile()` in `stageMod()`, and added `setImmediate` yields before synchronous deploy steps in `commitStaged()` so the Electron UI stays responsive on multi-GB archives and progress bar phases paint in real time.
- **`dlclist.xml` indentation preservation (`lib/strategies/rockstar.js`)**: Updated `injectDlcList()` regex to match leading whitespace before `</Paths>` so repeated add/remove cycles keep clean indentation.
- **Assetto Corsa EVO browse filter (`main.js`)**: Added `'kspkg'` to the `choose-zip` file dialog extensions (`['zip', 'rar', '7z', 'kspkg']`) so `.kspkg` files can be selected via the Browse button, not just drag-and-drop.

### `v1.9.0` (`d081501`) — Core UX & Performance Improvements
- **NTFS hardlinks with copy fallback (`lib/modInstaller.js`)**: Added `deployFile(src, dest)` used by `copyPlan()`. Attempts `fs.linkSync()` first (instant, zero extra disk space on same NTFS drive) and falls back to `fs.copyFileSync()` across drives or when permissions disallow hardlinks.
- **Search / filter bar (`index.html`, `style.css`, `renderer.js`)**: Added `#searchWrap` / `#modSearchInput` above the installed mod list. Automatically appears when a game has 5+ installed mods, filters by mod name and detected kind in real time, preserves filter state on toggle/remove, and resets when switching games.
- **Automatic `dlclist.xml` injection & cleanup (`lib/strategies/rockstar.js`, `lib/modInstaller.js`)**: Added `findDlcListPath()`, `injectDlcList()`, and `removeDlcList()`. Wired into `commitStaged()`, `activateMod()`, and `removeFilesFromGame()` (covering deactivate, leave-out, clean-mode switch, and full removal) for Rockstar add-on DLC packs (`update\x64\dlcpacks\<car>\dlc.rpf`).
- **Visual install progress bar (`index.html`, `style.css`, `main.js`, `preload.js`, `renderer.js`, `lib/modInstaller.js`)**: Added `#installProgressBar` with real-time IPC `install-progress` events reporting phase (`Copying archive`, `Unpacking mod files`, `Checking conflicts`, `Saving to library`, `Deploying files`) and overall percentage across single or multi-archive drops.
- **Assetto Corsa null guard (`lib/strategies/assettocorsa.js`)**: Guarded `targetDir` before `path.join(targetDir, 'extension')` so standalone `prepare()` calls without `targetDir` don't throw.

### `v1.8.0` (`14202ee`) — Rockstar Add-on DLC Car Packs
- Added `findDlcPacks()` in `lib/strategies/rockstar.js` to detect archives containing `dlc.rpf` and automatically stage them to `update\x64\dlcpacks\<car_name>\`.

### `v1.7.0` (`ff5c1da`) — Rockstar Modding Improvements & CI Fix
- Added `plugins\` root folder support and loose `.cs`/`.vb`/`.lua` script routing to `scripts\` in `lib/strategies/rockstar.js`.
- Enabled Lenny's Mod Loader (`lml: true`) for GTA V Enhanced & Legacy (in addition to RDR2).
- Added clear error message when dropping core `.rpf` replacements (`update.rpf`, `x64a-w.rpf`) explaining why they can't be overwritten directly.
- Fixed GitHub Actions release pipeline by setting the `RELEASES_TOKEN` repository secret on `alext0525/mod-manager`.

---

## 3. Architecture Quick Reference

- **`main.js`**: Electron main process, IPC handlers (`stage-mod`, `commit-staged`, `discard-staged`, `remove-mod`, `set-mod-active`, `launch-game`, etc.), auto-updater (`electron-updater` reading from `mod-manager-releases`).
- **`preload.js`**: Exposes `window.modManager` bridge via `contextBridge`.
- **`renderer.js` / `index.html` / `style.css`**: Vanilla HTML/CSS/JS UI (no bundler/framework).
- **`lib/modInstaller.js`**: Two-step install pipeline (`stageMod` → preview modal → `commitStaged`), conflict detection, hardlink deployment, activation/deactivation, profile application, and `dlclist.xml` sync.
- **`lib/modeSwitch.js`**: Modded/clean folder switching for Rockstar games (`switchable: true`), Steam launch with `-nobattleye -scOfflineOnly`, and background process watcher that automatically cleans the game folder when the game closes.
- **`lib/gameCatalog.js`**: Built-in definitions for Ready or Not (`paks`), BeamNG.drive (`beamng`), GTA V Enhanced/Legacy (`rockstar`), RDR2 (`rockstar`), Assetto Corsa (`assettocorsa`), Assetto Corsa EVO (`kspkg`), Dying Light: The Beast (`chromepaks`), and The Witcher 3 (`witcher3`).
- **`lib/strategies/`**: One file per install strategy, registered in `lib/strategies/index.js`.

---

## 4. Known Limitations & Gotchas

1. **GTA V Enhanced `dlclist.xml`**: By default, GTA V's `dlclist.xml` lives inside encrypted `.rpf` archives (not as a loose file on disk). `findDlcListPath()` checks common loose paths (`dlclist.xml`, `update\dlclist.xml`, `update\x64\data\dlclist.xml`, `update\update.rpf\common\data\dlclist.xml`, `mods\update\update.rpf\common\data\dlclist.xml`) and gracefully no-ops if none exist on disk.
2. **OpenIV (`.oiv`) packages**: OpenIV is a closed-source GUI tool for proprietary encrypted `.rpf` files and cannot be silently automated. `.oiv` archives are intentionally refused with guidance.
3. **User's GTA V Enhanced setup**: User has already installed **Script Hook V**, **PackfileLimitAdjuster**, and **HeapAdjuster** via Mod Manager.
4. **Hotpatching `app.asar`**: If repacking `C:\Software\Apps Built\Mod Manager\resources\app.asar` with `@electron/asar`, verify the result in a **separate** Node process — `@electron/asar` caches header offsets in memory per path, so reading back the overwritten `.asar` in the same process returns stale offsets.
5. **CI Releases**: Pushing a tag `vX.Y.Z` triggers `.github/workflows/` to build Windows portable + NSIS setup `.exe` files and publish them to `alext0525/mod-manager-releases` using the `RELEASES_TOKEN` secret.

---

## 5. Development & Release Workflow

1. Edit files in `C:\Software\Apps Built\mod-manager`.
2. Bump `"version"` in `package.json` (and `package-lock.json`).
3. Test all strategies in an isolated temp directory using `process.env.MOD_MANAGER_HOME = <tmpDir>` so the user's real `Documents\Mod Manager` data is never touched.
4. Commit, tag `vX.Y.Z`, and push both `main` and the tag:
   ```bash
   git add -A
   git commit -m "feat: description (vX.Y.Z)"
   git tag vX.Y.Z
   git push origin main
   git push origin vX.Y.Z
   ```
5. Check CI build: `gh run list --repo alext0525/mod-manager --limit 3`.
6. Optionally hotpatch `C:\Software\Apps Built\Mod Manager\resources\app.asar` if the user wants the update immediately without waiting for the auto-updater.
