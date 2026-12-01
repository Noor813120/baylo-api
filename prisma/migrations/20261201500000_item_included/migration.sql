-- Listing checklist (1 Dec 2026). Owner-approved after the defense: the owner
-- ticks what comes with the item ("Charger", "Box") when posting, the listing
-- shows it, and both traders tick it off on the swap-code screen.
--
-- ADDITIVE ONLY: one text array on Item, empty by default. Existing listings
-- get an empty list and keep the two general checks.
ALTER TABLE "Item" ADD COLUMN "included" TEXT[] DEFAULT ARRAY[]::TEXT[];
