CREATE TABLE "webchat_sessions" (
  "id" UUID NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "user_id" UUID NOT NULL,
  "ticket_id" UUID,
  "guild_id" TEXT NOT NULL,
  "display_name" TEXT,
  "started_at" TIMESTAMPTZ(6),
  "ready_at" TIMESTAMPTZ(6),
  "failed_at" TIMESTAMPTZ(6),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  CONSTRAINT "webchat_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "webchat_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "webchat_sessions_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "user_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "webchat_sessions_secret_hash_key" ON "webchat_sessions"("secret_hash");
CREATE UNIQUE INDEX "webchat_sessions_user_id_key" ON "webchat_sessions"("user_id");
CREATE UNIQUE INDEX "webchat_sessions_ticket_id_key" ON "webchat_sessions"("ticket_id");
CREATE INDEX "webchat_sessions_expires_at_idx" ON "webchat_sessions"("expires_at");
CREATE TABLE "webchat_requests" (
  "session_id" UUID NOT NULL,
  "request_id" UUID NOT NULL,
  "message_id" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webchat_requests_pkey" PRIMARY KEY ("session_id", "request_id"),
  CONSTRAINT "webchat_requests_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "webchat_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);