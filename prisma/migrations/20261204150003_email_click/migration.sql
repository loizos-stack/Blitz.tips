-- CreateTable
CREATE TABLE "EmailClick" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "url" TEXT NOT NULL,
    "campaign" TEXT NOT NULL,
    "automated" BOOLEAN NOT NULL DEFAULT false,
    "clickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailClick_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailClick_campaign_clickedAt_idx" ON "EmailClick"("campaign", "clickedAt");

-- CreateIndex
CREATE INDEX "EmailClick_clickedAt_idx" ON "EmailClick"("clickedAt");
