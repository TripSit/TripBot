import { Response, NextFunction } from 'express';
import { AuthenticatedRequest } from './keycloakAuth';
import requireGuildId from '../../global/utils/requireGuildId';

// Runs after keycloakAuth. Authentication alone never grants staff access: this fetches current guild membership on
// every request. The bot acts itself, so staff need the Moderator role rather than a Discord permission.
export default function requireModerator(purpose: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const discordId = req.user?.discord_id;
    if (!discordId) {
      res.status(403).json({ error: 'A linked Discord staff account is required' });
      return;
    }
    try {
      const guild = await discordClient.guilds.fetch(requireGuildId());
      const member = await guild.members.fetch({ user: discordId, force: true });
      if (!member.roles.cache.has(env.ROLE_MODERATOR)) {
        res.status(403).json({ error: `The Moderator role is required to ${purpose}` });
        return;
      }
      res.locals.staffGuild = guild;
      res.locals.staffMember = member;
      next();
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 10007) {
        res.status(403).json({ error: 'Staff guild membership is required' });
        return;
      }
      res.status(503).json({ error: 'Unable to verify current staff permissions' });
    }
  };
}
