CREATE TABLE IF NOT EXISTS "unitedchat_meeting" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "conversationId" TEXT NOT NULL REFERENCES "unitedchat_conversation" ("id") ON DELETE CASCADE,
  "provider" TEXT NOT NULL DEFAULT 'jitsi',
  "roomId" TEXT NOT NULL UNIQUE,
  "roomPassword" TEXT NOT NULL,
  "hostUserId" TEXT REFERENCES "unitedchat_user" ("id") ON DELETE SET NULL,
  "maxParticipants" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "createdByUserId" TEXT NOT NULL,
  "createdAt" DATE NOT NULL,
  "updatedAt" DATE NOT NULL,
  "endedAt" DATE,
  "endReason" TEXT
);

CREATE INDEX IF NOT EXISTS "unitedchat_meeting_conversationId_idx"
  ON "unitedchat_meeting" ("conversationId", "status");

CREATE UNIQUE INDEX IF NOT EXISTS "unitedchat_meeting_one_active_idx"
  ON "unitedchat_meeting" ("conversationId")
  WHERE "status" = 'active';

CREATE TABLE IF NOT EXISTS "unitedchat_meetingParticipant" (
  "meetingId" TEXT NOT NULL REFERENCES "unitedchat_meeting" ("id") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "unitedchat_user" ("id") ON DELETE CASCADE,
  "role" TEXT NOT NULL DEFAULT 'participant',
  "status" TEXT NOT NULL DEFAULT 'joined',
  "connectionId" TEXT NOT NULL,
  "jitsiId" TEXT,
  "audioMuted" INTEGER NOT NULL DEFAULT 1,
  "videoMuted" INTEGER NOT NULL DEFAULT 1,
  "screenSharing" INTEGER NOT NULL DEFAULT 0,
  "joinedAt" DATE NOT NULL,
  "lastSeenAt" DATE NOT NULL,
  "leftAt" DATE,
  "removedByUserId" TEXT,
  PRIMARY KEY ("meetingId", "userId")
);

CREATE INDEX IF NOT EXISTS "unitedchat_meetingParticipant_status_idx"
  ON "unitedchat_meetingParticipant" ("meetingId", "status");
