import { Request, Response, NextFunction } from 'express';
import { getDiscordIdFromFederatedIdentity } from '../../global/utils/keycloak';

const F = f(__filename);

interface KeycloakUserInfo {
  sub: string;
  discord_id?: string;
}

interface AuthenticatedRequest extends Request {
  user?: KeycloakUserInfo;
}

export default async function keycloakAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing or invalid authorization header' });
      return;
    }

    const token = authHeader.split(' ')[1];
    log.info(F, `Auth middleware - processing token for: ${req.path}`);

    // Validate token with Keycloak
    const userInfoRes = await fetch(`${process.env.KEYCLOAK_URL}/realms/TripSit/protocol/openid-connect/userinfo`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!userInfoRes.ok) {
      // Keycloak answers 401 when the caller's token has expired or was never valid, which happens whenever a
      // website tab outlives the 5-minute access token. That is the caller's problem, not the bot's, so it stays
      // below warn: warn and error are posted to the bot-errors channel. Any other status means Keycloak failed.
      const message = `Auth middleware - Keycloak userinfo failed: ${userInfoRes.status}`;
      if (userInfoRes.status === 401) {
        log.info(F, message);
      } else {
        log.error(F, message);
      }
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    const userInfo = await userInfoRes.json() as KeycloakUserInfo;

    // Get Discord ID using admin client
    try {
      log.info(F, 'Auth middleware - Getting Discord ID from federated identities...');

      const discordId = await getDiscordIdFromFederatedIdentity(userInfo.sub);

      if (discordId) {
        userInfo.discord_id = discordId;
        log.info(F, 'Auth middleware - Found Discord ID');
      } else {
        log.info(F, 'Auth middleware - No Discord provider found');
      }
    } catch (error) {
      log.error(F, `Auth middleware - Error getting Discord ID: ${error}`);
    }

    req.user = userInfo;
    next();
  } catch (error) {
    log.error(F, `Auth middleware - Unexpected error: ${error}`);
    res.status(500).json({ error: 'Authentication error' });
  }
}

export { AuthenticatedRequest };
