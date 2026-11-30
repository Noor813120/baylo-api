-- Counter-offers (1 Dec 2026). Owner-approved after the defense.
--
-- A counter is an ordinary offer in the other direction (the receiver offers
-- the listing they were asked for, for a different listing of the
-- proposer's), so every bracket, fee and consent rule is the existing one.
-- This column only links the counter to the offer it answers.
--
-- ADDITIVE ONLY: one nullable column on Trade, unique (an offer is countered
-- at most once), with a self foreign key that nulls itself on delete.
ALTER TABLE "Trade" ADD COLUMN "counterOfId" TEXT;
CREATE UNIQUE INDEX "Trade_counterOfId_key" ON "Trade"("counterOfId");
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_counterOfId_fkey" FOREIGN KEY ("counterOfId") REFERENCES "Trade"("id") ON DELETE SET NULL ON UPDATE CASCADE;
