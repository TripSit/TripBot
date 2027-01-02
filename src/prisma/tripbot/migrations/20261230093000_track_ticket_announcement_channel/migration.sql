-- Store the staff coordination channel alongside first_message_id so retention and /privacy delete can remove
-- Discord-member intake announcements even if the guild later changes its configured meta channel.
ALTER TABLE "user_tickets" ADD COLUMN "first_message_channel_id" TEXT;
