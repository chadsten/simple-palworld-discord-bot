/**
 * SteamCMD update-on-start
 *
 * Runs a SteamCMD app_update for the Palworld dedicated server BEFORE the bot
 * launches it, so /palstart and /palbounce (and the tray Start/Reboot) implicitly
 * update the server. This is best-effort: the caller (process.js startServer)
 * starts the server on the current build regardless of the result and surfaces a
 * failure loudly - so this module NEVER throws and ALWAYS resolves to a structured
 * result. It also must never hang: the bot's shared lock (lock.js) has no deadlock
 * guard, so two independent timeouts forcibly tree-kill SteamCMD and settle.
 *
 * SteamCMD exit codes are unreliable (0 on partial failure, 7/8 on benign
 * conditions), so success is decided by scanning stdout for its completion lines,
 * not by the exit code (see detectSteamUpdateResult).
 */
import fs from 'node:fs';
import { runLogged } from './utils/runlogged.js';
import { createLogger } from './utils/logger.js';
import { reportProgress } from './utils/async.js';
import config from './config/index.js';

const logger = createLogger('SteamUpdate');

/**
 * Log file (inside logs/) that SteamCMD's stdout/stderr is teed to, separate from
 * the bot's own bot.log so a noisy update never drowns the bot's log.
 */
const STEAMCMD_LOG = 'steamcmd.log';

/**
 * Result of a SteamCMD update attempt.
 * @typedef {Object} SteamUpdateResult
 * @property {boolean} ok - True when the server is confirmed on a good build to
 *   start (a real install completed OR it was already up to date).
 * @property {boolean} updated - True only when a download actually completed;
 *   false for an "already up to date" no-op or any failure.
 * @property {string} reason - Human-readable summary for logs and Discord.
 */

/**
 * Decides success from SteamCMD's accumulated output. Exit codes are unreliable,
 * so this is the source of truth: it looks for the two completion phrases SteamCMD
 * prints, case-insensitively and tolerant of the quote style around the app id.
 * Anything else (a network error, a truncated/silent transcript) is a failure.
 * @param {string} output - Combined stdout+stderr captured from SteamCMD
 * @param {number} appId - Steam app id the update was requested for
 * @returns {SteamUpdateResult} The classified result
 */
export function detectSteamUpdateResult(output, appId) {
  const text = String(output || '');
  const idStr = String(appId);

  // "already up to date" - a clean no-op. Checked first so it wins the
  // updated:false classification even when a stray success line also appears.
  if (/already up to date/i.test(text)) {
    return { ok: true, updated: false, reason: 'Server already up to date.' };
  }

  // "Success! App '<id>' fully installed" - a real download completed. Tolerant of
  // the quote style around the id; the id itself must match the app we updated.
  const installed = new RegExp(String.raw`success!\s+app\s+['"]?${idStr}['"]?\s+fully\s+installed`, 'i');
  if (installed.test(text)) {
    return { ok: true, updated: true, reason: 'Server updated to the latest build.' };
  }

  return { ok: false, updated: false, reason: 'No SteamCMD success confirmation in output.' };
}

/**
 * Runs a best-effort SteamCMD update for the configured Palworld app and resolves
 * to a {@link SteamUpdateResult}. Never throws and never hangs: a stall timeout
 * (no output for config.steam.stallTimeoutMs) and a wall-clock cap
 * (config.steam.timeoutMs) both tree-kill SteamCMD and settle as a failure.
 *
 * SteamCMD is spawned with an args array and shell:false (so an "(x86)" install
 * dir with spaces needs no quoting) and WITHOUT `validate` (a full validate is
 * slow and unnecessary for a start-time check).
 * @param {{ onProgress?: (message: string) => (void|Promise<void>) }} [options]
 *   onProgress receives ONE coarse "checking for updates" line before the run;
 *   SteamCMD percentages are deliberately NOT streamed (Discord rate limits).
 * @returns {Promise<SteamUpdateResult>} The classified update result
 */
export async function runSteamUpdate({ onProgress } = {}) {
  const steamcmdPath = config.steam.steamcmdPath;
  const appId = config.steam.appId;
  // Empty STEAM_INSTALL_DIR falls back to the server's START_CWD.
  const installDir = config.steam.installDir || config.server.startWorkingDirectory;

  if (!steamcmdPath) {
    return { ok: false, updated: false, reason: 'STEAMCMD_PATH is not configured.' };
  }

  let steamcmdIsFile;
  try {
    steamcmdIsFile = fs.existsSync(steamcmdPath) && fs.statSync(steamcmdPath).isFile();
  } catch {
    steamcmdIsFile = false;
  }
  if (!steamcmdIsFile) {
    return { ok: false, updated: false, reason: 'STEAMCMD_PATH does not point to a file.' };
  }

  if (!installDir) {
    return { ok: false, updated: false, reason: 'No install dir configured (set STEAM_INSTALL_DIR or START_CWD).' };
  }

  // ONE coarse pre-run message. Guarded so a Discord reply failure here can never
  // reject and abort the launch - the update is best-effort.
  await reportProgress(onProgress, 'Checking for server updates...');

  logger.debug(`Starting SteamCMD update (app ${appId})`);

  const { code, output, failure } = await runLogged({
    label: 'SteamCMD',
    executable: steamcmdPath,
    args: ['+force_install_dir', installDir, '+login', 'anonymous', '+app_update', String(appId), '+quit'],
    logName: STEAMCMD_LOG,
    header: `SteamCMD update ${new Date().toISOString()} (app ${appId})`,
    // STALL timer: the real hang detector. SteamCMD emits continuous progress, so
    // no output for stallTimeoutMs means it wedged. The wall-clock cap is a
    // backstop for a SteamCMD that stays chatty but never finishes.
    stallTimeoutMs: config.steam.stallTimeoutMs,
    timeoutMs: config.steam.timeoutMs
  });
  if (failure) return { ok: false, updated: false, reason: failure };

  const detected = detectSteamUpdateResult(output, appId);
  if (detected.ok) return detected;
  // Exit code is unreliable, but with no success string it is still the best
  // hint for the logs, so include it in the failure reason.
  const reason = code === 0
    ? 'SteamCMD exited cleanly but printed no success confirmation.'
    : `SteamCMD exited with code ${code} and no success confirmation.`;
  return { ok: false, updated: false, reason };
}
