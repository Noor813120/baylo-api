-- Medicine-listing strikes (1 Dec 2026). Additive: a column with a default.
ALTER TABLE "User" ADD COLUMN "medicineFlags" INTEGER NOT NULL DEFAULT 0;
