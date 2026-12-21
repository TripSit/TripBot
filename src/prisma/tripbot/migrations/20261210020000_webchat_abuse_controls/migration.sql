ALTER TABLE "webchat_sessions" ADD COLUMN "network_key" TEXT;
CREATE TYPE "webchat_mode" AS ENUM ('OPEN', 'NEW_REQUESTS_PAUSED', 'ALL_PAUSED');
CREATE TABLE "webchat_controls" (
  "guild_id" TEXT NOT NULL,
  "mode" "webchat_mode" NOT NULL DEFAULT 'OPEN',
  "updated_by" TEXT,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "webchat_controls_pkey" PRIMARY KEY ("guild_id")
);
CREATE TABLE "webchat_bans" (
  "id" UUID NOT NULL,
  "guild_id" TEXT NOT NULL,
  "network_key" TEXT NOT NULL,
  "created_by" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webchat_bans_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "webchat_bans_guild_id_network_key_key" ON "webchat_bans"("guild_id", "network_key");
CREATE INDEX "webchat_bans_guild_id_created_at_idx" ON "webchat_bans"("guild_id", "created_at");
