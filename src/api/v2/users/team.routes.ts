import express from 'express';
import { RESTJSONErrorCodes } from 'discord.js';
import { AuthenticatedRequest } from '../../middlewares/keycloakAuth';
import { env } from '../../../global/utils/env.config';
import requireGuildId from '../../../global/utils/requireGuildId';

const router = express.Router();

// Mounted after the users router's authentication and rate limiter.
router.get('/team', async (req: AuthenticatedRequest, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const discordId = req.user?.discord_id;
  if (!discordId) return res.json({ isTeamMember: false });
  try {
    const guild = await discordClient.guilds.fetch(requireGuildId());
    const member = await guild.members.fetch({ user: discordId, force: true });
    return res.json({ isTeamMember: member.roles.cache.has(env.ROLE_TEAMTRIPSIT) });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error
        && error.code === RESTJSONErrorCodes.UnknownMember) {
      return res.json({ isTeamMember: false });
    }
    return res.status(503).json({ error: 'Unable to verify TeamTripSit membership' });
  }
});

export default router;
