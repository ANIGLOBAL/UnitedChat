-- 0007: ChatSpace Group Spaces (PROJECT_SPEC_2.md §15).
-- ChatSpace reuses the shared ChatIndex backend: each Group Space maps to a
-- conversation row (kind='space') whose id drives the ConversationRoomDO room,
-- reusing the sealed conversation-key envelope. D1 holds Group Space
-- metadata, membership, and join requests. B2/files stay untouched.

CREATE TABLE IF NOT EXISTS "unitedchat_groupSpace" (
  "groupId" TEXT PRIMARY KEY NOT NULL,
  "conversationId" TEXT NOT NULL UNIQUE REFERENCES "unitedchat_conversation" ("id") ON DELETE CASCADE,
  "ownerUserId" TEXT NOT NULL REFERENCES "unitedchat_user" ("id") ON DELETE CASCADE,
  "displayName" TEXT NOT NULL,
  "description" TEXT,
  "avatarFileId" TEXT,
  "coverFileId" TEXT,
  "theme" TEXT NOT NULL DEFAULT 'default',
  "status" TEXT NOT NULL DEFAULT 'active',
  "requireOwnerApproval" INTEGER NOT NULL DEFAULT 1,
  "createdAt" DATE NOT NULL,
  "updatedAt" DATE NOT NULL
);

CREATE INDEX IF NOT EXISTS "unitedchat_groupSpace_owner_idx" ON "unitedchat_groupSpace" ("ownerUserId");
CREATE INDEX IF NOT EXISTS "unitedchat_groupSpace_status_idx" ON "unitedchat_groupSpace" ("status");

CREATE TABLE IF NOT EXISTS "unitedchat_groupSpaceMember" (
  "groupId" TEXT NOT NULL REFERENCES "unitedchat_groupSpace" ("groupId") ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "unitedchat_user" ("id") ON DELETE CASCADE,
  "role" TEXT NOT NULL DEFAULT 'member',
  "status" TEXT NOT NULL DEFAULT 'active',
  "lastReadAt" DATE,
  "joinedAt" DATE NOT NULL,
  PRIMARY KEY ("groupId", "userId")
);

CREATE INDEX IF NOT EXISTS "unitedchat_groupSpaceMember_userId_idx" ON "unitedchat_groupSpaceMember" ("userId");

CREATE TABLE IF NOT EXISTS "unitedchat_groupSpaceJoinRequest" (
  "requestId" TEXT PRIMARY KEY NOT NULL,
  "groupId" TEXT NOT NULL REFERENCES "unitedchat_groupSpace" ("groupId") ON DELETE CASCADE,
  "applicantUserId" TEXT NOT NULL REFERENCES "unitedchat_user" ("id") ON DELETE CASCADE,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "createdAt" DATE NOT NULL,
  "processedAt" DATE,
  "processedByUserId" TEXT
);

CREATE INDEX IF NOT EXISTS "unitedchat_groupSpaceJoinRequest_group_idx"
  ON "unitedchat_groupSpaceJoinRequest" ("groupId");
CREATE INDEX IF NOT EXISTS "unitedchat_groupSpaceJoinRequest_applicant_idx"
  ON "unitedchat_groupSpaceJoinRequest" ("applicantUserId");

-- Duplicate pending requests per (group, applicant) are impossible.
CREATE UNIQUE INDEX IF NOT EXISTS "unitedchat_groupSpaceJoinRequest_pending_unique"
  ON "unitedchat_groupSpaceJoinRequest" ("groupId", "applicantUserId")
  WHERE "status" = 'pending';
