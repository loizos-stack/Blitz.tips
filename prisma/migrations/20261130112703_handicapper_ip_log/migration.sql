-- CreateTable
CREATE TABLE "HandicapperIpLog" (
    "id" TEXT NOT NULL,
    "handicapperId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "userAgent" TEXT,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HandicapperIpLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HandicapperIpLog_ip_createdAt_idx" ON "HandicapperIpLog"("ip", "createdAt");

-- CreateIndex
CREATE INDEX "HandicapperIpLog_handicapperId_idx" ON "HandicapperIpLog"("handicapperId");

-- AddForeignKey
ALTER TABLE "HandicapperIpLog" ADD CONSTRAINT "HandicapperIpLog_handicapperId_fkey" FOREIGN KEY ("handicapperId") REFERENCES "HandicapperProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
