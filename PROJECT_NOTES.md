# Mod Manager — Project Notes & Handoff Guide

> **Current Version:** `v1.12.0` on GitHub `main` and GitHub Releases. The installed app was on `v1.9.1` when this was written and updates itself from the release.
> **Last Updated:** 2026-12-22

This document summarizes the local setup, architecture, recent changes (`v1.7.0`–`v1.12.0`), known limitations, and maintenance workflows so any future chat or developer can pick up immediately.

---

## 1. Local Folders & Repos

| Purpose | Path / URL |
|---|---|
| **Source code (Git repo)** | `C:\Software\Apps Built\mod-manager` → `https://github.com/alext0525/mod-manager` (private) |
| **Installed Electron app** | `C:\Software\Apps Built\mod-manager\dist\app` (gitignored; runs from `resources\app.asar`, **not** from source files) |
| **User data & mod library** | `C:\Users\alext\Documents\Mod Manager\` (`data\games.json`, `data\installed-mods.json`, `data\log.txt`, plus per-game `zips\` & `unzipped\`) |
| **Public Releases repo (auto-updater)** | `https://github.com/alext0525/mod-manager-releases` (public; CI publishes `.exe` + `latest.yml` here) |

> **Folder layout:**
> - Everything lives inside one folder: `C:\Software\Apps Built\mod-manager`.
> - The installed Windows Electron app lives inside the gitignored `dist\app\` subfolder (`C:\Software\Apps Built\mod-manager\dist\app`), with the Start Menu shortcut and NSIS `InstallLocation` registry key pointing there so auto-updates stay inside it. Updating source files does **not** affect the installed app until either a new GitHub Release is auto-downloaded or `dist\app\resources\app.asar` is repacked from source.

---

## 2. Recent Changes (`v1.7.0` → `v1.12.0`)

### `v1.12.0` — Knows which game a mod is for, picks up downloads, Play for every game
- **Game detection** (`lib/gameGuess.js`): a dropped file goes to the game it fits, judged from the file names inside (nothing is unpacked). Rules run in order, surest first. One match switches game and says so in the preview, with a button to use the selected game instead. Several matches (an `.asi` fits GTA and RDR2, a plain `.pak` fits Ready or Not and Dying Light) **ask the user; never guess for them**. No question when the selected game is one of the matches. `loose` (hand-made) games are never switched away from. **Adding a game to the catalog? Add its rule here too.**
- **Downloads** (`lib/downloads.js`): finished files that are clearly mods for one of the user's games are offered in a banner. It only reads the folder, never installs by itself, and ignores anything unrecognised. `downloadsSeenUntil` in `data\settings.json` (`lib/settings.js`) makes files that arrived while the app was closed show up once. The checkbox under the drop zone turns it off.
- **Play** (`lib/play.js`): through Steam, or the catalog's `launcher` for games outside Steam (War Thunder). **GTA V and RDR2 have no plain Play on purpose**: they must go through `modeSwitch.launch`, which checks the folder.
- `listArchive` reads `.rar` too. For testing, `MOD_MANAGER_DOWNLOADS` points the watcher at another folder.

### `v1.11.0` — War Thunder, Witcher 3 script clashes, and small extras
- **War Thunder** (`lib/strategies/warthunder.js`): sound mods (`.bank`) → `sound\mod`; skins (a folder with a `.blk` and textures) → `UserSkins\<skin>`. **Everything else is refused on purpose**: the game has anti-cheat, and these are the two officially supported kinds.
  - Sound mods need `enable_mod:b=yes` in the `sound` block of `config.blk`. The app changes only that line: on while `sound\mod` holds any bank (including hand-added ones), off after the last. It's checked again at startup (`restoreGameConfigs`), because the launcher can write its settings back.
  - Strategies can now export `syncConfig(gameDir, files)` (runs after files go in or out; a failure takes the files back out) and `status(modsPath)` (one line above the mod list).
- **Games installed outside Steam**: a catalog entry with `installedAs` is looked up in Windows' installed apps (`lib/installedPrograms.js`) when Steam doesn't have it.
- **Witcher 3 script clashes** (`lib/scriptConflicts.js`): two mods changing the same `.ws` file are flagged in the preview and the mod list, including mods copied in by hand. The flag clears when Script Merger's `mod0000_MergedFiles` has a copy of that script newer than both mods. Only scripts are compared, not `.bundle` contents.
- **Dying Light: The Beast** shows how many of its six slots are used. **Assetto Corsa** has an "Open Content Manager" button when it's installed (found through its `acmanager://` link). **Profiles → Copy mod list** copies the names of the mods in use, to share for co-op.
- `mod.warningLabel` sets the badge text for `mod.warning`; without one it's the `dlclist.xml` text.

