import type { AppEnv } from "./env";

/**
 * Canonical conversation access for WebSocket upgrades and shared checks.
 * DMs need participant membership only. Group chats additionally require live
 * group metadata (active or suspended), so deleted/missing groups and orphaned
 * participant rows cannot authorize a room.
 */
export async function isParticipantDb(
  env: AppEnv,
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS ok
       FROM "unitedchat_conversation" AS c
       JOIN "unitedchat_conversationParticipant" AS p
         ON p."conversationId" = c."id" AND p."userId" = ?
       LEFT JOIN "unitedchat_groupSpace" AS g ON g."conversationId" = c."id"
      WHERE c."id" = ?
        AND (
          c."kind" = 'dm'
          OR (
            c."kind" = 'group'
            AND g."groupId" IS NOT NULL
            AND g."status" IN ('active', 'suspended')
          )
        )
      LIMIT 1`,
  )
    .bind(userId, conversationId)
    .first<{ ok: number }>();
  return row !== null;
}
