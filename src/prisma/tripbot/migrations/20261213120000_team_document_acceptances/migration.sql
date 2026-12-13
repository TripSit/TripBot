-- Which version of the Team Agreement and Team Terms of Service each team member accepted, and when.
-- The unique index makes repeated or concurrent acceptances of one version a no-op (INSERT ... ON CONFLICT DO NOTHING).
CREATE TYPE "team_document_type" AS ENUM ('AGREEMENT', 'TERMS');

CREATE TABLE "team_document_acceptances" (
    "id" UUID NOT NULL,
    "discord_id" TEXT NOT NULL,
    "document_type" "team_document_type" NOT NULL,
    "document_version" TEXT NOT NULL,
    "accepted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_document_acceptances_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "team_document_acceptances_discord_id_document_type_document_key" ON "team_document_acceptances"("discord_id", "document_type", "document_version");
