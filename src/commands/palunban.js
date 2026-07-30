import { SlashCommandBuilder } from 'discord.js';
import { checkAdminAuthorization } from '../middleware/auth.js';
import { safeEdit } from '../utils/interactions.js';
import { sanitizeErrorMessage } from '../utils/security.js';
import { unbanPlayer } from '../palworld.js';
import { requireServerUp } from './shared.js';

export const command = {
  definition: new SlashCommandBuilder()
    .setName('palunban')
    .setDescription('Lift a ban on a player (admin)')
    .addStringOption(o => o
      .setName('userid')
      .setDescription('Player userid, e.g. steam_7656..., as shown by the Palworld API')
      .setRequired(true)
      .setMaxLength(64))
    .toJSON(),

  handler: async (interaction) => {
    // Admin authorization check - requires the 'palserver-admin' role specifically
    if (!checkAdminAuthorization(interaction)) return;
    await interaction.deferReply();

    // Early return if server is down - the unban API needs a live server
    if (!(await requireServerUp(interaction))) return;

    const userid = interaction.options.getString('userid', true);
    try {
      await unbanPlayer(userid);
    } catch (e) {
      // The global dispatcher would catch this too, but with a generic line; a
      // mistyped userid is the likely failure here and deserves a named reply.
      return safeEdit(interaction, `Unban failed: \`${sanitizeErrorMessage(e)}\``);
    }
    return safeEdit(interaction, `Unbanned \`${userid}\`.`);
  }
};
