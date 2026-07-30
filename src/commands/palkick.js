import { SlashCommandBuilder } from 'discord.js';
import { checkAdminAuthorization } from '../middleware/auth.js';
import { safeEdit } from '../utils/interactions.js';
import { sanitizeErrorMessage } from '../utils/security.js';
import { kickPlayer } from '../palworld.js';
import { requireServerUp } from './shared.js';

export const command = {
  definition: new SlashCommandBuilder()
    .setName('palkick')
    .setDescription('Kick a player from the server (admin)')
    .addStringOption(o => o
      .setName('userid')
      .setDescription('Player userid, e.g. steam_7656..., as shown by the Palworld API')
      .setRequired(true)
      .setMaxLength(64))
    .addStringOption(o => o
      .setName('message')
      .setDescription('Reason shown to the player')
      .setMaxLength(200))
    .toJSON(),

  handler: async (interaction) => {
    // Admin authorization check - requires the 'palserver-admin' role specifically
    if (!checkAdminAuthorization(interaction)) return;
    await interaction.deferReply();

    // Early return if server is down - the kick API needs a live server
    if (!(await requireServerUp(interaction))) return;

    const userid = interaction.options.getString('userid', true);
    const message = interaction.options.getString('message') ?? 'You have been kicked from the server.';
    try {
      await kickPlayer(userid, message);
    } catch (e) {
      // The global dispatcher would catch this too, but with a generic line; a
      // mistyped userid is the likely failure here and deserves a named reply.
      return safeEdit(interaction, `Kick failed: \`${sanitizeErrorMessage(e)}\``);
    }
    return safeEdit(interaction, `Kicked \`${userid}\`.`);
  }
};
