import { isUp } from '../palworld.js';
import { setPresenceTransition } from '../monitor.js';
import { sanitizeErrorMessage } from '../utils/security.js';
import { withLockResult, startAndReport, announceAction } from './shared.js';

/**
 * Starts the server under the shared lock. Mirrors the /palstart core behaviour
 * and returns the same messages so the Discord command is unchanged. onProgress
 * surfaces the coarse "checking for updates" line from the update-on-start check.
 * @param {{ actor?: string, originChannelId?: string, onProgress?: (message: string) => (void|Promise<void>) }} [options]
 *   actor is used only for the announcement; originChannelId is the channel the
 *   command was run in, which suppresses the announcement per shouldAnnounce
 * @returns {Promise<{success: boolean, message: string, embedTitle?: string, justStarted?: boolean}>}
 */
export async function doStart({ actor, originChannelId, onProgress } = {}) {
  return withLockResult(async () => {
    const up = await isUp();
    if (up) {
      return { success: true, message: 'Server is already **UP**.', embedTitle: 'Server Status' };
    }

    // Presence reads "STARTING" for the whole launch + settle window instead of
    // the premature "UP" that startAndReport's setServerUp would otherwise
    // render mid-settle. Display-only - monitor state still flips the moment the
    // server answers.
    await setPresenceTransition('STARTING');

    try {
      // startAndReport owns launch + monitor state + settle + the update suffix.
      const { message, updateApplied } = await startAndReport({
        successMessage: 'Server started successfully!',
        updatedMessage: 'Server started successfully after applying an update!',
        onProgress
      });

      // Settle is over - clear before announcing so the presence flips to the
      // real UP and the announcement land together (the finally's repeat clear
      // is an idempotent no-op).
      await setPresenceTransition(null);

      // Announce the successful, explicitly-requested start
      await announceAction(actor, 'started', originChannelId, { updateApplied });

      return { success: true, message, embedTitle: 'Server Started', justStarted: true };
    } catch (e) {
      // Provide specific error feedback to help with troubleshooting
      const sanitizedMessage = sanitizeErrorMessage(e);
      return { success: false, message: `Start failed: \`${sanitizedMessage}\`` };
    } finally {
      // Failure path: drop the stale "STARTING" so the presence re-renders from
      // serverState instead of advertising a start that never finished.
      await setPresenceTransition(null);
    }
  });
}
