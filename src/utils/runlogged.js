/**
 * Runs a host-side helper process (SteamCMD, the pre-start command) with its
 * output teed to a file in logs/, bounded by timeouts. Never throws and never
 * hangs: the bot's shared lock (lock.js) has no deadlock guard, so a wall-clock
 * cap (and an optional stall timer) forcibly tree-kill the child and settle.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { ensureLogDir, logPath, rolloverIfLarge, MAX_LOG_BYTES } from './logfiles.js';
import { sanitizeErrorMessage } from './security.js';
import { createLogger } from './logger.js';
import { killTree } from '../servercontrol.js';
import { sleep } from './async.js';

const logger = createLogger('RunLogged');

/**
 * How long a timeout kill waits for taskkill before settling anyway. Waiting at
 * all matters for a child that writes the server's files (PRE_START_CMD): the
 * caller launches the server as soon as this settles. Bounded so a wedged
 * taskkill can never hold the shared lock.
 */
const KILL_WAIT_MS = 15000;

/**
 * Appends an output chunk to the tee log, normalising the bare carriage returns
 * progress bars use into newlines so the log is readable lines instead of one
 * giant \r-overwritten blob. Best-effort: a write failure is swallowed so logging
 * never disrupts the run.
 * @param {import('node:fs').WriteStream|null} stream - Open log stream, or null
 * @param {string} text - Raw output chunk
 */
function teeToLog(stream, text) {
  if (!stream) return;
  try {
    // Collapse CRLF first, then treat any remaining lone CR as a line break.
    stream.write(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
  } catch {}
}

/**
 * Opens the tee log for appending and writes the run header. Best-effort: any
 * failure returns null and the run goes ahead without a log.
 * @param {string} logName - File name inside logs/
 * @param {string} header - Line written before the run's output
 * @returns {import('node:fs').WriteStream|null}
 */
function openLog(logName, header) {
  try {
    ensureLogDir();
    const file = logPath(logName);
    rolloverIfLarge(file, MAX_LOG_BYTES);
    const stream = fs.createWriteStream(file, { flags: 'a' });
    stream.on('error', () => {});
    stream.write(`\n=== ${header} ===\n`);
    return stream;
  } catch {
    return null;
  }
}

/**
 * Result of a {@link runLogged} call.
 * @typedef {Object} RunLoggedResult
 * @property {number|null} code - Exit code, or null when the process never exited on its own
 * @property {string} output - Combined stdout+stderr
 * @property {string|null} failure - Why the run did not complete (failed to start,
 *   runtime error, killed by a timeout), or null when it exited on its own
 */

/**
 * Spawns executable with an args array and shell:false (so a path with spaces
 * needs no quoting), tees its output to logs/<logName>, and resolves when it
 * exits or a timeout has tree-killed it (waiting up to KILL_WAIT_MS for the kill).
 * @param {object} options
 * @param {string} options.label - Name used in failure reasons and logs, e.g. 'SteamCMD'
 * @param {string} options.executable - Program to run
 * @param {string[]} options.args - Its arguments
 * @param {string} options.logName - Tee log file name inside logs/
 * @param {string} options.header - Header line written to the log before the output
 * @param {number} options.timeoutMs - Hard wall-clock cap regardless of output
 * @param {number} [options.stallTimeoutMs] - Kill when no output arrives for this
 *   long; omit for programs that are legitimately silent for long stretches
 * @returns {Promise<RunLoggedResult>}
 */
export function runLogged({ label, executable, args, logName, header, timeoutMs, stallTimeoutMs }) {
  return new Promise((resolve) => {
    let settled = false;
    let killing = false;
    let output = '';
    let stallTimer = null;
    let wallTimer = null;
    let logStream = openLog(logName, header);

    const finish = (code, failure) => {
      if (settled) return;
      settled = true;
      if (stallTimer) clearTimeout(stallTimer);
      if (wallTimer) clearTimeout(wallTimer);
      if (logStream) { try { logStream.end(); } catch {} logStream = null; }
      resolve({ code, output, failure });
    };

    let child;
    try {
      child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      finish(null, `${label} failed to start: ${sanitizeErrorMessage(error)}`);
      return;
    }

    // Tree-kill and settle as a failure once the kill is done (or KILL_WAIT_MS
    // passed). The child's own close/error events are ignored from here on, so
    // the result always names the timeout.
    const killAndFail = async (reason) => {
      if (settled || killing) return;
      killing = true;
      logger.warn(`${label} killed: ${reason}`);
      if (child.pid) await Promise.race([killTree(child.pid), sleep(KILL_WAIT_MS)]);
      finish(null, reason);
    };

    const armStall = () => {
      if (!stallTimeoutMs) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        killAndFail(`no ${label} output for ${stallTimeoutMs}ms (treated as hung)`);
      }, stallTimeoutMs);
    };

    wallTimer = setTimeout(() => {
      killAndFail(`exceeded the ${timeoutMs}ms wall-clock limit`);
    }, timeoutMs);
    armStall();

    const onData = (chunk) => {
      const text = chunk.toString();
      output += text;
      armStall();
      teeToLog(logStream, text);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    child.on('error', (error) => { if (!killing) finish(null, `${label} error: ${sanitizeErrorMessage(error)}`); });
    child.on('close', (code) => { if (!killing) finish(code, null); });
  });
}
