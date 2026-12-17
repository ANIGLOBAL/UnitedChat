import type { AppEnv } from "./env";
import {
  memberShape,
  normalizeRole,
  type GroupMembership,
  type GroupRole,
  type GroupRow,
} from "./group.server";

export type ConversationActor = {
  id: string;
  username?: string;
  name?: string;
  image?: string | null;
};

type AccessRow = {
  kind: string;
  title: string | null;
  role: string;
  lastReadAt: string | null;
  joinedAt: string;
  groupId: string | null;
  ownerUserId: string | null;
  displayName: string | null;
  description: string | null;
  avatarFileId: string | null;
  coverFileId: string | null;
  theme: string | null;
  groupStatus: string | null;
  requireOwnerApproval: number | null;
  allowMemberChat: number | null;
  groupCreatedAt: string | null;
  groupUpdatedAt: string | null;
};

export type ConversationAccess = {
  id: string;
  kind: "dm" | "group";
  participant: GroupMembership;
  group: GroupRow | null;
};

type RoomAttachment = {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "file";
  size: number;
} | null;

interface RoomStub {
  history(
    conversationId: string,
    afterSeq: number,
    limit: number,
    viewerId?: string,
  ): Promise<
    Array<{
      seq: number;
      id: string;
      senderId: string;
      body: string;
      attachment: RoomAttachment;
      sentAt: string;
      deletedForEveryone: boolean;
    }>
  >;
  latest(
    conversationId: string,
    viewerId?: string,
  ): Promise<{
    id: string;
    senderId: string;
    body: string;
    attachment: RoomAttachment;
    sentAt: string;
    deletedForEveryone: boolean;
  } | null>;
  deleteMessage(
    conversationId: string,
    messageId: string,
    userId: string,
    scope: "me" | "everyone",
  ): Promise<{ ok: boolean; error?: string }>;
  append(
    conversationId: string,
    messageId: string,
    senderId: string,
    body: string,
    sentAt: string,
    senderName?: string,
    senderUsername?: string,
    attachment?: RoomAttachment,
  ): Promise<{ seq: number; body: string; attachment: RoomAttachment }>;
}

function stubFor(env: AppEnv, conversationId: string): RoomStub {
  return env.CONVERSATION_ROOM.get(
    env.CONVERSATION_ROOM.idFromName(conversationId),
  ) as unknown as RoomStub;
}

export async function getConversationAccess(
  env: AppEnv,
  conversationId: string,
  userId: string,
): Promise<ConversationAccess | null> {
  const row = await env.DB.prepare(
    `SELECT c."kind", c."title", p."role", p."lastReadAt", p."joinedAt",
            g."groupId", g."ownerUserId", g."displayName", g."description",
            g."avatarFileId", g."coverFileId", g."theme",
            g."status" AS groupStatus, g."requireOwnerApproval", g."allowMemberChat",
            g."createdAt" AS groupCreatedAt, g."updatedAt" AS groupUpdatedAt
       FROM "unitedchat_conversation" AS c
       JOIN "unitedchat_conversationParticipant" AS p
         ON p."conversationId" = c."id" AND p."userId" = ?
       LEFT JOIN "unitedchat_groupSpace" AS g ON g."conversationId" = c."id"
      WHERE c."id" = ?
      LIMIT 1`,
  )
    .bind(userId, conversationId)
    .first<AccessRow>();
  if (!row) return null;

  const participant: GroupMembership = {
    role: normalizeRole(row.role),
    lastReadAt: row.lastReadAt ?? null,
    joinedAt: row.joinedAt,
  };

  if (row.kind === "group") {
    if (
      !row.groupId ||
      !row.ownerUserId ||
      (row.groupStatus !== "active" && row.groupStatus !== "suspended")
    ) {
      return null;
    }
    const group: GroupRow = {
      groupId: row.groupId,
      conversationId,
      ownerUserId: row.ownerUserId,
      displayName: row.displayName ?? row.title ?? "Nhóm",
      description: row.description ?? null,
      avatarFileId: row.avatarFileId ?? null,
      coverFileId: row.coverFileId ?? null,
      theme: row.theme ?? "default",
      status: row.groupStatus,
      requireOwnerApproval: Number(row.requireOwnerApproval ?? 0),
      allowMemberChat: Number(row.allowMemberChat ?? 1),
      createdAt: row.groupCreatedAt ?? "",
      updatedAt: row.groupUpdatedAt ?? "",
    };
    return { id: conversationId, kind: "group", participant, group };
  }

  if (row.kind === "dm") {
    return { id: conversationId, kind: "dm", participant, group: null };
  }
  return null;
}

