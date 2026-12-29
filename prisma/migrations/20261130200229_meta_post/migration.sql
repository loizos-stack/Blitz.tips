-- CreateTable
CREATE TABLE "MetaPost" (
    "id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "asset" TEXT,
    "postId" TEXT,
    "ok" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "source" TEXT,
    "sentById" TEXT NOT NULL,
    "sentByEmail" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetaPost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MetaPost_createdAt_idx" ON "MetaPost"("createdAt");
