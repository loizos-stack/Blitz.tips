-- Records that the sweep asked TheSportsDB for a crest and got nothing, so the
-- next run skips the name instead of paying for the same miss again.
--
-- Nullable and unbackfilled on purpose: every existing row reads as "not asked
-- yet", which is true, and the first sweep after this settles them.
ALTER TABLE "Team" ADD COLUMN "crestCheckedAt" TIMESTAMP(3);

-- The sweep's hot question is "which names for this sport still need asking",
-- i.e. no crest and never asked.
CREATE INDEX "Team_sport_crestCheckedAt_idx" ON "Team"("sport", "crestCheckedAt");
