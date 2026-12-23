import express from 'express';
import RateLimit from 'express-rate-limit';
import { user_action_type } from '@db/tripbot';
import keycloakAuth, { AuthenticatedRequest } from '../../middlewares/keycloakAuth';
import requireModerator from '../../middlewares/requireModerator';
import { listModerationActions } from './moderation.queries';

// Read-only moderation records for the website's /team/moderation page.
const router = express.Router();
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
});
router.use(keycloakAuth);
router.use(requireModerator('read moderation records'));
router.use(RateLimit({
  windowMs: 60_000,
  limit: 120,
  keyGenerator: req => (req as AuthenticatedRequest).user?.discord_id ?? 'unknown',
}));

function isActionType(value: unknown): value is user_action_type {
  return typeof value === 'string' && Object.hasOwn(user_action_type, value);
}

router.get('/actions', async (req, res, next) => {
  const { type, page = '0' } = req.query;
  if ((type !== undefined && !isActionType(type)) || typeof page !== 'string' || !/^\d{1,5}$/.test(page)) {
    res.status(400).json({ error: 'Invalid moderation log filter' });
    return;
  }
  try {
    res.json(await listModerationActions(res.locals.staffGuild.id, type, Number(page)));
  } catch (error) { next(error); }
});

export default router;
