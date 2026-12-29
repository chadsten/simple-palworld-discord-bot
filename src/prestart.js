/**
 * Pre-start command
 *
 * Runs PRE_START_CMD right before the bot launches the server, while the server
 * is confirmed stopped - the one moment a host-side maintenance step (such as a
 * world-save cleanup) can safely touch the server's files. Best-effort: the
 * caller starts the server whatever the result, so this NEVER throws. The
 * command's output goes to logs/prestart.log; success is exit code 0. There is
 * no stall detection (a save cleanup can be silent for minutes), so
 * PRE_START_TIMEOUT_MS is the only hang guard.
 */
import { runLogged } from './utils/runlogged.js';
import { validateStartCommand, sanitizeErrorMessage } from './utils/security.js';
import { reportProgress } from './utils/async.js';
import config from './config/index.js';

/**
 * Runs the configured pre-start command.
 * @param {{ onProgress?: (message: string) => (void|Promise<void>) }} [options]
 *   onProgress receives ONE coarse line before the run
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
export async function runPreStart({ onProgress } = {}) {
  let executable, args;
  try {
    ({ executable, args } = validateStartCommand(config.preStart.command));
  } catch (error) {
    return { ok: false, reason: `PRE_START_CMD is invalid: ${sanitizeErrorMessage(error)}` };
  }

  await reportProgress(onProgress, 'Running pre-start maintenance...');

  const { code, failure } = await runLogged({
    label: 'Pre-start command',
    executable,
    args,
    logName: 'prestart.log',
    header: `Pre-start command ${new Date().toISOString()}`,
    timeoutMs: config.preStart.timeoutMs
  });
  if (failure) return { ok: false, reason: failure };
  if (code !== 0) return { ok: false, reason: `Pre-start command exited with code ${code}.` };
  return { ok: true, reason: 'Pre-start command completed.' };
}
