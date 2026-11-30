-- Called-off reasons (1 Dec 2026). Owner-approved after the defense: an ended
-- trade only said "cancelled", never why ("Paul didn't show up").
--
-- ADDITIVE ONLY: two nullable columns on Trade. Existing trades stay null and
-- read as "called off" with no reason.
ALTER TABLE "Trade" ADD COLUMN "cancelReason" VARCHAR(32);
ALTER TABLE "Trade" ADD COLUMN "cancelledBySender" BOOLEAN;
