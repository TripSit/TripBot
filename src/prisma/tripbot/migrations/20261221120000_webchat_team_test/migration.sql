-- The team member who sent a guest request from the website's /team/webchat test page. Null for real guests.
ALTER TABLE "webchat_sessions" ADD COLUMN "test_by" TEXT;
