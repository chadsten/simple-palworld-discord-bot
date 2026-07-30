import { SlashCommandBuilder } from 'discord.js';
import { checkAuthorization } from '../middleware/auth.js';
import { safeEdit } from '../utils/interactions.js';
import { getPlayers } from '../palworld.js';
import { formatPlayerList } from '../embeds.js';
import { requireServerUp } from './shared.js';

export const command = {
  definition: new SlashCommandBuilder()
    .setName('palplayers')
    // The description surfaces in /palhelp and the Discord command picker — it is
    // how admins discover where the userid that /palkick and /palban take comes from.
    .setDescription('List current players and their userids')
    .toJSON(),

  handler: async (interaction) => {
    // Authorization check - only users with 'palserver' role can use any commands
    if (!checkAuthorization(interaction)) return;
    await interaction.deferReply();

    // Use helper function to reduce code duplication
    if (!(await requireServerUp(interaction))) return;

    const players = await getPlayers();
    const list = players.length ? formatPlayerList(players, { withUserIds: true }) : 'No players online.';
    return safeEdit(interaction, list);
  }
};
