CREATE TABLE "NotificationPushSetting" (
    "type" "NotificationType" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "resumedAfter" TIMESTAMPTZ(3),
    CONSTRAINT "NotificationPushSetting_pkey" PRIMARY KEY ("type")
);

INSERT INTO "NotificationPushSetting" ("type")
VALUES ('LIST_OPENED'), ('PRIORITY_REMINDER'), ('WAITLIST_PROMOTED'),
       ('SESSION_CANCELLED'), ('MURAL_OPENED');
