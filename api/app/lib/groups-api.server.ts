import { audit } from "./admin.server";
import {
  canOwnAnotherGroup,
  countGroupMembers,
  deleteGroup,
  getGroupByGroupId,
  getGroupMembership,
  memberShape,
  normalizeRole,
  publicShape,
  type GroupMembership,
  type GroupRow,
} from "./group.server";
import {
  deleteConversationMessage,
  handleConversation,
  type ConversationActor,
} from "./conversation.server";
import type { AppEnv } from "./env";

function liveGroup(group: GroupRow | null): GroupRow | null {
  return group && (group.status === "active" || group.status === "suspended")
    ? group
    : null;
}

function timestamp(): string {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

async function contextFor(
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
): Promise<
  | { ok: true; group: GroupRow; membership: GroupMembership | null }
  | { ok: false; response: Response }
> {
  const group = liveGroup(await getGroupByGroupId(env, groupId));
  if (!group) {
    return {
      ok: false,
      response: Response.json({ error: "Không tìm thấy nhóm." }, { status: 404 }),
    };
  }
  return {
    ok: true,
    group,
    membership: await getGroupMembership(env, group.conversationId, actor.id),
  };
}

async function handleJoin(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
): Promise<Response> {
  if (request.method === "DELETE") {
    await env.DB.prepare(
      'DELETE FROM "unitedchat_groupSpaceJoinRequest" WHERE "groupId" = ? AND "applicantUserId" = ? AND "status" = \'pending\'',
    )
      .bind(groupId, actor.id)
      .run();
    return Response.json({ ok: true, membership: "none" });
  }
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }

  const ctx = await contextFor(env, actor, groupId);
  if (!ctx.ok) return ctx.response;
  const { group, membership } = ctx;
  if (group.status === "suspended") {
    return Response.json(
      { error: "Không thể tham gia nhóm đang bị tạm ngừng.", membership: "suspended" },
      { status: 403 },
    );
  }
  if (membership) {
    return Response.json({ ok: true, membership: "member", role: membership.role });
  }

  const now = timestamp();
  if (group.requireOwnerApproval === 1) {
    const recent = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM "unitedchat_groupSpaceJoinRequest" WHERE "applicantUserId" = ? AND "createdAt" > ?',
    )
      .bind(actor.id, new Date(Date.now() - 60_000).toISOString().replace("T", " ").slice(0, 19))
      .first<{ n: number }>();
    if (Number(recent?.n ?? 0) >= 5) {
      return Response.json(
        { error: "Đang gửi quá nhanh, thử lại sau một phút." },
        { status: 429 },
      );
    }
    const stale = await env.DB.prepare(
      "SELECT \"status\",\"requestId\" FROM \"unitedchat_groupSpaceJoinRequest\" WHERE \"groupId\" = ? AND \"applicantUserId\" = ? AND \"status\" IN ('pending','approved','rejected') ORDER BY \"createdAt\" DESC LIMIT 1",
    )
      .bind(groupId, actor.id)
      .first<{ status: string; requestId: string }>();
    if (stale?.status === "pending") {
      return Response.json({ ok: true, membership: "pending" });
    }
    if (stale?.status === "rejected") {
      return Response.json(
        { error: "Yêu cầu trước đó đã bị từ chối.", membership: "rejected" },
        { status: 403 },
      );
    }
    const requestId = crypto.randomUUID();
    try {
      await env.DB.prepare(
        'INSERT INTO "unitedchat_groupSpaceJoinRequest" ("requestId","groupId","applicantUserId","status","createdAt") VALUES (?, ?, ?, ?, ?)',
      )
        .bind(requestId, groupId, actor.id, "pending", now)
        .run();
    } catch {
      return Response.json({ ok: true, membership: "pending" });
    }
    return Response.json({ ok: true, membership: "pending" });
  }

  await env.DB.batch([
    env.DB.prepare(
      'INSERT OR IGNORE INTO "unitedchat_conversationParticipant" ("conversationId","userId","role","lastReadAt","joinedAt") VALUES (?, ?, \'member\', NULL, ?)',
    ).bind(group.conversationId, actor.id, now),
    env.DB.prepare(
      'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
    ).bind(now, groupId),
    env.DB.prepare(
      'UPDATE "unitedchat_groupSpaceJoinRequest" SET "status" = \'approved\', "processedAt" = ?, "processedByUserId" = ? WHERE "groupId" = ? AND "applicantUserId" = ? AND "status" = \'pending\'',
    ).bind(now, actor.id, groupId, actor.id),
  ]);
  await audit(env, actor.id, "group.join", groupId, "joined directly");
  return Response.json({ ok: true, membership: "member", role: "member" });
}

