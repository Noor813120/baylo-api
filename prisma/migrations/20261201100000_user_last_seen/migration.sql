-- Online dots and "Active now" (1 Dec 2026). Owner-approved after the defense.
--
-- ADDITIVE ONLY: one nullable timestamp on User. Existing rows stay null and
-- read as "not seen recently" until their next request stamps it.
ALTER TABLE "User" ADD COLUMN "lastSeenAt" TIMESTAMP(3);
