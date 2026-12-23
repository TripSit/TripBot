-- Team mediation (/team mediation, docs/mediation.md): cases, participants, versioned statements, evidence
-- references, mediation records, versioned documents with per-version responses, private mediator notes, an audit
-- trail and follow-up reminders. Purely additive: no existing table changes.
-- CreateEnum
CREATE TYPE "mediation_status" AS ENUM ('DRAFT', 'AWAITING_MEDIATOR_REVIEW', 'AWAITING_REPORTER_INFORMATION', 'AWAITING_RESPONDENT', 'READY_FOR_MEDIATION', 'IN_MEDIATION', 'PAUSED', 'PROPOSING_RESOLUTION', 'AWAITING_RESOLUTION_RESPONSES', 'ESCALATED', 'CLOSED');

-- CreateEnum
CREATE TYPE "mediation_outcome" AS ENUM ('RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED', 'WITHDRAWN', 'DECLINED', 'ESCALATED');

-- CreateEnum
CREATE TYPE "mediation_role" AS ENUM ('REPORTER', 'RESPONDENT');

-- CreateEnum
CREATE TYPE "mediation_participation" AS ENUM ('PENDING', 'INVITED', 'ACCEPTED', 'SUBMITTED', 'DECLINED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "mediation_evidence_kind" AS ENUM ('TEXT', 'LINK', 'FILE');

-- CreateEnum
CREATE TYPE "mediation_item_type" AS ENUM ('AGREED_FACT', 'DISPUTED_CLAIM', 'RESOLVED_CONCERN', 'UNRESOLVED_CONCERN', 'COMMITMENT');

-- CreateEnum
CREATE TYPE "mediation_document_kind" AS ENUM ('INVITATION', 'OVERVIEW', 'RESOLUTION');

-- CreateEnum
CREATE TYPE "mediation_document_status" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED', 'FINAL');

-- CreateEnum
CREATE TYPE "mediation_response" AS ENUM ('AGREE', 'CHANGES', 'DISAGREE');

-- CreateEnum
CREATE TYPE "mediation_follow_up_status" AS ENUM ('SCHEDULED', 'NOTIFIED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "mediation_follow_up_outcome" AS ENUM ('FULFILLED', 'MORE_DISCUSSION', 'RESCHEDULED', 'NO_ACTION');

-- CreateTable
CREATE TABLE "mediation_cases" (
    "id" UUID NOT NULL,
    "case_number" SERIAL NOT NULL,
    "guild_id" TEXT NOT NULL,
    "status" "mediation_status" NOT NULL DEFAULT 'DRAFT',
    "paused_from" "mediation_status",
    "outcome" "mediation_outcome",
    "outcome_reason" TEXT,
    "reporter_id" TEXT,
    "draft_key" TEXT,
    "mediator_id" TEXT,
    "co_mediator_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "channel_id" TEXT,
    "info_request" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMPTZ(6),
    "approved_at" TIMESTAMPTZ(6),
    "mediation_started_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "content_purged_at" TIMESTAMPTZ(6),

    CONSTRAINT "mediation_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_participants" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "discord_id" TEXT,
    "role" "mediation_role" NOT NULL,
    "status" "mediation_participation" NOT NULL DEFAULT 'PENDING',
    "channel_id" TEXT,
    "message_id" TEXT,
    "invited_at" TIMESTAMPTZ(6),
    "responded_at" TIMESTAMPTZ(6),
    "submitted_at" TIMESTAMPTZ(6),
    "withdrawn_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_statements" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "account" TEXT,
    "impact" TEXT,
    "corrections" TEXT,
    "context" TEXT,
    "concerns" TEXT,
    "desired_resolution" TEXT,
    "confirmed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_evidence" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "kind" "mediation_evidence_kind" NOT NULL,
    "description" TEXT NOT NULL,
    "text" TEXT,
    "link" TEXT,
    "channel_id" TEXT,
    "message_id" TEXT,
    "file_name" TEXT,
    "content_type" TEXT,
    "size_bytes" INTEGER,
    "removed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_items" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "type" "mediation_item_type" NOT NULL,
    "content" TEXT NOT NULL,
    "participant_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "position" INTEGER NOT NULL,
    "message_id" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(6),

    CONSTRAINT "mediation_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_item_acks" (
    "id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_item_acks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_documents" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "kind" "mediation_document_kind" NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "mediation_document_status" NOT NULL DEFAULT 'DRAFT',
    "content" JSONB NOT NULL,
    "changed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "message_id" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(6),
    "finalized_at" TIMESTAMPTZ(6),

    CONSTRAINT "mediation_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_responses" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "response" "mediation_response" NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_notes" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "author_id" TEXT,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_events" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "actor_id" TEXT,
    "type" TEXT NOT NULL,
    "from_status" "mediation_status",
    "to_status" "mediation_status",
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mediation_follow_ups" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "mediator_id" TEXT,
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "mediation_follow_up_status" NOT NULL DEFAULT 'SCHEDULED',
    "outcome" "mediation_follow_up_outcome",
    "notified_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mediation_follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mediation_cases_case_number_key" ON "mediation_cases"("case_number");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_cases_draft_key_key" ON "mediation_cases"("draft_key");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_cases_channel_id_key" ON "mediation_cases"("channel_id");

-- CreateIndex
CREATE INDEX "mediation_cases_guild_id_status_idx" ON "mediation_cases"("guild_id", "status");

-- CreateIndex
CREATE INDEX "mediation_cases_mediator_id_idx" ON "mediation_cases"("mediator_id");

-- CreateIndex
CREATE INDEX "mediation_cases_reporter_id_idx" ON "mediation_cases"("reporter_id");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_participants_channel_id_key" ON "mediation_participants"("channel_id");

-- CreateIndex
CREATE INDEX "mediation_participants_discord_id_idx" ON "mediation_participants"("discord_id");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_participants_case_id_discord_id_key" ON "mediation_participants"("case_id", "discord_id");

-- CreateIndex
CREATE INDEX "mediation_statements_case_id_idx" ON "mediation_statements"("case_id");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_statements_participant_id_version_key" ON "mediation_statements"("participant_id", "version");

-- CreateIndex
CREATE INDEX "mediation_evidence_case_id_idx" ON "mediation_evidence"("case_id");

-- CreateIndex
CREATE INDEX "mediation_evidence_participant_id_idx" ON "mediation_evidence"("participant_id");

-- CreateIndex
CREATE INDEX "mediation_items_case_id_idx" ON "mediation_items"("case_id");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_item_acks_item_id_participant_id_key" ON "mediation_item_acks"("item_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_documents_case_id_kind_version_key" ON "mediation_documents"("case_id", "kind", "version");

-- CreateIndex
CREATE INDEX "mediation_responses_case_id_idx" ON "mediation_responses"("case_id");

-- CreateIndex
CREATE UNIQUE INDEX "mediation_responses_document_id_participant_id_key" ON "mediation_responses"("document_id", "participant_id");

-- CreateIndex
CREATE INDEX "mediation_notes_case_id_idx" ON "mediation_notes"("case_id");

-- CreateIndex
CREATE INDEX "mediation_events_case_id_created_at_idx" ON "mediation_events"("case_id", "created_at");

-- CreateIndex
CREATE INDEX "mediation_follow_ups_status_due_at_idx" ON "mediation_follow_ups"("status", "due_at");

-- CreateIndex
CREATE INDEX "mediation_follow_ups_case_id_idx" ON "mediation_follow_ups"("case_id");

-- AddForeignKey
ALTER TABLE "mediation_participants" ADD CONSTRAINT "mediation_participants_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_statements" ADD CONSTRAINT "mediation_statements_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_statements" ADD CONSTRAINT "mediation_statements_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "mediation_participants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_evidence" ADD CONSTRAINT "mediation_evidence_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_evidence" ADD CONSTRAINT "mediation_evidence_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "mediation_participants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_items" ADD CONSTRAINT "mediation_items_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_item_acks" ADD CONSTRAINT "mediation_item_acks_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "mediation_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_item_acks" ADD CONSTRAINT "mediation_item_acks_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "mediation_participants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_documents" ADD CONSTRAINT "mediation_documents_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_responses" ADD CONSTRAINT "mediation_responses_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_responses" ADD CONSTRAINT "mediation_responses_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "mediation_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_responses" ADD CONSTRAINT "mediation_responses_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "mediation_participants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_notes" ADD CONSTRAINT "mediation_notes_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_events" ADD CONSTRAINT "mediation_events_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mediation_follow_ups" ADD CONSTRAINT "mediation_follow_ups_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "mediation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
