-- 0010: Fold Group Spaces into normal Group Chats.
-- conversationParticipant becomes the single membership source for group chats.
-- groupSpace remains the one-to-one metadata/settings row for every group.

ALTER TABLE "unitedchat_conversationParticipant" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'member';

-- Existing Space conversations become ordinary group conversations.
UPDATE "unitedchat_conversation" SET "kind" = 'group' WHERE "kind" = 'space';

-- Legacy group chats had no metadata row; create one and assign an immutable
-- Group ID. Prefer the original creator as owner, otherwise the first member.
INSERT INTO "unitedchat_groupSpace" (
  "groupId",
  "conversationId",
  "ownerUserId",
  "displayName",
  "description",
  "avatarFileId",
  "coverFileId",
  "theme",
  "status",
  "requireOwnerApproval",
  "allowMemberChat",
  "createdAt",
  "updatedAt"
)
SELECT
  'grp-' || lower(hex(randomblob(16))),
  c."id",
  owner."id",
  COALESCE(NULLIF(TRIM(c."title"), ''), 'Nhóm'),
  NULL,
  NULL,
  NULL,
  'default',
  'active',
  1,
  1,
  c."createdAt",
  c."updatedAt"
FROM "unitedchat_conversation" AS c
JOIN "unitedchat_user" AS owner ON owner."id" = COALESCE(
  (SELECT u."id" FROM "unitedchat_user" AS u WHERE u."id" = c."createdByUserId"),
  (
    SELECT p."userId"
      FROM "unitedchat_conversationParticipant" AS p
      JOIN "unitedchat_user" AS pu ON pu."id" = p."userId"
     WHERE p."conversationId" = c."id"
     ORDER BY p."joinedAt" ASC, p."userId" ASC
     LIMIT 1
  )
)
WHERE c."kind" = 'group'
  AND NOT EXISTS (
    SELECT 1 FROM "unitedchat_groupSpace" AS g WHERE g."conversationId" = c."id"
  );

-- Carry active Space membership and roles into the canonical participant table.
INSERT INTO "unitedchat_conversationParticipant" (
  "conversationId",
  "userId",
  "role",
  "lastReadAt",
  "joinedAt"
)
SELECT
  g."conversationId",
  m."userId",
  CASE
    WHEN g."ownerUserId" = m."userId" THEN 'owner'
    WHEN m."role" = 'admin' THEN 'admin'
    ELSE 'member'
  END,
  m."lastReadAt",
  COALESCE(m."joinedAt", g."createdAt")
FROM "unitedchat_groupSpace" AS g
JOIN "unitedchat_groupSpaceMember" AS m ON m."groupId" = g."groupId"
WHERE g."status" IN ('active', 'suspended')
  AND m."status" = 'active'
ON CONFLICT("conversationId", "userId") DO UPDATE SET
  "role" = excluded."role",
  "lastReadAt" = COALESCE(excluded."lastReadAt", "lastReadAt"),
  "joinedAt" = MIN("joinedAt", excluded."joinedAt");

-- The metadata owner must always be an active participant with the owner role.
INSERT OR IGNORE INTO "unitedchat_conversationParticipant" (
  "conversationId",
  "userId",
  "role",
  "lastReadAt",
  "joinedAt"
)
SELECT
  g."conversationId",
  g."ownerUserId",
  'owner',
  NULL,
  g."createdAt"
FROM "unitedchat_groupSpace" AS g
WHERE g."status" IN ('active', 'suspended');

UPDATE "unitedchat_conversationParticipant"
SET "role" = 'owner'
WHERE EXISTS (
  SELECT 1
    FROM "unitedchat_groupSpace" AS g
   WHERE g."conversationId" = "unitedchat_conversationParticipant"."conversationId"
     AND g."ownerUserId" = "unitedchat_conversationParticipant"."userId"
     AND g."status" IN ('active', 'suspended')
);

-- Retired/deleted Spaces are not accessible or joinable after the merge.
DELETE FROM "unitedchat_conversationParticipant"
WHERE "conversationId" IN (
  SELECT "conversationId" FROM "unitedchat_groupSpace" WHERE "status" = 'deleted'
);

-- Collapse the two legacy creation switches conservatively: if either was
-- disabled, the unified group-creation setting starts disabled.
UPDATE "unitedchat_setting"
SET
  "value" = '0',
  "updatedAt" = COALESCE(
    (SELECT "updatedAt" FROM "unitedchat_setting" WHERE "key" = 'group_space_creation_enabled'),
    "updatedAt"
  )
WHERE "key" = 'allow_group_creation'
  AND EXISTS (
    SELECT 1
      FROM "unitedchat_setting"
     WHERE "key" = 'group_space_creation_enabled' AND "value" = '0'
  );

INSERT INTO "unitedchat_setting" ("key", "value", "updatedAt")
SELECT
  'allow_group_creation',
  '0',
  COALESCE(
    (SELECT "updatedAt" FROM "unitedchat_setting" WHERE "key" = 'group_space_creation_enabled'),
    CURRENT_TIMESTAMP
  )
WHERE EXISTS (
  SELECT 1
    FROM "unitedchat_setting"
   WHERE "key" = 'group_space_creation_enabled' AND "value" = '0'
)
  AND NOT EXISTS (
    SELECT 1 FROM "unitedchat_setting" WHERE "key" = 'allow_group_creation'
  );
