import requireGuildId from '../utils/requireGuildId';

/** Whether the website's combo chart feedback form (/combo/feedback) is open. It is until someone turns it off. */
export async function comboFeedbackEnabled(): Promise<boolean> {
  const guild = await db.discord_guilds.findUnique({ where: { id: requireGuildId() } });
  return guild?.combo_feedback_enabled ?? true;
}

export async function setComboFeedbackEnabled(enabled: boolean): Promise<void> {
  const id = requireGuildId();
  await db.discord_guilds.upsert({
    where: { id },
    create: { id, combo_feedback_enabled: enabled },
    update: { combo_feedback_enabled: enabled },
  });
}
