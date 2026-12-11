-- When a volunteer last asked for a guest's attention. The guest's page plays a sound and flashes its tab.
ALTER TABLE "webchat_sessions" ADD COLUMN "attention_at" TIMESTAMPTZ(6);
