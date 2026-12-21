import express, { Response, NextFunction } from 'express';
import RateLimit from 'express-rate-limit';
import keycloakAuth, { AuthenticatedRequest } from '../../middlewares/keycloakAuth';
import requireGuildId from '../../../global/utils/requireGuildId';
import { issueTestPass } from '../webchat/webchat.testPass';

// The website's team portal (/team) signs members in through Keycloak and asks here, on every page load, whether
// they still hold the Team TripSit role. Signing in alone never grants access.
const router = express.Router();
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});
router.use(keycloakAuth);

// Fetch current guild membership on every request, so losing the role ends portal access on the next click.
async function requireTeamMember(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const discordId = req.user?.discord_id;
  if (!discordId) {
    res.status(403).json({ error: 'A linked Discord account is required' });
    return;
  }
  try {
    const guild = await discordClient.guilds.fetch(requireGuildId());
    const member = await guild.members.fetch({ user: discordId, force: true });
    if (!member.roles.cache.has(env.ROLE_TEAMTRIPSIT)) {
      res.status(403).json({ error: 'The Team TripSit role is required' });
      return;
    }
    res.locals.teamMember = member;
    next();
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 10007) {
      res.status(403).json({ error: 'TripSit guild membership is required' });
      return;
    }
    res.status(503).json({ error: 'Unable to verify current team roles' });
  }
}
router.use(requireTeamMember);
router.use(RateLimit({
  windowMs: 60_000,
  limit: 120,
  keyGenerator: req => (req as AuthenticatedRequest).user?.discord_id ?? 'unknown',
}));

// isModerator opens the portal's moderator section; the appeals API checks the role again on every request.
router.get('/session', (_req, res) => res.json({
  isTeamMember: true,
  isModerator: res.locals.teamMember.roles.cache.has(env.ROLE_MODERATOR),
  displayName: res.locals.teamMember.displayName,
}));

// For the website's /team/webchat page: guest requests sent with this pass alert Tripsitters only and are marked TEST.
router.post('/webchat-test', (_req, res) => res.json({ pass: issueTestPass(res.locals.teamMember.id) }));

export default router;
