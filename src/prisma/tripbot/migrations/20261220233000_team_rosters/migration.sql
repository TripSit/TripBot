CREATE TABLE "team_rosters" (
    "guild_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "role_ids" TEXT[] NOT NULL,
    CONSTRAINT "team_rosters_pkey" PRIMARY KEY ("guild_id")
);
