-- Why a moderator or tripsitter banned a guest network, shown in /webchat bans.
ALTER TABLE "webchat_bans" ADD COLUMN "reason" TEXT;
