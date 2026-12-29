import { isUp } from '../palworld.js';
import { validateServiceName, validateStartCommand, validateWorkingDirectory, sanitizeErrorMessage } from '../utils/security.js';
import { waitFor } from '../utils/async.js';
import { createLogger } from '../utils/logger.js';
import { isServerProcessRunning } from '../servercontrol.js';
import { announceServerEvent } from '../monitor.js';
import { runSteamUpdate } from '../steamupdate.js';
import { runPreStart } from '../prestart.js';
import { runSaveCleanup } from '../savecleanup.js';
import config from '../config/index.js';
import { startWindowsService } from './service.js';
import { runSecureDetached } from './hiddenLaunch.js';

const logger = createLogger('Process');

/**
 * Starts the game server, optionally running a best-effort SteamCMD update first.
 * The onProgress sink (when provided) surfaces the coarse "checking for updates"
 * message; the tray path passes none. updateWarning is a short line the caller
 * appends to its reply when an update check failed but the server was started
 * anyway, and is null when the update was skipped, succeeded, or the server was
 * already running. updateApplied is true only when SteamCMD actually installed a
 * new build - a server update forces a matching client update, so callers use it
 * to tell players to update their game before joining.
 * @param {{ onProgress?: (message: string) => (void|Promise<void>) }} [options]
 * @returns {Promise<{updateWarning: string|null, updateApplied: boolean}>}
 */
export async function startServer({ onProgress } = {}) {
  try {
    const already = await isUp();
    if (already) return { updateWarning: null, updateApplied: false };

    // REST is silent, but a hung/zombie server process can still be alive - and
    // launching now would start a SECOND server fighting it for the port and the
    // save files. Refuse instead and point at the kill path.
    if (await isServerProcessRunning()) {
      // No leading slash on the command name: sanitizeErrorMessage would strip it as a path.
      throw new Error('A server process is still running but its REST API is not answering. Kill it first (the palkill command, or Kill Server in the tray), then start again.');
    }

    // Best-effort SteamCMD update before launch. Both guards above prove no server
    // is running, so nothing holds the install files open - the precondition for
    // SteamCMD to replace them. Never blocks the start.
    const { updateWarning, updateApplied } = await maybeRunUpdate(onProgress);

    // Best-effort host-side maintenance (the duplicate-chest cleanup, then
    // PRE_START_CMD), same guarantees as the update: the server is confirmed
    // stopped, and a failure never blocks the start.
    await maybeRunSaveCleanup(onProgress);
    await maybeRunPreStart(onProgress);

    const serviceName = config.server.serviceName;
    const startCmd = config.server.startCommand;

    if (serviceName) {
      // Validate service name before using it
      validateServiceName(serviceName);
      await startWindowsService(serviceName);
    } else if (startCmd) {
      // Validate and parse start command, and the optional working directory,
      // before either reaches the generated launch VBScript.
      const { executable, args } = validateStartCommand(startCmd);
      const workingDir = config.server.startWorkingDirectory
        ? validateWorkingDirectory(config.server.startWorkingDirectory)
        : null;
      await runSecureDetached(executable, args, workingDir);
    } else {
      throw new Error('No SERVICE_NAME or START_CMD configured');
    }

    const ok = await waitFor(async () => await isUp(), config.timing.startTimeoutMs, config.timing.pollIntervalMs);
    if (!ok) throw new Error('Server did not come up in time');
    return { updateWarning, updateApplied };
  } catch (error) {
    const sanitizedMessage = sanitizeErrorMessage(error);
    const sanitizedError = new Error(sanitizedMessage);
    sanitizedError.name = error.name;
    throw sanitizedError;
  }
}

/**
 * Runs the best-effort SteamCMD update-on-start before launch, when enabled.
 * updateWarning is a short line to append to the caller's reply when the update
 * did NOT succeed, or null when it was skipped or succeeded. updateApplied is
 * true only when SteamCMD actually downloaded a new build ("already up to date"
 * stays false), so callers can tell players their game clients now need the
 * matching update. Never throws: an update problem must never block the start.
 *
 * Skipped (updateWarning null) when UPDATE_ON_START is off or STEAMCMD_PATH is
 * unset. The caller has already refused to start while any server process lives,
 * so no hung server can be holding the file locks SteamCMD needs. On failure it
 * surfaces loudly in bot.log and the announce channel here, and
 * returns the warning for the Discord reply.
 * @param {(message: string) => (void|Promise<void>)} [onProgress] - Coarse progress sink
 * @returns {Promise<{updateWarning: string|null, updateApplied: boolean}>}
 */
async function maybeRunUpdate(onProgress) {
  if (!config.steam.updateOnStart || !config.steam.steamcmdPath) {
    logger.debug('Update-on-start disabled or STEAMCMD_PATH unset; skipping update');
    return { updateWarning: null, updateApplied: false };
  }

  const result = await runSteamUpdate({ onProgress });
  if (result.ok) {
    logger.info(result.updated ? 'SteamCMD update applied' : 'Server already up to date');
    return { updateWarning: null, updateApplied: result.updated };
  }

  // Best-effort: start on the current build and surface the failure loudly - here
  // in bot.log and the announce channel; the returned line goes to the reply.
  logger.warn(`SteamCMD update failed: ${result.reason}`);
  await announceServerEvent('⚠️ Server update check failed — starting on the current build. See logs.');
  return {
    updateWarning: '⚠️ Update check failed — starting on the current build. See logs.',
    updateApplied: false
  };
}

/**
 * Runs the duplicate-chest cleanup before launch, when DEDUPE_CHESTS_ON_START is
 * on. Never throws: a failure is logged and the server starts on the save as it
 * was (see savecleanup.js).
 * @param {(message: string) => (void|Promise<void>)} [onProgress] - Coarse progress sink
 */
async function maybeRunSaveCleanup(onProgress) {
  if (!config.saveCleanup.dedupeChests) return;
  const result = await runSaveCleanup({ onProgress });
  if (result.ok) logger.info(result.reason);
  else logger.warn(`Save cleanup failed: ${result.reason} See logs/save-cleanup.log.`);
}

/**
 * Runs PRE_START_CMD before launch, when configured. Never throws: a failure is
 * logged and the server starts anyway - the command is expected to leave the
 * server's files untouched unless it succeeded (see prestart.js).
 * @param {(message: string) => (void|Promise<void>)} [onProgress] - Coarse progress sink
 */
async function maybeRunPreStart(onProgress) {
  if (!config.preStart.command) return;
  const result = await runPreStart({ onProgress });
  if (result.ok) logger.info(result.reason);
  else logger.warn(`Pre-start command failed: ${result.reason} See logs/prestart.log.`);
}
