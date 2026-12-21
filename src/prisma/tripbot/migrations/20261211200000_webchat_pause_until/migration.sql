-- When a timed webchat pause ends by itself. Null keeps a pause until someone resumes webchat.
ALTER TABLE "webchat_controls" ADD COLUMN "paused_until" TIMESTAMPTZ(6);
