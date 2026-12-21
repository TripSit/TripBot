-- Who sent the first reply in a TripSit wait, for first-responder stats. Cleared after 90 days by the retention job,
-- and set to NULL if that user's data is deleted.
ALTER TABLE "user_tickets" ADD COLUMN "responded_by" UUID;

ALTER TABLE "user_tickets"
  ADD CONSTRAINT "usertickets_respondedby_foreign" FOREIGN KEY ("responded_by") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE NO ACTION;

CREATE INDEX "user_tickets_responded_by_responded_at_idx" ON "user_tickets"("responded_by", "responded_at");