async function handleLeave(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
): Promise<Response> {
  if (request.method !== "DELETE") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }
  const ctx = await contextFor(env, actor, groupId);
  if (!ctx.ok) return ctx.response;
  const { group, membership } = ctx;
  if (group.ownerUserId === actor.id) {
    return Response.json(
      { error: "Owner hãy chuyển quyền hoặc xoá nhóm trước khi rời." },
      { status: 400 },
    );
  }
  if (!membership) {
    return Response.json({ error: "Bạn không còn là thành viên nhóm." }, { status: 403 });
  }
  const now = timestamp();
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ? AND "userId" = ?',
    ).bind(group.conversationId, actor.id),
    env.DB.prepare(
      'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
    ).bind(now, groupId),
  ]);
  await audit(env, actor.id, "group.leave", groupId, "member left");
  return Response.json({ ok: true });
}

async function handleTransfer(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }
  const ctx = await contextFor(env, actor, groupId);
  if (!ctx.ok) return ctx.response;
  const { group } = ctx;
  if (group.ownerUserId !== actor.id) {
    return Response.json({ error: "Chỉ Owner được chuyển quyền." }, { status: 403 });
  }
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid data." }, { status: 400 });
  }
  const nextOwner = String((body as { userId?: unknown })?.userId ?? "");
  if (!nextOwner || nextOwner === actor.id) {
    return Response.json({ error: "Chọn một thành viên khác." }, { status: 400 });
  }
  const target = await getGroupMembership(env, group.conversationId, nextOwner);
  if (!target) {
    return Response.json({ error: "Người nhận phải là thành viên." }, { status: 400 });
  }
  const person = await env.DB.prepare(
    'SELECT "status" FROM "unitedchat_user" WHERE "id" = ? LIMIT 1',
  )
    .bind(nextOwner)
    .first<{ status: string }>();
  if (!person || person.status !== "active") {
    return Response.json({ error: "Người nhận không phải tài khoản đang hoạt động." }, { status: 400 });
  }
  const capacity = await canOwnAnotherGroup(env, nextOwner);
  if (!capacity.ok) {
    return Response.json(
      { error: "Người nhận đã đạt giới hạn nhóm của gói hiện tại." },
      { status: 409 },
    );
  }
  const now = timestamp();
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE "unitedchat_groupSpace" SET "ownerUserId" = ?, "updatedAt" = ? WHERE "groupId" = ?',
    ).bind(nextOwner, now, groupId),
    env.DB.prepare(
      'UPDATE "unitedchat_conversationParticipant" SET "role" = \'owner\' WHERE "conversationId" = ? AND "userId" = ?',
    ).bind(group.conversationId, nextOwner),
    env.DB.prepare(
      'UPDATE "unitedchat_conversationParticipant" SET "role" = \'admin\' WHERE "conversationId" = ? AND "userId" = ?',
    ).bind(group.conversationId, actor.id),
  ]);
  await audit(env, actor.id, "group.transfer", groupId, `owner → ${nextOwner}`);
  return Response.json({ ok: true, ownerUserId: nextOwner });
}

