/**
 * Windows system-tray integration
 *
 * Adds a tray icon with host-side controls for the bot: open the bot/game logs,
 * restart the bot process, force-kill the game server, and quit cleanly. The
 * tray starts AFTER the bot successfully boots (main.js) and receives the live
 * Discord client so "Quit" can destroy the connection gracefully.
 *
 * trayicon is a CommonJS module; in this ESM project it is loaded via
 * createRequire. Its helper executable is embedded into the packaged snapshot
 * (pkg "assets") and copied to a temp dir at runtime (useTempDir: 'clean'), so
 * tray.kill() MUST be called before exit or the temp copy leaks.
 *
 * Every action is defensive: a tray failure must never take down the bot, which
 * keeps running headless if the tray cannot start.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { logPath, getLogDir, ensureLogDir } from './utils/logfiles.js';
import { sanitizeErrorMessage } from './utils/security.js';
import { createLogger } from './utils/logger.js';
import { doStart, doStop, doBounce, doKill } from './actions.js';
import config from './config/index.js';

const require = createRequire(import.meta.url);
const Tray = require('trayicon');

const logger = createLogger('Tray');

/**
 * Opens a filesystem path with the OS default handler. When the target file does
 * not exist yet (e.g. palserver.log before the first /palstart), the logs folder
 * is created if needed and opened instead so the click always lands on the real
 * logs location - passing a clean directory path (not a trailing-separator path
 * to a missing dir) stops Windows explorer from bailing to Documents.
 * Detached + unref'd so the spawned viewer never blocks or outlives-block the bot.
 * @param {string} filePath - Path to open
 */
function openPath(filePath) {
  let target = filePath;
  if (!fs.existsSync(filePath)) {
    // Ensure the logs dir exists so explorer opens it rather than falling back to
    // Documents. Best-effort: a mkdir failure must not crash the tray, so still
    // attempt the open with the (possibly missing) dir path.
    try { ensureLogDir(); } catch {}
    target = getLogDir();
  }
  // explorer.exe resolves both files (default handler) and folders. shell:false
  // with an args array keeps the path injection-safe. Spawn failures arrive as
  // an async 'error' event - unhandled, that event would crash the bot.
  spawn('explorer', [target], { detached: true, stdio: 'ignore' })
    .on('error', (error) => logger.warn(`Could not open path: ${sanitizeErrorMessage(error)}`))
    .unref();
  logger.debug(`Opened ${target === filePath ? 'file' : 'logs folder'}: ${target}`);
}

/**
 * Grace period (ms) between tray.kill() and process.exit so trayicon's in-process
 * helper 'exit' handler can run - that handler performs the useTempDir:'clean'
 * unlink of the temp helper copy, which would otherwise leak on an immediate exit.
 */
const TRAY_TEARDOWN_MS = 300;

/**
 * Tears down the tray helper and exits after a short grace period so the temp
 * helper copy is cleaned up (see TRAY_TEARDOWN_MS).
 * @param {object} tray - The active tray instance
 * @param {number} [exitCode=0] - Process exit code
 */
export function killTrayAndExit(tray, exitCode = 0) {
  tray.kill();
  setTimeout(() => process.exit(exitCode), TRAY_TEARDOWN_MS);
}

/**
 * Relaunches a fresh instance of the running bot (the packaged exe, or
 * node + this script from source) detached, then tears down the tray and exits.
 * Exits only once the replacement has actually spawned: a spawn failure arrives
 * as an async 'error' event, and exiting first would leave no bot running.
 * @param {object} tray - The active tray instance
 */
function restartBot(tray) {
  logger.info('Restart requested from tray');
  // process.execPath is the exe under pkg, or the node binary from source;
  // process.argv.slice(1) carries the script path (empty for the packaged exe).
  const child = spawn(process.execPath, process.argv.slice(1), {
    detached: true,
    stdio: 'ignore',
    cwd: process.cwd(),
    // Signal the replacement instance to use the single-instance retry window so
    // it waits out this instance's ~TRAY_TEARDOWN_MS exit (which releases the
    // pipe) instead of seeing EADDRINUSE and refusing to start.
    env: { ...process.env, PALBOT_SINGLETON_HANDOFF: '1' }
  });
  child.on('error', (error) => {
    logger.error(`Restart failed to spawn a new instance: ${sanitizeErrorMessage(error)}`);
  });
  child.on('spawn', () => {
    child.unref();
    killTrayAndExit(tray);
  });
}

/**
 * Executes the forced server stop after the user confirms via the submenu.
 * Delegates to the shared doKill action (which updates monitor state and posts
 * the announcement) through runTrayCommand, so it inherits the same guarantee
 * that a failing action only logs and never escapes to crash the tray.
 *
 * doKill is no longer purely destructive: it saves the world and asks the server
 * to shut down first, and only force-kills when that does not take. The confirm
 * step still earns its keep - unlike "Stop Server" this stops the server even
 * with players online, and can still end in a kill - but the logged result now
 * says which of the two actually happened.
 */
