-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "hadTrial" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "UserIpLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "userAgent" TEXT,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserIpLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserIpLog_ip_createdAt_idx" ON "UserIpLog"("ip", "createdAt");

-- CreateIndex
CREATE INDEX "UserIpLog_userId_idx" ON "UserIpLog"("userId");

-- AddForeignKey
ALTER TABLE "UserIpLog" ADD CONSTRAINT "UserIpLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