async function handleRequests(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }
  const ctx = await contextFor(env, actor, groupId);
  if (!ctx.ok) return ctx.response;
  const { group } = ctx;
  if (group.ownerUserId !== actor.id) {
    return Response.json({ error: "Chỉ Owner xem được yêu cầu." }, { status: 403 });
  }
  const rows = await env.DB.prepare(
    `SELECT r."requestId", r."status", r."createdAt", u."id" AS userId, u."username", u."name"
       FROM "unitedchat_groupSpaceJoinRequest" AS r
       JOIN "unitedchat_user" AS u ON u."id" = r."applicantUserId"
      WHERE r."groupId" = ? AND r."status" = 'pending'
      ORDER BY r."createdAt" ASC LIMIT 100`,
  )
    .bind(groupId)
    .all<Record<string, unknown>>();
  return Response.json({
    requests: rows.results.map((row) => ({
      requestId: row.requestId,
      userId: row.userId,
      username: row.username,
      name: row.name,
      createdAt: row.createdAt,
    })),
  });
}

async function handleRequestDecision(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
  requestId: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid data." }, { status: 400 });
  }
  const decision = (body as { action?: unknown })?.action;
  if (decision !== "approve" && decision !== "reject") {
    return Response.json({ error: "action phải là approve hoặc reject." }, { status: 400 });
  }
  const ctx = await contextFor(env, actor, groupId);
  if (!ctx.ok) return ctx.response;
  const { group } = ctx;
  if (group.ownerUserId !== actor.id) {
    return Response.json({ error: "Chỉ Owner được duyệt yêu cầu." }, { status: 403 });
  }
  if (decision === "approve" && group.status === "suspended") {
    return Response.json(
      { error: "Không thể duyệt thành viên khi nhóm bị tạm ngưng." },
      { status: 403 },
    );
  }
  const joinRequest = await env.DB.prepare(
    'SELECT "applicantUserId", "status" FROM "unitedchat_groupSpaceJoinRequest" WHERE "requestId" = ? AND "groupId" = ? LIMIT 1',
  )
    .bind(requestId, groupId)
    .first<{ applicantUserId: string; status: string }>();
  if (!joinRequest) {
    return Response.json({ error: "Không tìm thấy yêu cầu." }, { status: 404 });
  }
  if (joinRequest.status !== "pending") {
    return Response.json({ error: "Yêu cầu đã được xử lý trước đó." }, { status: 409 });
  }
  const next = decision === "approve" ? "approved" : "rejected";
  const now = timestamp();
  const updated = await env.DB.prepare(
    'UPDATE "unitedchat_groupSpaceJoinRequest" SET "status" = ?, "processedAt" = ?, "processedByUserId" = ? WHERE "requestId" = ? AND "groupId" = ? AND "status" = \'pending\'',
  )
    .bind(next, now, actor.id, requestId, groupId)
    .run();
  if (!updated.success || Number(updated.meta?.changes ?? 0) !== 1) {
    return Response.json({ error: "Yêu cầu đã được xử lý trước đó." }, { status: 409 });
  }
  if (decision === "approve") {
    await env.DB.batch([
      env.DB.prepare(
        'INSERT OR IGNORE INTO "unitedchat_conversationParticipant" ("conversationId","userId","role","lastReadAt","joinedAt") VALUES (?, ?, \'member\', NULL, ?)',
      ).bind(group.conversationId, joinRequest.applicantUserId, now),
      env.DB.prepare(
        'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
      ).bind(now, groupId),
    ]);
  }
  await audit(env, actor.id, `group.request.${next}`, groupId, requestId);
  return Response.json({ ok: true, status: next });
}

