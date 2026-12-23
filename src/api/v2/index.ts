import express from 'express';
import webchat from './webchat/webchat.routes';

import drugs from './drugs/drugs.routes';
import users from './users/users.routes';
import appeals from './appeals/appeals.routes';
import bounty from './bounty/bounty.routes';
import keycloak from './keycloak/keycloak.routes';
import moderation from './moderation/moderation.routes';
import team from './team/team.routes';
import comboFeedback from './comboFeedback/comboFeedback.routes';

const router = express.Router();

router.get('/', (req, res) => {
  res.json({
    welcome: 'Welcome to TripSit\'s new API',
    description: 'This is the new API for TripSit\'s database. It is currently in development and is not yet ready for production use.', // eslint-disable-line @stylistic/max-len
    publicEndpoints: [
      '/drugs',
      '/combo-feedback',
    ],
    privateEndpoints: [
      '/users',
      '/appeals',
      '/bounty',
      '/keycloak',
      '/moderation',
      '/team',
    ],
  });
});

router.use('/webchat', webchat);
router.use('/drugs', drugs);
router.use('/users', users);
router.use('/appeals', appeals);
router.use('/bounty', bounty);
router.use('/keycloak', keycloak);
router.use('/moderation', moderation);
router.use('/team', team);
router.use('/combo-feedback', comboFeedback);

export default router;
