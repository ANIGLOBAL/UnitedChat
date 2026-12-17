import { getSession } from "../lib/auth.server";
import { memberShape, createGroup } from "../lib/group.server";
import type { AppEnv } from "../lib/env";
import { envContext } from "../lib/env-context";
import type { Route } from "./+types/api.spaces";

async function handle({ request, context }: Route.LoaderArgs | Route.ActionArgs) {
  const env = context.get(envContext) as AppEnv;
  const session = await getSession(env, request);
  if (!session) return Response.json({ error: "Sign in first." }, { status: 401 });
  const me = String(session.user.id);

  if (request.method === "GET") {
    const memberships = await env.DB.prepare(
      `SELECT g."groupId", g."conversationId", g."displayName", g."description",
              g."status", g."requireOwnerApproval", g."allowMemberChat",
              g."ownerUserId", g."theme", g."avatarFileId", g."coverFileId",
              g."createdAt", g."updatedAt",
              p."role", p."lastReadAt", p."joinedAt"
         FROM "unitedchat_conversationParticipant" AS p
         JOIN "unitedchat_conversation" AS c ON c."id" = p."conversationId"
         JOIN "unitedchat_groupSpace" AS g ON g."conversationId" = c."id"
        WHERE p."userId" = ?
          AND c."kind" = 'group'
          AND g."status" IN ('active', 'suspended')
        ORDER BY c."updatedAt" DESC`,
    )
      .bind(me)
      .all<Record<string, unknown>>();

    const spaces = memberships.results.map((row) => ({
      groupId: row.groupId,
      conversationId: row.conversationId,
      displayName: row.displayName,
      description: row.description ?? null,
      status: row.status,
      requireOwnerApproval: Boolean(row.requireOwnerApproval),
      allowMemberChat: row.allowMemberChat !== 0,
      ownerUserId: row.ownerUserId,
      theme: row.theme,
      avatarFileId: row.avatarFileId ? String(row.avatarFileId) : null,
      coverFileId: row.coverFileId ? String(row.coverFileId) : null,
      role: row.role,
      lastReadAt: row.lastReadAt ?? null,
      joinedAt: row.joinedAt,
    }));

    const ownedCount = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM \"unitedchat_groupSpace\" WHERE \"ownerUserId\" = ? AND \"status\" IN ('active','suspended')",
    )
      .bind(me)
      .first<{ n: number }>();

    return Response.json({
      spaces,
      ownsGroupSpace: Number(ownedCount?.n ?? 0),
    });
  }

  if (request.method === "POST") {
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid data." }, { status: 400 });
    }
    const decoded = (body ?? {}) as {
      displayName?: unknown;
      description?: unknown;
      requireOwnerApproval?: unknown;
      allowMemberChat?: unknown;
    };
    const created = await createGroup(env, me, {
      displayName:
        typeof decoded.displayName === "string" ? decoded.displayName : "",
      description:
        typeof decoded.description === "string" ? decoded.description : null,
      requireOwnerApproval: decoded.requireOwnerApproval !== false,
      allowMemberChat: decoded.allowMemberChat !== false,
      memberIds: [],
    });
    if (!created.ok) {
      return Response.json({ error: created.error }, { status: created.status });
    }
    const group = created.group;
    return Response.json({
      groupSpace: {
        groupId: group.groupId,
        conversationId: group.conversationId,
        displayName: group.displayName,
        description: group.description,
        requireOwnerApproval: group.requireOwnerApproval === 1,
        allowMemberChat: group.allowMemberChat !== 0,
        status: group.status,
        ownerUserId: group.ownerUserId,
      },
      group: memberShape(group, {
        role: "owner",
        lastReadAt: group.createdAt,
        joinedAt: group.createdAt,
      }),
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
