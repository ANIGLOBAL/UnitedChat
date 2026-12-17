import { getSession } from "../lib/auth.server";
import {
  createGroup,
  memberShape,
  normalizeRole,
  type GroupRow,
} from "../lib/group.server";
import type { AppEnv } from "../lib/env";
import { envContext } from "../lib/env-context";
import type { Route } from "./+types/api.conversations";

/**
 * Deterministic DM id: two users always share one conversation row.
 */
async function dmId(userA: string, userB: string): Promise<string> {
  const ordered = [userA, userB].sort().join("|");
  const digestBytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(ordered),
  );
  const digest = [
    ...new Uint8Array(digestBytes),
  ].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  return `dm:${digest}`;
}

async function isParticipant(
  env: AppEnv,
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT 1 AS ok FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ? AND "userId" = ? LIMIT 1',
  )
    .bind(conversationId, userId)
    .first<{ ok: number }>();
  return row !== null;
}

type InboxRow = {
  conversationId: string;
  kind: string;
  title: string | null;
  startedAt: string;
  updatedAt: string;
  lastReadAt: string | null;
  role: string;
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

async function handle({ request, context }: Route.LoaderArgs | Route.ActionArgs) {
  const env = context.get(envContext) as AppEnv;
  const session = await getSession(env, request);
  if (!session) return Response.json({ error: "Sign in first." }, { status: 401 });
  const me = String(session.user.id);

  if (request.method === "GET") {
    // Canonical membership is conversationParticipant for both DMs and groups.
    // Groups without live metadata (or retired groups) are hidden.
    const mine = await env.DB.prepare(
      `SELECT p."conversationId", c."kind", c."title",
              c."createdAt" AS startedAt, c."updatedAt", p."lastReadAt",
              p."role", p."joinedAt",
              g."groupId", g."ownerUserId", g."displayName", g."description",
              g."avatarFileId", g."coverFileId", g."theme",
              g."status" AS groupStatus, g."requireOwnerApproval",
              g."allowMemberChat", g."createdAt" AS groupCreatedAt,
              g."updatedAt" AS groupUpdatedAt
         FROM "unitedchat_conversationParticipant" AS p
         JOIN "unitedchat_conversation" AS c ON c."id" = p."conversationId"
         LEFT JOIN "unitedchat_groupSpace" AS g ON g."conversationId" = c."id"
        WHERE p."userId" = ?
          AND (
            c."kind" = 'dm'
            OR (
              c."kind" = 'group'
              AND g."groupId" IS NOT NULL
              AND g."status" IN ('active', 'suspended')
            )
          )
        ORDER BY c."updatedAt" DESC`,
    )
      .bind(me)
      .all<InboxRow>();

    if (mine.results.length === 0) {
      return Response.json({ conversations: [] });
    }

    const ids = mine.results.map((r) => String(r.conversationId));
    const placeholders = ids.map(() => "?").join(",");
    const members = await env.DB.prepare(
      `SELECT p."conversationId", u."id" AS userId, u."username", u."name", u."image"
         FROM "unitedchat_conversationParticipant" AS p
         JOIN "unitedchat_user" AS u ON u."id" = p."userId"
        WHERE p."conversationId" IN (${placeholders})`,
    )
      .bind(...ids)
      .all<Record<string, unknown>>();

    const membersByConversation: Record<string, unknown[]> = {};
    for (const m of members.results) {
      const key = String(m.conversationId);
      (membersByConversation[key] ??= []).push({
        id: String(m.userId),
        username: String(m.username),
        name: String(m.name ?? ""),
        image: (m.image as string | null) ?? null,
      });
    }

    const conversations: unknown[] = [];
    for (const row of mine.results) {
      const conversationId = String(row.conversationId);
      const stub = env.CONVERSATION_ROOM.get(
        env.CONVERSATION_ROOM.idFromName(conversationId),
      );
      const lastMessage = await stub
        .latest(conversationId, me)
        .catch(() => null);
      const membership = {
        role: normalizeRole(row.role),
        lastReadAt: row.lastReadAt ?? null,
        joinedAt: row.joinedAt,
      };
      const group: GroupRow | null =
        row.kind === "group" && row.groupId && row.ownerUserId && row.groupStatus
          ? {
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
            }
          : null;
      conversations.push({
        id: conversationId,
        kind: group ? "group" : "dm",
        title: group ? group.displayName : row.title ?? null,
        createdAt: row.startedAt,
        updatedAt: row.updatedAt,
        role: membership.role,
        group: group ? memberShape(group, membership) : null,
        participants: membersByConversation[conversationId] ?? [],
        unread: Boolean(
          lastMessage && row.lastReadAt && lastMessage.sentAt > String(row.lastReadAt),
        ),
        lastMessage: lastMessage
          ? {
              body: lastMessage.body,
              sentAt: lastMessage.sentAt,
              senderId: lastMessage.senderId,
              deletedForEveryone: lastMessage.deletedForEveryone,
            }
          : null,
      });
    }

    return Response.json({ conversations });
  }

  if (request.method === "POST") {
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid data." }, { status: 400 });
    }
    const decoded = (body ?? {}) as {
      username?: unknown;
      usernames?: unknown;
      userId?: unknown;
      userIds?: unknown;
      title?: unknown;
      kind?: unknown;
      displayName?: unknown;
      description?: unknown;
      requireOwnerApproval?: unknown;
      allowMemberChat?: unknown;
    };

    const collect = (value: unknown): string[] => {
      if (typeof value === "string") return [value.trim().toLowerCase()];
      if (Array.isArray(value)) {
        return value
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim().toLowerCase())
          .filter((v) => v.length > 0);
      }
      return [];
    };

    const collectIds = (value: unknown): string[] => {
      if (typeof value === "string") return [value.trim()];
      if (Array.isArray(value)) {
        return value
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim())
          .filter((v) => v.length > 0);
      }
      return [];
    };

    const myUsername = String(session.user.username ?? "").toLowerCase();
    const requestedUsernames = [...collect(decoded.username), ...collect(decoded.usernames)]
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .filter((username) => username !== myUsername);
    const requestedIds = [...collectIds(decoded.userId), ...collectIds(decoded.userIds)]
      .filter((v, i, arr) => arr.indexOf(v) === i)
      .filter((id) => id !== me);

    type Person = { id: string; username: string; name: string; image: string | null };
    const foundPeople: Person[] = [];

    if (requestedUsernames.length > 0) {
      const placeholders2 = requestedUsernames.map(() => "?").join(",");
      const found = await env.DB.prepare(
        `SELECT "id", "username", "name", "image" FROM "unitedchat_user" WHERE "username" IN (${placeholders2}) COLLATE NOCASE AND status = 'active'`,
      )
        .bind(...requestedUsernames)
        .all<Person>();
      if (found.results.length !== requestedUsernames.length) {
        return Response.json({ error: "Không tìm thấy người dùng." }, { status: 404 });
      }
      foundPeople.push(...found.results);
    }

    if (requestedIds.length > 0) {
      const placeholders3 = requestedIds.map(() => "?").join(",");
      const found = await env.DB.prepare(
        `SELECT "id", "username", "name", "image" FROM "unitedchat_user" WHERE "id" IN (${placeholders3}) AND status = 'active'`,
      )
        .bind(...requestedIds)
        .all<Person>();
      if (found.results.length !== requestedIds.length) {
        return Response.json({ error: "Không tìm thấy người dùng." }, { status: 404 });
      }
      foundPeople.push(...found.results);
    }

    const others = foundPeople.filter(
      (person, index, arr) => arr.findIndex((p) => p.id === person.id) === index,
    );

    const isGroup =
      decoded.kind === "group" ||
      others.length > 1 ||
      (decoded.displayName !== undefined && decoded.displayName !== null);

    if (isGroup) {
      const requestedName =
        typeof decoded.displayName === "string"
          ? decoded.displayName
          : typeof decoded.title === "string"
            ? decoded.title
            : "";
      const created = await createGroup(env, me, {
        displayName: requestedName,
        description:
          typeof decoded.description === "string" ? decoded.description : null,
        requireOwnerApproval: decoded.requireOwnerApproval !== false,
        allowMemberChat: decoded.allowMemberChat !== false,
        memberIds: others.map((person) => person.id),
      });
      if (!created.ok) {
        return Response.json(
          { error: created.error },
          { status: created.status },
        );
      }
      const group = created.group;
      return Response.json({
        conversation: {
          id: group.conversationId,
          kind: "group",
          title: group.displayName,
          role: "owner",
          group: memberShape(group, {
            role: "owner",
            lastReadAt: group.createdAt,
            joinedAt: group.createdAt,
          }),
          participants: [
            {
              id: me,
              username: session.user.username,
              name: session.user.name,
              image: (session.user as { image?: string | null }).image ?? null,
              role: "owner",
            },
            ...others.map((r) => ({ ...r, role: "member" })),
          ],
        },
      });
    }

    if (others.length === 0) {
      return Response.json(
        { error: "Cần ít nhất một người dùng khác." },
        { status: 400 },
      );
    }

    const conversationId = await dmId(me, others[0].id);
    const now = new Date().toISOString().replace("T", " ").slice(0, 19);

    const existing = await env.DB.prepare(
      'SELECT "keyEnvelope" FROM "unitedchat_conversation" WHERE "id" = ? LIMIT 1',
    )
      .bind(conversationId)
      .first<{ keyEnvelope: string }>();

    if (!existing) {
      const { sealConversationKey } = await import("../lib/conv-key.server");
      const keyEnvelope = await sealConversationKey(
        env.CONVERSATION_KEY_ENCRYPTION_KEY,
      );
      const statements: D1PreparedStatement[] = [
        env.DB.prepare(
          'INSERT INTO "unitedchat_conversation" ("id","kind","title","keyEnvelope","createdByUserId","createdAt","updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
        ).bind(conversationId, "dm", null, keyEnvelope, me, now, now),
      ];
      for (const userId of [me, others[0].id]) {
        statements.push(
          env.DB.prepare(
            'INSERT OR IGNORE INTO "unitedchat_conversationParticipant" ("conversationId","userId","role","lastReadAt","joinedAt") VALUES (?, ?, ?, ?, ?)',
          ).bind(conversationId, userId, "member", userId === me ? now : null, now),
        );
      }
      const results = await env.DB.batch(statements);
      if (results.some((r) => !r.success)) {
        return Response.json({ error: "Can't open conversation." }, { status: 500 });
      }
    } else if (!(await isParticipant(env, conversationId, me))) {
      return Response.json({ error: "Can't open conversation." }, { status: 409 });
    }

    return Response.json({
      conversation: {
        id: conversationId,
        kind: "dm",
        title: null,
        role: "member",
        group: null,
        participants: [
          {
            id: me,
            username: session.user.username,
            name: session.user.name,
            image: (session.user as { image?: string | null }).image ?? null,
            role: "member",
          },
          { ...others[0], role: "member" },
        ],
      },
    });
  }

  return Response.json({ error: "Method not allowed." }, { status: 405 });
}

export function loader(args: Route.LoaderArgs) {
  return handle(args);
}

export function action(args: Route.ActionArgs) {
  return handle(args);
}