async function handleMembers(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
): Promise<Response> {
  const ctx = await contextFor(env, actor, groupId);
  if (!ctx.ok) return ctx.response;
  const { group, membership } = ctx;
  if (!membership) {
    return Response.json({ error: "Not a member." }, { status: 403 });
  }

  if (request.method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT p."userId", p."role", p."joinedAt", u."username", u."name", u."image",
              u."bannerFileId", u."plan"
         FROM "unitedchat_conversationParticipant" AS p
         JOIN "unitedchat_user" AS u ON u."id" = p."userId"
        WHERE p."conversationId" = ?
        ORDER BY CASE p."role" WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
                 p."joinedAt" ASC LIMIT 500`,
    )
      .bind(group.conversationId)
      .all<Record<string, unknown>>();
    return Response.json({
      members: rows.results.map((row) => ({
        userId: row.userId,
        username: row.username,
        name: row.name,
        role: normalizeRole(row.role),
        joinedAt: row.joinedAt,
        avatarFileId: row.image ? String(row.image) : null,
        bannerFileId: row.bannerFileId ? String(row.bannerFileId) : null,
        plan: String(row.plan ?? "free"),
      })),
    });
  }

  if (request.method === "POST") {
    if (membership.role !== "owner" && membership.role !== "admin") {
      return Response.json({ error: "Chỉ Owner/Admin được thêm thành viên." }, { status: 403 });
    }
    if (group.status === "suspended") {
      return Response.json({ error: "Không thể thêm thành viên khi nhóm bị tạm ngưng." }, { status: 403 });
    }
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid data." }, { status: 400 });
    }
    const payload = (body ?? {}) as {
      identifier?: unknown;
      userId?: unknown;
      username?: unknown;
    };
    const identifier =
      typeof payload.identifier === "string" ? payload.identifier.trim() : "";
    const userId = typeof payload.userId === "string" ? payload.userId.trim() : "";
    const username =
      typeof payload.username === "string" ? payload.username.trim().toLowerCase() : "";
    if (!identifier && !userId && !username) {
      return Response.json(
        { error: "Cần username hoặc userId." },
        { status: 400 },
      );
    }
    const target = identifier
      ? await env.DB.prepare(
          'SELECT "id","username","name" FROM "unitedchat_user" WHERE "status" = \'active\' AND ("id" = ? OR "username" = ? COLLATE NOCASE) LIMIT 1',
        )
          .bind(identifier, identifier)
          .first<{ id: string; username: string; name: string }>()
      : userId
      ? await env.DB.prepare(
          'SELECT "id","username","name" FROM "unitedchat_user" WHERE "id" = ? AND "status" = \'active\' LIMIT 1',
        )
          .bind(userId)
          .first<{ id: string; username: string; name: string }>()
      : await env.DB.prepare(
          'SELECT "id","username","name" FROM "unitedchat_user" WHERE "username" = ? COLLATE NOCASE AND "status" = \'active\' LIMIT 1',
        )
          .bind(username)
          .first<{ id: string; username: string; name: string }>();
    if (!target) {
      return Response.json({ error: "Không tìm thấy người dùng." }, { status: 404 });
    }
    if (await getGroupMembership(env, group.conversationId, target.id)) {
      return Response.json({ error: "Người dùng đã là thành viên." }, { status: 409 });
    }
    const now = timestamp();
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO "unitedchat_conversationParticipant" ("conversationId","userId","role","lastReadAt","joinedAt") VALUES (?, ?, \'member\', NULL, ?)',
      ).bind(group.conversationId, target.id, now),
      env.DB.prepare(
        'UPDATE "unitedchat_groupSpaceJoinRequest" SET "status" = \'approved\', "processedAt" = ?, "processedByUserId" = ? WHERE "groupId" = ? AND "applicantUserId" = ? AND "status" = \'pending\'',
      ).bind(now, actor.id, groupId, target.id),
      env.DB.prepare(
        'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
      ).bind(now, groupId),
    ]);
    await audit(env, actor.id, "group.member.add", groupId, target.id);
    return Response.json({
      ok: true,
      membership: "member",
      role: "member",
      userId: target.id,
      username: target.username,
    });
  }

  return Response.json({ error: "Method not allowed." }, { status: 405 });
}

async function handleMember(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
  targetId: string,
): Promise<Response> {
  const ctx = await contextFor(env, actor, groupId);
  if (!ctx.ok) return ctx.response;
  const { group, membership } = ctx;

  if (request.method === "PATCH") {
    let body: unknown = null;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid data." }, { status: 400 });
    }
    const role = (body as { role?: unknown })?.role;
    if (role !== "admin" && role !== "member") {
      return Response.json({ error: "role phải là admin hoặc member." }, { status: 400 });
    }
    if (group.ownerUserId !== actor.id) {
      return Response.json({ error: "Chỉ Owner được đổi vai trò." }, { status: 403 });
    }
    if (targetId === group.ownerUserId) {
      return Response.json({ error: "Không thể đổi vai trò của Owner." }, { status: 400 });
    }
    const targetMembership = await getGroupMembership(env, group.conversationId, targetId);
    if (!targetMembership) {
      return Response.json({ error: "Người dùng không phải thành viên." }, { status: 404 });
    }
    const now = timestamp();
    await env.DB.batch([
      env.DB.prepare(
        'UPDATE "unitedchat_conversationParticipant" SET "role" = ? WHERE "conversationId" = ? AND "userId" = ?',
      ).bind(role, group.conversationId, targetId),
      env.DB.prepare(
        'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
      ).bind(now, groupId),
    ]);
    await audit(env, actor.id, "group.role", groupId, `${targetId} → ${role}`);
    return Response.json({ ok: true, role });
  }

  if (request.method === "DELETE") {
    if (!membership || (membership.role !== "owner" && membership.role !== "admin")) {
      return Response.json({ error: "Chỉ Owner/Admin được đá thành viên." }, { status: 403 });
    }
    if (targetId === group.ownerUserId) {
      return Response.json({ error: "Không thể đá Owner." }, { status: 400 });
    }
    if (targetId === actor.id) {
      return Response.json({ error: "Dùng rời nhóm thay vì tự đá." }, { status: 400 });
    }
    const targetMembership = await getGroupMembership(env, group.conversationId, targetId);
    if (!targetMembership) {
      return Response.json({ error: "Người dùng không phải thành viên." }, { status: 404 });
    }
    if (membership.role === "admin" && targetMembership.role !== "member") {
      return Response.json({ error: "Admin chỉ được đá member." }, { status: 403 });
    }
    const now = timestamp();
    await env.DB.batch([
      env.DB.prepare(
        'DELETE FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ? AND "userId" = ?',
      ).bind(group.conversationId, targetId),
      env.DB.prepare(
        'UPDATE "unitedchat_groupSpace" SET "updatedAt" = ? WHERE "groupId" = ?',
      ).bind(now, groupId),
    ]);
    await audit(env, actor.id, "group.remove", groupId, targetId);
    return Response.json({ ok: true });
  }

  return Response.json({ error: "Method not allowed." }, { status: 405 });
}

export async function handleGroupResource(
  request: Request,
  env: AppEnv,
  actor: ConversationActor,
  groupId: string,
): Promise<Response> {
  if (!groupId) {
    return Response.json({ exists: false, membership: "none" }, { status: 404 });
  }
  const group = await getGroupByGroupId(env, groupId);
  if (
    !group ||
    (group.status !== "active" && group.status !== "suspended")
  ) {
    return Response.json({ exists: false, membership: "none" }, { status: 404 });
  }
  const membership = await getGroupMembership(env, group.conversationId, actor.id);

  if (request.method === "GET") {
    if (!membership) {
      let pending = false;
      if (group.requireOwnerApproval === 1) {
        const row = await env.DB.prepare(
          'SELECT 1 AS ok FROM "unitedchat_groupSpaceJoinRequest" WHERE "groupId" = ? AND "applicantUserId" = ? AND "status" = \'pending\' LIMIT 1',
        )
          .bind(groupId, actor.id)
          .first<{ ok: number }>();
        pending = row !== null;
      }
      return Response.json(publicShape(group, pending ? "pending" : "none"));
    }
    return Response.json(memberShape(group, membership));
  }

  if (request.method === "PATCH") {
    if (group.ownerUserId !== actor.id) {
      return Response.json({ error: "Chỉ Owner được phép sửa nhóm." }, { status: 403 });
    }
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
      theme?: unknown;
      avatarFileId?: unknown;
      coverFileId?: unknown;
    };
    const updates: string[] = [];
    const binds: (string | null)[] = [];
    let nextDisplayName: string | null = null;
    if (typeof decoded.displayName === "string") {
      const value = decoded.displayName.trim();
      if (value.length < 1 || value.length > 80) {
        return Response.json(
          { error: "Tên nhóm hiển thị cần 1–80 ký tự." },
          { status: 400 },
        );
      }
      updates.push('"displayName" = ?');
      binds.push(value);
      nextDisplayName = value;
    }
    if (typeof decoded.description === "string") {
      const value = decoded.description.trim();
      if (value.length > 500) {
        return Response.json({ error: "Mô tả tối đa 500 ký tự." }, { status: 400 });
      }
      updates.push('"description" = ?');
      binds.push(value === "" ? null : value);
    }
    if (typeof decoded.requireOwnerApproval === "boolean") {
      updates.push('"requireOwnerApproval" = ?');
      binds.push(decoded.requireOwnerApproval ? "1" : "0");
    }
    if (typeof decoded.theme === "string") {
      const value = decoded.theme.trim().slice(0, 40);
      updates.push('"theme" = ?');
      binds.push(value || "default");
    }
    if (decoded.allowMemberChat !== undefined) {
      updates.push('"allowMemberChat" = ?');
      binds.push(decoded.allowMemberChat === false ? "0" : "1");
    }
    const assertOwnImage = async (fileId: unknown) => {
      const id = typeof fileId === "string" ? fileId.trim() : "";
      const row = await env.DB.prepare(
        'SELECT "id","ownerId","mimeType","kind","status" FROM "unitedchat_file" WHERE "id" = ? LIMIT 1',
      )
        .bind(id)
        .first<{ id: string; ownerId: string; mimeType: string; kind: string; status: string }>();
      if (!row || row.ownerId !== actor.id || row.status !== "active") return null;
      if (!row.mimeType.startsWith("image/") && row.kind !== "image") return null;
      return row;
    };
    if (decoded.avatarFileId !== undefined) {
      const row = await assertOwnImage(decoded.avatarFileId);
      if (!row) {
        return Response.json(
          { error: "Avatar không hợp lệ (ảnh của bạn, đang hoạt động)." },
          { status: 400 },
        );
      }
      if (row.mimeType === "image/gif") {
        const ownerPlan = await env.DB.prepare(
          'SELECT "plan", "role" FROM "unitedchat_user" WHERE "id" = ?',
        )
          .bind(actor.id)
          .first<{ plan: string; role: string }>();
        const paid =
          ownerPlan?.role === "admin" ||
          ownerPlan?.plan === "basic" ||
          ownerPlan?.plan === "premium";
        if (!paid) {
          return Response.json(
            { error: "Chỉ gói trả phí mới dùng GIF làm avatar nhóm." },
            { status: 400 },
          );
        }
      }
      updates.push('"avatarFileId" = ?');
      binds.push(row.id);
    }
    if (decoded.coverFileId !== undefined) {
      const row = await assertOwnImage(decoded.coverFileId);
      if (!row) {
        return Response.json(
          { error: "Ảnh bìa không hợp lệ (ảnh tĩnh của bạn, đang hoạt động)." },
          { status: 400 },
        );
      }
      if (row.mimeType === "image/gif") {
        return Response.json(
          { error: "Ảnh bìa không nhận GIF — dùng PNG/JPG/WebP." },
          { status: 400 },
        );
      }
      updates.push('"coverFileId" = ?');
      binds.push(row.id);
    }
    if (updates.length === 0) {
      return Response.json({ error: "Nothing to update." }, { status: 400 });
    }
    const now = timestamp();
    updates.push('"updatedAt" = ?');
    binds.push(now);
    const statements: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE "unitedchat_groupSpace" SET ${updates.join(", ")} WHERE "groupId" = ?`,
      ).bind(...binds, groupId),
    ];
    if (nextDisplayName !== null) {
      statements.push(
        env.DB.prepare(
          'UPDATE "unitedchat_conversation" SET "title" = ?, "updatedAt" = ? WHERE "id" = ?',
        ).bind(nextDisplayName, now, group.conversationId),
      );
    }
    await env.DB.batch(statements);
    await audit(env, actor.id, "group.update", groupId, "owner settings update");
    const freshGroup = liveGroup(await getGroupByGroupId(env, groupId));
    const freshMembership = await getGroupMembership(env, group.conversationId, actor.id);
    return Response.json(
      freshGroup && freshMembership
        ? memberShape(freshGroup, freshMembership)
        : { ok: true },
    );
  }

  if (request.method === "DELETE") {
    if (group.ownerUserId !== actor.id) {
      return Response.json({ error: "Chỉ Owner được xoá nhóm." }, { status: 403 });
    }
    await deleteGroup(env, group);
    await audit(env, actor.id, "group.delete", groupId, group.displayName);
    return Response.json({ ok: true, deleted: true });
  }

  return Response.json({ error: "Method not allowed." }, { status: 405 });
}

