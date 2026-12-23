import { Prisma, user_action_type } from '@db/tripbot';

const pageSize = 25;
const identity = { select: { discord_id: true, username: true } };

const logFields = {
  id: true,
  type: true,
  target_discord_id: true,
  description: true,
  internal_note: true,
  created_at: true,
  expires_at: true,
  repealed_at: true,
  users_user_actions_user_idTousers: identity,
  users_user_actions_created_byTousers: identity,
  users_user_actions_repealed_byTousers: identity,
} satisfies Prisma.user_actionsSelect;

export async function listModerationActions(guildId: string, type: user_action_type | undefined, page: number) {
  const rows = await db.user_actions.findMany({
    where: { guild_id: guildId, type },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    skip: page * pageSize,
    take: pageSize + 1,
    select: logFields,
  });
  return {
    actions: rows.slice(0, pageSize).map(({
      target_discord_id: targetId,
      users_user_actions_user_idTousers: member,
      users_user_actions_created_byTousers: createdBy,
      users_user_actions_repealed_byTousers: repealedBy,
      ...action
    }) => ({
      ...action,
      // The user record can be gone while the action still names the Discord account.
      member: { discord_id: member?.discord_id ?? targetId, username: member?.username ?? null },
      created_by: createdBy,
      repealed_by: repealedBy,
    })),
    hasMore: rows.length > pageSize,
  };
}

export default listModerationActions;
