import type { team_document_acceptances, team_document_type } from '@db/tripbot';
import { TEAM_DOCUMENTS } from '../utils/teamDocuments';

export type TeamAcceptResult =
  | { status: 'accepted'; acceptance: team_document_acceptances }
  | { status: 'outdated'; currentVersion: string };

const acceptanceKey = (discordId: string, type: team_document_type, version: string) => ({
  discord_id: discordId,
  document_type: type,
  document_version: version,
});

/** The member's acceptance of the current version of a team document, or null when they have not accepted it. */
export async function getTeamAcceptance(
  discordId: string,
  type: team_document_type,
): Promise<team_document_acceptances | null> {
  return db.team_document_acceptances.findUnique({
    where: { discord_id_document_type_document_version: acceptanceKey(discordId, type, TEAM_DOCUMENTS[type].version) },
  });
}

/**
 * Records that a member accepted `version` of a team document and returns the stored acceptance. Only the current
 * version can be accepted, so a button left over from an older version is refused instead of accepting the new text.
 * Repeated or concurrent acceptances of one version insert nothing (ON CONFLICT DO NOTHING) and return the original
 * record, so the first acceptance time is never overwritten.
 */
export async function acceptTeamDocument(
  discordId: string,
  type: team_document_type,
  version: string,
): Promise<TeamAcceptResult> {
  const currentVersion = TEAM_DOCUMENTS[type].version;
  if (version !== currentVersion) return { status: 'outdated', currentVersion };

  const key = acceptanceKey(discordId, type, version);
  await db.team_document_acceptances.createMany({ data: [key], skipDuplicates: true });
  const acceptance = await db.team_document_acceptances.findUniqueOrThrow({
    where: { discord_id_document_type_document_version: key },
  });
  return { status: 'accepted', acceptance };
}