export async function handleGroupSplat(
  request: Request,
  env: AppEnv,
  actor: ConversationActor | null,
  groupId: string,
  rest: string,
): Promise<Response> {
  if (!actor) {
    return Response.json({ error: "Sign in first." }, { status: 401 });
  }
  if (!groupId) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }

  if (rest === "messages" || rest === "messages/read" || rest.startsWith("messages/")) {
    const ctx = await contextFor(env, actor, groupId);
    if (!ctx.ok) return ctx.response;
    const { group, membership } = ctx;
    if (!membership) {
      return Response.json({ error: "Not a member." }, { status: 403 });
    }

    if (rest === "messages") {
      if (request.method === "GET" || request.method === "POST") {
        return handleConversation(request, env, group.conversationId, actor);
      }
      return Response.json({ error: "Method not allowed." }, { status: 405 });
    }
    if (rest === "messages/read") {
      if (request.method !== "PUT") {
        return Response.json({ error: "Method not allowed." }, { status: 405 });
      }
      return handleConversation(request, env, group.conversationId, actor);
    }
    const deleteMatch = rest.match(/^messages\/([A-Za-z0-9-]+)$/);
    if (deleteMatch) {
      if (request.method !== "DELETE") {
        return Response.json({ error: "Method not allowed." }, { status: 405 });
      }
      return deleteConversationMessage(
        request,
        env,
        group.conversationId,
        deleteMatch[1],
        actor,
      );
    }
    return Response.json({ error: "Method not allowed." }, { status: 405 });
  }

  if (rest === "join") return handleJoin(request, env, actor, groupId);
  if (rest === "leave") return handleLeave(request, env, actor, groupId);
  if (rest === "transfer") return handleTransfer(request, env, actor, groupId);
  if (rest === "requests") return handleRequests(request, env, actor, groupId);
  if (rest === "members") return handleMembers(request, env, actor, groupId);

  const requestMatch = rest.match(/^requests\/([A-Za-z0-9-]+)$/);
  if (requestMatch) {
    return handleRequestDecision(request, env, actor, groupId, requestMatch[1]);
  }
  const memberMatch = rest.match(/^members\/([A-Za-z0-9_-]+)$/);
  if (memberMatch) {
    return handleMember(request, env, actor, groupId, memberMatch[1]);
  }

  return Response.json({ error: "Not found." }, { status: 404 });
}

export async function groupMemberCount(
  env: AppEnv,
  conversationId: string,
): Promise<number> {
  return countGroupMembers(env, conversationId);
}
