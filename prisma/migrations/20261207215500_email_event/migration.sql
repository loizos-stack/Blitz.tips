-- What Resend reports about an email after we hand it over: delivered, opened,
-- clicked, bounced, complained. None of it is retrievable retroactively, so
-- the table starts empty and fills from the moment the webhook is live.
CREATE TABLE "EmailEvent" (
    "id" TEXT NOT NULL,
    "svixId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "resendEmailId" TEXT,
    "subject" TEXT,
    "bounceType" TEXT,
    "detail" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailEvent_pkey" PRIMARY KEY ("id")
);

-- Resend retries a webhook it could not deliver, so the same event arrives
-- again. This is what makes a retry a no-op instead of a double count.
CREATE UNIQUE INDEX "EmailEvent_svixId_key" ON "EmailEvent"("svixId");

CREATE INDEX "EmailEvent_email_type_idx" ON "EmailEvent"("email", "type");
CREATE INDEX "EmailEvent_type_occurredAt_idx" ON "EmailEvent"("type", "occurredAt");
CREATE INDEX "EmailEvent_occurredAt_idx" ON "EmailEvent"("occurredAt");
