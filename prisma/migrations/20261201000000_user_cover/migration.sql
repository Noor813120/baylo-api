-- People's profile cover photo (1 Dec 2026). Owner-approved after the defense:
-- shops had a cover (Organization.bannerUrl), people only the green one.
--
-- ADDITIVE ONLY: one nullable column on User. Existing rows stay null and keep
-- the green cover with Chiggy.
ALTER TABLE "User" ADD COLUMN "coverUrl" TEXT;