### `v1.10.1` — GTA fixes after a review of 1.7.0–1.9.1, and automated tests
Problems found in the earlier versions, and what changed. **Please keep these behaviours**; each has a test. (The `v1.10.0` tag exists but was never published: its tests needed Steam, which CI doesn't have.)
- **Add-on cars looked installed but never appeared in the game.** `dlclist.xml` isn't a loose file on this PC (it's inside `update.rpf`), so the automatic entry never happens. The preview and the mod list now say so and give the exact `<Item>` line (`prepared.warning` → `mod.warning`).
- **"Play online" only checked the root of the game folder.** A pack added by hand under `update\x64\dlcpacks` passed as clean. The clean snapshot now also covers `update\`, `update\x64\` and `update\x64\dlcpacks\` (`DEEP_DIRS` in `rockstar.js`). Older snapshots are completed once. Rockstar's dated packs (`mp2026_01`, `patch2026_01_g9ec`, `patchday28ng`) are accepted when an update adds them; other new names are shown and can be trusted.
- **`mods\` folder replacements were refused** by the blanket `.rpf` check. Only `.rpf` files outside `mods\`, `lml\` and Lenny's Mod Loader mods are refused now.
- **Scripts packed with an add-on car were left out.** Packs are taken out first, then the rest of the archive is sorted as usual.
- **Loose scripts with the same name overwrote each other**, and their data folders were flattened. Same-name files are refused as alternative versions; data files keep their place relative to the script.
- **`xinput1_4.dll`** (shipped with current Script Hook V) and `winmm.dll` count as ASI loaders: recognised as mod files, can't be trusted as game files.
- **RDR2 no longer takes `dlc.rpf` packs**; only games with `dlcPacks: true` in the catalog do.
- **A failed `dlclist.xml` clean-up is reported** instead of swallowed, so the game isn't called clean with the entry still there.
- **Play modded looks for Steam first**, so a missing Steam can't leave mods in the game folder.
- **Tests:** `npm test` (Node's own runner, `test/`), also run by CI before every release build.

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
- **`lib/gameCatalog.js`**: Built-in definitions for Ready or Not (`paks`), BeamNG.drive (`beamng`), GTA V Enhanced/Legacy (`rockstar`), RDR2 (`rockstar`), Assetto Corsa (`assettocorsa`), Assetto Corsa EVO (`kspkg`), Dying Light: The Beast (`chromepaks`), The Witcher 3 (`witcher3`), and War Thunder (`warthunder`).
- **`lib/strategies/`**: One file per install strategy, registered in `lib/strategies/index.js`.

---

## 4. Known Limitations & Gotchas

1. **GTA V Enhanced `dlclist.xml`** (confirmed on this PC): By default, GTA V's `dlclist.xml` lives inside encrypted `.rpf` archives (not as a loose file on disk). `findDlcListPath()` checks common loose paths (`dlclist.xml`, `update\dlclist.xml`, `update\x64\data\dlclist.xml`, `update\update.rpf\common\data\dlclist.xml`, `mods\update\update.rpf\common\data\dlclist.xml`) and does nothing if none exist on disk; the mod then carries a warning. Making add-on cars load by themselves would mean editing a copy of `update.rpf`, which the app doesn't do.
2. **OpenIV (`.oiv`) packages**: OpenIV is a closed-source GUI tool for proprietary encrypted `.rpf` files and cannot be silently automated. `.oiv` archives are intentionally refused with guidance.
3. **User's GTA V Enhanced setup**: **Script Hook V**, **PackfileLimitAdjuster** and **HeapAdjuster** are added in Mod Manager (in the modded set, not in the game folder). As of 2026-12-22 "Play modded" has never been used, so none of this is tested in the real game.
4. **Hotpatching `app.asar`**: If repacking `C:\Software\Apps Built\mod-manager\dist\app\resources\app.asar` with `@electron/asar`, verify the result in a **separate** Node process — `@electron/asar` caches header offsets in memory per path, so reading back the overwritten `.asar` in the same process returns stale offsets.
5. **What the clean check can't see**: changes inside `.rpf` files. Never edit the original `update.rpf`; work on a copy under `mods\`, which the check does catch.
6. **Hardlinks only work within one drive**: the library is on `C:`, most games are on `D:`, so only BeamNG and AC EVO benefit here. A hardlinked file is the same file as the library copy, so a game editing it in place changes both.
7. **AC EVO tracks**: refused on purpose. They need registration steps no one documents; copying the folder doesn't make them appear.
8. **Ready or Not load order isn't managed**: deciding which `.pak` wins needs reading pak contents, which the app doesn't do.
9. **War Thunder, Witcher 3 clash flags and the Dying Light slot line** are tested with stand-in folders and a copy of the real `config.blk`, not in the real games.
10. **CI Releases**: Pushing a tag `vX.Y.Z` triggers `.github/workflows/` to build Windows portable + NSIS setup `.exe` files and publish them to `alext0525/mod-manager-releases` using the `RELEASES_TOKEN` secret.

---

## 5. Development & Release Workflow

1. Edit files in `C:\Software\Apps Built\mod-manager`.
2. Bump `"version"` in `package.json` (and `package-lock.json`).
3. Run `npm test`, and add a test for what you changed. `test/helpers.js` sets up temp folders, so the user's real `Documents\Mod Manager` data and games are never touched. Outside the tests, set `MOD_MANAGER_HOME` to a temp folder and `MOD_MANAGER_NO_LAUNCH=1`.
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