async function confirmKillServer() {
  logger.warn('Kill Server confirmed from tray');
  await runTrayCommand('Kill Server', doKill, { warnOnFailure: true });
}

/**
 * Runs a shared server action from the tray as the configured host actor and logs
 * its structured result. Defensive: a failing action is logged, never thrown, so
 * a bad command can never crash the tray. The action already owns the shared lock
 * and its own announcement, so this wrapper only has to report the outcome.
 * @param {string} label - Human label for logging (e.g. 'Start Server')
 * @param {(options: {actor: string}) => Promise<{success: boolean, message: string}>} action - Shared action to run
 * @param {{warnOnFailure?: boolean}} [options] - warnOnFailure logs an unsuccessful
 *   result at WARN instead of INFO, for the destructive "Kill Server" path
 */
async function runTrayCommand(label, action, { warnOnFailure = false } = {}) {
  try {
    logger.info(`${label} requested from tray`);
    const result = await action({ actor: config.discord.hostActorName });
    if (warnOnFailure && !result.success) {
      logger.warn(result.message);
    } else {
      logger.info(result.message);
    }
  } catch (error) {
    logger.error(`${label} failed from tray: ${sanitizeErrorMessage(error)}`);
  }
}

/**
 * Performs the clean tray shutdown: tear down the tray helper, destroy the
 * Discord client, then exit.
 * @param {object} tray - The active tray instance
 * @param {import('discord.js').Client} [client] - Discord client to destroy
 */
async function quit(tray, client) {
  logger.info('Quit requested from tray');
  try {
    await client?.destroy?.();
  } catch (error) {
    logger.warn(`Error destroying Discord client on quit: ${sanitizeErrorMessage(error)}`);
  }
  // Reuse the shared teardown so the TRAY_TEARDOWN_MS grace period lives in one
  // place. The client is already destroyed above, so the exit it schedules is
  // still after the Discord connection has been closed.
  killTrayAndExit(tray);
}

/**
 * Loads the tray icon buffer from the bundled app.ico (embedded into the pkg
 * snapshot). Resolved as a string path because pkg's virtual filesystem patches
 * fs for string paths but not URL objects.
 * @returns {Buffer|undefined} The icon buffer, or undefined to fall back to the
 *   library's bundled default icon
 */
function loadIcon() {
  try {
    return fs.readFileSync(fileURLToPath(new URL('../assets/app.ico', import.meta.url)));
  } catch (error) {
    logger.warn(`Tray icon unavailable, using default: ${sanitizeErrorMessage(error)}`);
    return undefined;
  }
}

/**
 * Creates the system-tray icon and its menu. Must be called after the bot boots.
 * The Discord client is passed through so "Quit" can destroy it cleanly.
 * @param {import('discord.js').Client} [client] - Live Discord client
 * @returns {Promise<object>} The created tray instance
 */
export async function startTray(client) {
  const icon = loadIcon();
  const tray = await Tray.create({ title: "Exo's Palworld Bot", icon, useTempDir: 'clean' });

  // The helper can die abnormally (emits 'error' with "Invalid exit code N").
  // Log it rather than letting an unhandled 'error' event crash the process.
  tray.on('error', (e) => {
    logger.error(`Tray helper error: ${sanitizeErrorMessage(String(e))}`);
  });

  // "Commands" groups the same server controls as the Discord slash commands,
  // run host-side as the configured actor. Each child runs its shared action
  // defensively so a failure only logs and never crashes the tray.
  const commands = tray.item('Commands');
  commands.add(tray.item('Start Server', () => { void runTrayCommand('Start Server', doStart); }));
  commands.add(tray.item('Reboot Server', () => { void runTrayCommand('Reboot Server', doBounce); }));
  commands.add(tray.item('Stop Server', () => { void runTrayCommand('Stop Server', doStop); }));

  // "Kill Server" can end in a force kill and ignores the player count, so it
  // lives behind a two-step submenu: the top item is inert and only its
  // "Confirm Kill Server" child actually runs the stop.
  const killConfirm = tray.item('Confirm Kill Server', () => { void confirmKillServer(); });
  const killServer = tray.item('Kill Server');
  killServer.add(killConfirm);

  tray.setMenu(
    tray.item('Open Bot Logs', () => openPath(logPath('bot.log'))),
    tray.item('Open Game Logs', () => openPath(logPath('palserver.log'))),
    tray.separator(),
    commands,
    tray.item('Restart Bot', () => restartBot(tray)),
    killServer,
    tray.separator(),
    tray.item('Quit', () => { void quit(tray, client); })
  );

  logger.info('System tray started');
  return tray;
}
