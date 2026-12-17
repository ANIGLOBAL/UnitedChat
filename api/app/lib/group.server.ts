import { sealConversationKey } from "./conv-key.server";
import { audit, requireAdmin } from "./admin.server";
import { purgeConversationRoom } from "./conversation-purge.server";
import type { AppEnv } from "./env";

export type GroupRole = "owner" | "admin" | "member";

export type GroupRow = {
  groupId: string;
  conversationId: string;
  ownerUserId: string;
  displayName: string;
  description: string | null;
  avatarFileId: string | null;
  coverFileId: string | null;
  theme: string;
  status: string;
  requireOwnerApproval: number;
  allowMemberChat: number;
  createdAt: string;
  updatedAt: string;
};

export type GroupMembership = {
  role: GroupRole;
  lastReadAt: string | null;
  joinedAt: string;
};

export function normalizeRole(value: unknown): GroupRole {
  return value === "owner" ? "owner" : value === "admin" ? "admin" : "member";
}

export async function getGroupByGroupId(
  env: AppEnv,
  groupId: string,
): Promise<GroupRow | null> {
  return (
    (await env.DB.prepare(
      'SELECT "groupId","conversationId","ownerUserId","displayName","description","avatarFileId","coverFileId","theme","status","requireOwnerApproval","allowMemberChat","createdAt","updatedAt" FROM "unitedchat_groupSpace" WHERE "groupId" = ? LIMIT 1',
    )
      .bind(groupId)
      .first<GroupRow>()) ?? null
  );
}

export async function getGroupByConversationId(
  env: AppEnv,
  conversationId: string,
): Promise<GroupRow | null> {
  return (
    (await env.DB.prepare(
      'SELECT "groupId","conversationId","ownerUserId","displayName","description","avatarFileId","coverFileId","theme","status","requireOwnerApproval","allowMemberChat","createdAt","updatedAt" FROM "unitedchat_groupSpace" WHERE "conversationId" = ? LIMIT 1',
    )
      .bind(conversationId)
      .first<GroupRow>()) ?? null
  );
}

export async function getGroupMembership(
  env: AppEnv,
  conversationId: string,
  userId: string,
): Promise<GroupMembership | null> {
  const row = await env.DB.prepare(
    'SELECT "role","lastReadAt","joinedAt" FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ? AND "userId" = ? LIMIT 1',
  )
    .bind(conversationId, userId)
    .first<{ role: string; lastReadAt: string | null; joinedAt: string }>();
  if (!row) return null;
  return {
    role: normalizeRole(row.role),
    lastReadAt: row.lastReadAt ?? null,
    joinedAt: row.joinedAt,
  };
}

export async function countGroupMembers(
  env: AppEnv,
  conversationId: string,
): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ?',
  )
    .bind(conversationId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export function publicShape(group: GroupRow, membershipStatus: string) {
  return {
    groupId: group.groupId,
    exists: true,
    status: group.status,
    requireOwnerApproval: group.requireOwnerApproval === 1,
    membership: membershipStatus,
  };
}

export function memberShape(group: GroupRow, membership: GroupMembership) {
  return {
    groupId: group.groupId,
    conversationId: group.conversationId,
    displayName: group.displayName,
    description: group.description,
    avatarFileId: group.avatarFileId,
    coverFileId: group.coverFileId,
    theme: group.theme,
    status: group.status,
    requireOwnerApproval: group.requireOwnerApproval === 1,
    allowMemberChat: group.allowMemberChat !== 0,
    ownerUserId: group.ownerUserId,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    role: membership.role,
  };
}

export async function getSetting(
  env: AppEnv,
  key: string,
  fallback: string,
): Promise<string> {
  const row = await env.DB.prepare(
    'SELECT "value" FROM "unitedchat_setting" WHERE "key" = ? LIMIT 1',
  )
    .bind(key)
    .first<{ value: string }>();
  return row ? row.value : fallback;
}

export async function setGroupCreationEnabled(
  env: AppEnv,
  enabled: boolean,
): Promise<void> {
  const value = enabled ? "1" : "0";
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  await env.DB.prepare(
    'INSERT INTO "unitedchat_setting" ("key","value","updatedAt") VALUES (?, ?, ?) ON CONFLICT("key") DO UPDATE SET "value" = excluded."value", "updatedAt" = excluded."updatedAt"',
  )
    .bind("allow_group_creation", value, now)
    .run();
}

export type OwnershipCapacity =
  | { ok: true }
  | { ok: false; status: number; error: string };

export async function canOwnAnotherGroup(
  env: AppEnv,
  userId: string,
): Promise<OwnershipCapacity> {
  const person = await env.DB.prepare(
    'SELECT "plan", "role" FROM "unitedchat_user" WHERE "id" = ? LIMIT 1',
  )
    .bind(userId)
    .first<{ plan: string; role: string }>();
  const plan = String(person?.plan ?? "free");
  const isSysAdmin = String(person?.role ?? "") === "admin";
  if (isSysAdmin) return { ok: true };

  const planLimit = plan === "premium" ? 3 : plan === "basic" ? 2 : 1;
  const owned = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM \"unitedchat_groupSpace\" WHERE \"ownerUserId\" = ? AND \"status\" IN ('active','suspended')",
  )
    .bind(userId)
    .first<{ n: number }>();
  if (Number(owned?.n ?? 0) >= planLimit) {
    const planName =
      plan === "basic" ? "Basic" : plan === "premium" ? "Premium" : "Free";
    return {
      ok: false,
      status: 409,
      error: `Bạn đã đạt giới hạn ${planLimit} nhóm của gói ${planName} — nâng cấp để tạo thêm.`,
    };
  }
  return { ok: true };
}