export async function listParticipants(env: AppEnv, conversationId: string) {
  const rows = await env.DB.prepare(
    `SELECT p."userId" AS id, p."role", u."username", u."name", u."image"
       FROM "unitedchat_conversationParticipant" AS p
       JOIN "unitedchat_user" AS u ON u."id" = p."userId"
      WHERE p."conversationId" = ?
      ORDER BY CASE p."role" WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
               p."joinedAt" ASC`,
  )
    .bind(conversationId)
    .all<{
      id: string;
      role: string;
      username: string;
      name: string;
      image: string | null;
    }>();
  return rows.results.map((row) => ({
    ...row,
    role: normalizeRole(row.role),
  }));
}

function clientGroup(access: ConversationAccess) {
  if (!access.group) return null;
  return memberShape(access.group, access.participant);
}

export async function handleConversation(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
): Promise<Response> {
  if (!conversationId) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  const access = await getConversationAccess(env, conversationId, actor.id);
  if (!access) return Response.json({ error: "Not found." }, { status: 404 });

  const stub = stubFor(env, conversationId);

  if (request.method === "GET") {
    const url = new URL(request.url);
    const afterSeq = Number(url.searchParams.get("after") ?? "0") || 0;
    const limit = Math.min(Number(url.searchParams.get("limit") ?? "80") || 80, 200);

    const history =
      afterSeq === 0
        ? (await stub.history(conversationId, 0, 2147483647, actor.id)).slice(-limit)
        : await stub.history(conversationId, afterSeq, limit, actor.id);

    const senderIds = [...new Set(history.map((message) => message.senderId))];
    const senders: Record<string, { name: string; username: string }> = {};
    if (senderIds.length > 0) {
      const placeholders = senderIds.map(() => "?").join(",");
      const rows = await env.DB.prepare(
        `SELECT "id", "username", "name" FROM "unitedchat_user" WHERE "id" IN (${placeholders})`,
      )
        .bind(...senderIds)
        .all<{ id: string; username: string; name: string }>();
      for (const row of rows.results) {
        senders[row.id] = { name: row.name, username: row.username };
      }
    }

    return Response.json({
      id: conversationId,
      kind: access.kind,
      title: access.group ? access.group.displayName : null,
      participants: await listParticipants(env, conversationId),
      group: clientGroup(access),
      messages: history.map((message) => ({
        seq: message.seq,
        id: message.id,
        senderId: message.senderId,
        senderName: senders[message.senderId]?.name ?? "?",
        senderUsername: senders[message.senderId]?.username ?? "",
        body: message.body,
        attachment: message.attachment,
        sentAt: message.sentAt,
        deletedForEveryone: message.deletedForEveryone,
        mine: message.senderId === actor.id,
      })),
    });
  }

  if (request.method === "POST") {
    if (access.kind === "group" && access.group) {
      if (access.group.status === "suspended") {
        return Response.json(
          { error: "Nhóm đang bị tạm ngưng.", status: "suspended" },
          { status: 423 },
        );
      }
      if (
        access.group.allowMemberChat === 0 &&
        access.participant.role === "member"
      ) {
        return Response.json(
          {
            error:
              "Chủ nhóm chỉ cho phép Admin và Owner nhắn tin trong nhóm này.",
            status: 403,
          },
          { status: 403 },
        );
      }
    }

    let payload: unknown = null;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ error: "Invalid data." }, { status: 400 });
    }
    const body = (payload as { body?: unknown } | null)?.body;
    const attachmentId = (payload as { attachmentId?: unknown } | null)?.attachmentId;
    const hasAttachment =
      typeof attachmentId === "string" && attachmentId.length > 0;
    const text = typeof body === "string" ? body.trim() : "";

    if (!text && !hasAttachment) {
      return Response.json(
        { error: "Message required (1-4000 chars)." },
        { status: 400 },
      );
    }
    if (text.length > 4000) {
      return Response.json(
        { error: "Message required (1-4000 chars)." },
        { status: 400 },
      );
    }

    let attachment: {
      id: string;
      name: string;
      mimeType: string;
      kind: "image" | "file";
      size: number;
    } | null = null;

    if (hasAttachment) {
      const fileRow = await env.DB.prepare(
        'SELECT "id","ownerId","name","mimeType","kind","size","status" FROM "unitedchat_file" WHERE "id" = ? LIMIT 1',
      )
        .bind(String(attachmentId))
        .first<{
          id: string;
          ownerId: string;
          name: string;
          mimeType: string;
          kind: string;
          size: number;
          status: string;
        }>();
      if (
        !fileRow ||
        fileRow.ownerId !== actor.id ||
        fileRow.status !== "active"
      ) {
        return Response.json({ error: "File not available." }, { status: 403 });
      }
      attachment = {
        id: fileRow.id,
        name: fileRow.name,
        mimeType: fileRow.mimeType,
        kind: fileRow.kind === "image" ? "image" : "file",
        size: Number(fileRow.size ?? 0),
      };
    }

    const messageId = crypto.randomUUID();
    const sentAt = new Date().toISOString().replace("T", " ").slice(0, 19);
    const result = await stub
      .append(
        conversationId,
        messageId,
        actor.id,
        text,
        sentAt,
        actor.name ?? "",
        actor.username ?? "",
        attachment,
      )
      .catch((error: unknown) => {
        console.error("conversation append failed:", error);
        return null;
      });
    if (!result) {
      return Response.json({ error: "Can't send message." }, { status: 500 });
    }

    const updates = [
      env.DB.prepare(
        'UPDATE "unitedchat_conversation" SET "updatedAt" = ? WHERE "id" = ?',
      ).bind(sentAt, conversationId),
    ];
    if (access.group) {
      updates.push(
        env.DB.prepare(
          'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
        ).bind(sentAt, access.group.groupId),
      );
    }
    if (hasAttachment) {
      updates.push(
        env.DB.prepare(
          'INSERT OR IGNORE INTO "unitedchat_fileShare" ("fileId","conversationId") VALUES (?, ?)',
        ).bind(String(attachmentId), conversationId),
      );
    }
    await env.DB.batch(updates);

    return Response.json({
      message: {
        seq: result.seq,
        id: messageId,
        senderId: actor.id,
        senderName: actor.name ?? "",
        senderUsername: actor.username ?? "",
        body: result.body,
        attachment: result.attachment,
        sentAt,
        mine: true,
      },
    });
  }

  if (request.method === "PUT") {
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    await env.DB.prepare(
      'UPDATE "unitedchat_conversationParticipant" SET "lastReadAt" = ? WHERE "conversationId" = ? AND "userId" = ?',
    )
      .bind(now, conversationId, actor.id)
      .run();
    return Response.json({ ok: true, lastReadAt: now });
  }

  if (request.method === "DELETE") {
    if (access.kind !== "group" || !access.group) {
      return Response.json(
        { error: "Chỉ có thể rời nhóm, không thể rời tin nhắn cá nhân." },
        { status: 400 },
      );
    }
    if (access.group.ownerUserId === actor.id) {
      return Response.json(
        { error: "Owner hãy chuyển quyền hoặc xoá nhóm trước khi rời." },
        { status: 400 },
      );
    }
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);
    await env.DB.batch([
      env.DB.prepare(
        'DELETE FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ? AND "userId" = ?',
      ).bind(conversationId, actor.id),
      env.DB.prepare(
        'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
      ).bind(now, access.group.groupId),
    ]);
    const remaining = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ?',
    )
      .bind(conversationId)
      .first<{ n: number }>();
    return Response.json({ ok: true, deleted: Number(remaining?.n ?? 0) === 0 });
  }

  return Response.json({ error: "Method not allowed." }, { status: 405 });
}

export async function deleteConversationMessage(
  request: Request,
  env: AppEnv,
  conversationId: string,
  messageId: string,
  actor: ConversationActor,
): Promise<Response> {
  if (request.method !== "DELETE") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }
  if (!conversationId || !messageId) {
    return Response.json({ error: "Không tìm thấy tin nhắn." }, { status: 404 });
  }
  const access = await getConversationAccess(env, conversationId, actor.id);
  if (!access) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  const scope = new URL(request.url).searchParams.get("scope");
  if (scope !== "me" && scope !== "everyone") {
    return Response.json(
      { error: "scope phải là me hoặc everyone." },
      { status: 400 },
    );
  }

  const result = await stubFor(env, conversationId).deleteMessage(
    conversationId,
    messageId,
    actor.id,
    scope,
  );
  if (!result.ok) {
    return Response.json(
      { error: result.error ?? "Không xóa được tin nhắn." },
      { status: result.error?.includes("người gửi") ? 403 : 404 },
    );
  }
  return Response.json({ ok: true, messageId, scope });
}
