/**
 * Duplicate-chest cleanup
 *
 * Some treasure chest spawners (seen on Oil Rigs) spawn a new chest on top of
 * the old one at every reset and never remove the old one, so a single spot
 * piles up hundreds of chests within days: the save bloats and the server
 * hitches. With DEDUPE_CHESTS_ON_START on, the bot runs palbot-save-cleanup.exe
 * (built from tools/save-cleanup and shipped beside the bot's exe) on the world
 * save right before every start, while the server is confirmed stopped. That
 * program swaps in a cleaned save only after verifying it and taking a backup,
 * so any failure leaves the save as it was. Best-effort like the update: this
 * NEVER throws, and the caller starts the server whatever the result.
 */
import fs from 'node:fs';
import path from 'node:path';
import { runLogged } from './utils/runlogged.js';
import { reportProgress } from './utils/async.js';
import { getBaseDir } from './utils/paths.js';
import config from './config/index.js';

const CLEANUP_EXE = 'palbot-save-cleanup.exe';

// A 155 MB save with 19,000 duplicates took ~90 s; a clean save takes ~15 s.
// Kept short because every start waits on it. A kill is safe for the save: the
// swap is one atomic rename, and a leftover temp file is removed on the next run.
const TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Locates the world save folder: <install>\Pal\Saved\SaveGames\0\<DedicatedServerName>,
 * the name coming from the server's GameUserSettings.ini.
 * @param {string} installDir - Server install directory
 * @returns {{world?: string, error?: string}}
 */
function findWorldDir(installDir) {
  const ini = path.join(installDir, 'Pal', 'Saved', 'Config', 'WindowsServer', 'GameUserSettings.ini');
  let text;
  try {
    text = fs.readFileSync(ini, 'utf8');
  } catch {
    return { error: `Cannot read ${ini}.` };
  }
  const name = text.match(/^\s*DedicatedServerName\s*=\s*([0-9A-Za-z]+)\s*$/m)?.[1];
  if (!name) return { error: 'GameUserSettings.ini has no DedicatedServerName (has the server ever run?).' };
  const world = path.join(installDir, 'Pal', 'Saved', 'SaveGames', '0', name);
  if (!fs.existsSync(path.join(world, 'Level.sav'))) return { error: `No Level.sav in ${world}.` };
  return { world };
}

/**
 * Runs the duplicate-chest cleanup on the world save.
 * @param {{ onProgress?: (message: string) => (void|Promise<void>) }} [options]
 *   onProgress receives ONE coarse line before the run
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
export async function runSaveCleanup({ onProgress } = {}) {
  const installDir = config.steam.installDir;
  if (!installDir) return { ok: false, reason: 'No install dir configured (set STEAM_INSTALL_DIR or START_CWD).' };

  const executable = path.join(getBaseDir(), CLEANUP_EXE);
  if (!fs.existsSync(executable)) return { ok: false, reason: `${CLEANUP_EXE} is missing from the bot's folder.` };

  const { world, error } = findWorldDir(installDir);
  if (error) return { ok: false, reason: error };

  await reportProgress(onProgress, 'Cleaning up the world save...');

  const { code, output, failure } = await runLogged({
    label: 'Save cleanup',
    executable,
    args: ['--world', world, '--backups', path.join(installDir, 'world-backups')],
    logName: 'save-cleanup.log',
    header: `Save cleanup ${new Date().toISOString()}`,
    timeoutMs: TIMEOUT_MS
  });
  if (failure) return { ok: false, reason: failure };
  if (code !== 0) return { ok: false, reason: `Save cleanup exited with code ${code}; the save was left as it was.` };

  const removed = output.match(/Removing (\d+) duplicate chests/)?.[1];
  return { ok: true, reason: removed ? `Save cleanup removed ${removed} duplicate chests.` : 'Save cleanup found no duplicate chests.' };
}