export async function groupCreationError(
  env: AppEnv,
  userId: string,
): Promise<{ status: number; error: string } | null> {
  const enabled =
    (await getSetting(env, "allow_group_creation", "1")) === "1";
  if (!enabled && !(await requireAdmin(env, userId))) {
    return {
      status: 403,
      error: "Tạo nhóm đang bị tắt bởi quản trị viên.",
    };
  }
  const capacity = await canOwnAnotherGroup(env, userId);
  return capacity.ok ? null : { status: capacity.status, error: capacity.error };
}

export type CreateGroupInput = {
  displayName: string;
  description?: string | null;
  requireOwnerApproval?: boolean;
  allowMemberChat?: boolean;
  memberIds?: string[];
};

export type CreateGroupResult =
  | { ok: true; group: GroupRow }
  | { ok: false; status: number; error: string };

export async function createGroup(
  env: AppEnv,
  ownerId: string,
  input: CreateGroupInput,
): Promise<CreateGroupResult> {
  const displayName = input.displayName.trim();
  if (displayName.length < 1 || displayName.length > 80) {
    return { ok: false, status: 400, error: "Tên nhóm cần 1–80 ký tự." };
  }
  const rawDescription = input.description?.trim() ?? "";
  const description = rawDescription ? rawDescription.slice(0, 500) : null;
  const requireOwnerApproval = input.requireOwnerApproval === false ? 0 : 1;
  const allowMemberChat = input.allowMemberChat === false ? 0 : 1;

  const blocked = await groupCreationError(env, ownerId);
  if (blocked) return { ok: false, ...blocked };

  const groupId = `grp-${crypto.randomUUID().replace(/-/g, "")}`;
  const conversationId = `grp:${crypto.randomUUID()}`;
  const now = new Date().toISOString().replace("T", " ").slice(0, 19);
  const keyEnvelope = await sealConversationKey(env.CONVERSATION_KEY_ENCRYPTION_KEY);
  const memberIds = [
    ...new Set((input.memberIds ?? []).filter((id) => id && id !== ownerId)),
  ];

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      'INSERT INTO "unitedchat_conversation" ("id","kind","title","keyEnvelope","createdByUserId","createdAt","updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(conversationId, "group", displayName, keyEnvelope, ownerId, now, now),
    env.DB.prepare(
      'INSERT INTO "unitedchat_groupSpace" ("groupId","conversationId","ownerUserId","displayName","description","theme","status","requireOwnerApproval","allowMemberChat","createdAt","updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      groupId,
      conversationId,
      ownerId,
      displayName,
      description,
      "default",
      "active",
      requireOwnerApproval,
      allowMemberChat,
      now,
      now,
    ),
    env.DB.prepare(
      'INSERT INTO "unitedchat_conversationParticipant" ("conversationId","userId","role","lastReadAt","joinedAt") VALUES (?, ?, ?, ?, ?)',
    ).bind(conversationId, ownerId, "owner", now, now),
  ];
  for (const userId of memberIds) {
    statements.push(
      env.DB.prepare(
        'INSERT OR IGNORE INTO "unitedchat_conversationParticipant" ("conversationId","userId","role","lastReadAt","joinedAt") VALUES (?, ?, ?, ?, ?)',
      ).bind(conversationId, userId, "member", null, now),
    );
  }

  const results = await env.DB.batch(statements);
  if (results.some((result) => !result.success)) {
    return { ok: false, status: 500, error: "Không tạo được nhóm." };
  }

  await audit(env, ownerId, "group.create", groupId, displayName);
  return {
    ok: true,
    group: {
      groupId,
      conversationId,
      ownerUserId: ownerId,
      displayName,
      description,
      avatarFileId: null,
      coverFileId: null,
      theme: "default",
      status: "active",
      requireOwnerApproval,
      allowMemberChat,
      createdAt: now,
      updatedAt: now,
    },
  };
}

export async function deleteGroup(env: AppEnv, group: GroupRow): Promise<void> {
  const results = await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM "unitedchat_meetingParticipant" WHERE "meetingId" IN (SELECT "id" FROM "unitedchat_meeting" WHERE "conversationId" = ?)',
    ).bind(group.conversationId),
    env.DB.prepare(
      'DELETE FROM "unitedchat_meeting" WHERE "conversationId" = ?',
    ).bind(group.conversationId),
    env.DB.prepare(
      'DELETE FROM "unitedchat_fileShare" WHERE "conversationId" = ?',
    ).bind(group.conversationId),
    env.DB.prepare(
      'DELETE FROM "unitedchat_groupSpaceJoinRequest" WHERE "groupId" = ?',
    ).bind(group.groupId),
    env.DB.prepare(
      'DELETE FROM "unitedchat_conversationParticipant" WHERE "conversationId" = ?',
    ).bind(group.conversationId),
    env.DB.prepare(
      'DELETE FROM "unitedchat_groupSpace" WHERE "groupId" = ?',
    ).bind(group.groupId),
    env.DB.prepare(
      'DELETE FROM "unitedchat_conversation" WHERE "id" = ?',
    ).bind(group.conversationId),
  ]);
  if (results.some((result) => !result.success)) {
    throw new Error("Không xoá được nhóm.");
  }
  await purgeConversationRoom(env, group.conversationId);
}

export async function deleteOwnedGroupsForUser(
  env: AppEnv,
  userId: string,
): Promise<void> {
  const rows = await env.DB.prepare(
    'SELECT "groupId","conversationId","ownerUserId","displayName","description","avatarFileId","coverFileId","theme","status","requireOwnerApproval","allowMemberChat","createdAt","updatedAt" FROM "unitedchat_groupSpace" WHERE "ownerUserId" = ?',
  )
    .bind(userId)
    .all<GroupRow>();
  for (const group of rows.results) {
    await deleteGroup(env, group);
  }
}
