-- The off switch for the website's combo chart feedback form, set with /team combo_feedback.
ALTER TABLE "discord_guilds" ADD COLUMN "combo_feedback_enabled" BOOLEAN NOT NULL DEFAULT true;
