-- Review tags (1 Dec 2026). Owner-approved after the defense: the quick tags
-- ("On time", "Item as described", "Friendly", "Easy to talk to") picked with
-- the stars were folded into the comment text. Now they are their own field,
-- so a profile can count them.
--
-- ADDITIVE ONLY: one text array on Review, empty by default. Existing reviews
-- get an empty list.
ALTER TABLE "Review" ADD COLUMN "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
