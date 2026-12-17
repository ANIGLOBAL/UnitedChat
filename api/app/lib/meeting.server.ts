import {
  getConversationAccess,
  type ConversationAccess,
  type ConversationActor,
} from "./conversation.server";
import type { AppEnv } from "./env";

const MEETING_PROVIDER = "jitsi";
const MEETING_DOMAIN = "meet.jit.si";
const PRESENCE_TIMEOUT_MS = 90_000;
const ENDED_HISTORY_MS = 24 * 60 * 60 * 1000;
const ROOM_ID_ALPHABET =
  "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const JITSI_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CONNECTION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

type MeetingRow = {
  id: string;
  conversationId: string;
  provider: string;
  roomId: string;
  roomPassword: string;
  hostUserId: string | null;
  maxParticipants: number;
  status: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  endReason: string | null;
};

type ParticipantRow = {
  meetingId: string;
  userId: string;
  role: string;
  status: string;
  connectionId: string;
  jitsiId: string | null;
  audioMuted: number;
  videoMuted: number;
  screenSharing: number;
  joinedAt: string;
  lastSeenAt: string;
  leftAt: string | null;
  removedByUserId: string | null;
};

type ActiveParticipantRow = ParticipantRow & {
  name: string;
  username: string;
  image: string | null;
};

type JsonObject = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function meetingLimitForPlan(plan: unknown): number {
  if (plan === "premium") return 30;
  if (plan === "basic") return 10;
  return 5;
}

function randomRoomId(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let value = "";
  for (const byte of bytes) {
    value += ROOM_ID_ALPHABET[byte % ROOM_ID_ALPHABET.length];
  }
  return `uc-${value}`;
}

function randomRoomPassword(): string {
  const bytes = new Uint8Array(14);
  crypto.getRandomValues(bytes);
  let value = "";
  for (const byte of bytes) {
    value += ROOM_ID_ALPHABET[byte % ROOM_ID_ALPHABET.length];
  }
  return value;
}

function errorResponse(
  status: number,
  error: string,
  code?: string,
  extra?: JsonObject,
): Response {
  return Response.json({ error, ...(code ? { code } : {}), ...extra }, { status });
}

function readJson(request: Request): Promise<JsonObject | null> {
  return request
    .text()
    .then((text) => {
      if (!text.trim()) return {};
      try {
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        return value as JsonObject;
      } catch {
        return null;
      }
    })
    .catch(() => null);
}

async function userMeetingLimit(env: AppEnv, userId: string): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT "plan","status" FROM "unitedchat_user" WHERE "id" = ? LIMIT 1',
  )
    .bind(userId)
    .first<{ plan: string; status: string }>();
  if (!row || row.status !== "active") return meetingLimitForPlan("free");
  return meetingLimitForPlan(row.plan);
}

async function getMeetingById(
  env: AppEnv,
  meetingId: string,
): Promise<MeetingRow | null> {
  return (
    (await env.DB.prepare(
      `SELECT "id","conversationId","provider","roomId","roomPassword","hostUserId",
              "maxParticipants","status","createdByUserId","createdAt","updatedAt",
              "endedAt","endReason"
         FROM "unitedchat_meeting" WHERE "id" = ? LIMIT 1`,
    )
      .bind(meetingId)
      .first<MeetingRow>()) ?? null
  );
}

async function getActiveMeetingForConversation(
  env: AppEnv,
  conversationId: string,
): Promise<MeetingRow | null> {
  return (
    (await env.DB.prepare(
      `SELECT "id","conversationId","provider","roomId","roomPassword","hostUserId",
              "maxParticipants","status","createdByUserId","createdAt","updatedAt",
              "endedAt","endReason"
         FROM "unitedchat_meeting"
        WHERE "conversationId" = ? AND "status" = 'active'
        LIMIT 1`,
    )
      .bind(conversationId)
      .first<MeetingRow>()) ?? null
  );
}

async function getLatestEndedMeeting(
  env: AppEnv,
  conversationId: string,
): Promise<MeetingRow | null> {
  const cutoff = new Date(Date.now() - ENDED_HISTORY_MS).toISOString();
  return (
    (await env.DB.prepare(
      `SELECT "id","conversationId","provider","roomId","roomPassword","hostUserId",
              "maxParticipants","status","createdByUserId","createdAt","updatedAt",
              "endedAt","endReason"
         FROM "unitedchat_meeting"
        WHERE "conversationId" = ? AND "status" = 'ended' AND "endedAt" >= ?
        ORDER BY "endedAt" DESC LIMIT 1`,
    )
      .bind(conversationId, cutoff)
      .first<MeetingRow>()) ?? null
  );
}

async function getParticipantRow(
  env: AppEnv,
  meetingId: string,
  userId: string,
): Promise<ParticipantRow | null> {
  return (
    (await env.DB.prepare(
      `SELECT "meetingId","userId","role","status","connectionId","jitsiId",
              "audioMuted","videoMuted","screenSharing","joinedAt","lastSeenAt",
              "leftAt","removedByUserId"
         FROM "unitedchat_meetingParticipant"
        WHERE "meetingId" = ? AND "userId" = ? LIMIT 1`,
    )
      .bind(meetingId, userId)
      .first<ParticipantRow>()) ?? null
  );
}

async function listActiveParticipants(
  env: AppEnv,
  meetingId: string,
  cutoff: string,
): Promise<ActiveParticipantRow[]> {
  const result = await env.DB.prepare(
    `SELECT mp."meetingId", mp."userId", mp."role", mp."status", mp."connectionId",
            mp."jitsiId", mp."audioMuted", mp."videoMuted", mp."screenSharing",
            mp."joinedAt", mp."lastSeenAt", mp."leftAt", mp."removedByUserId",
            u."name", u."username", u."image"
       FROM "unitedchat_meetingParticipant" AS mp
       JOIN "unitedchat_user" AS u ON u."id" = mp."userId"
      WHERE mp."meetingId" = ? AND mp."status" = 'joined' AND mp."lastSeenAt" >= ?
      ORDER BY mp."joinedAt" ASC, mp."userId" ASC`,
  )
    .bind(meetingId, cutoff)
    .all<ActiveParticipantRow>();
  return result.results;
}

async function endMeeting(
  env: AppEnv,
  meetingId: string,
  reason: string,
): Promise<MeetingRow> {
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE "unitedchat_meeting"
          SET "status" = 'ended', "endedAt" = ?, "updatedAt" = ?, "endReason" = ?
        WHERE "id" = ? AND "status" = 'active'`,
    ).bind(now, now, reason, meetingId),
    env.DB.prepare(
      `UPDATE "unitedchat_meetingParticipant"
          SET "status" = 'left', "leftAt" = ?, "screenSharing" = 0
        WHERE "meetingId" = ? AND "status" IN ('joined', 'disconnected')`,
    ).bind(now, meetingId),
  ]);
  const meeting = await getMeetingById(env, meetingId);
  if (!meeting) throw new Error("Meeting row missing after end.");
  return meeting;
}

type ReconciledMeeting = {
  meeting: MeetingRow;
  active: ActiveParticipantRow[];
};

async function reconcileMeeting(
  env: AppEnv,
  meeting: MeetingRow,
): Promise<ReconciledMeeting> {
  if (meeting.status !== "active") return { meeting, active: [] };
  const now = new Date();
  const nowValue = now.toISOString();
  const cutoff = new Date(now.getTime() - PRESENCE_TIMEOUT_MS).toISOString();

  const conversation = await env.DB.prepare(
    `SELECT c."kind", g."status" AS groupStatus
       FROM "unitedchat_conversation" AS c
       LEFT JOIN "unitedchat_groupSpace" AS g ON g."conversationId" = c."id"
      WHERE c."id" = ? LIMIT 1`,
  )
    .bind(meeting.conversationId)
    .first<{ kind: string; groupStatus: string | null }>();
  if (!conversation) {
    const ended = await endMeeting(env, meeting.id, "conversation_deleted");
    return { meeting: ended, active: [] };
  }
  if (conversation.kind === "group" && conversation.groupStatus !== "active") {
    const ended = await endMeeting(env, meeting.id, "group_suspended");
    return { meeting: ended, active: [] };
  }

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE "unitedchat_meetingParticipant"
          SET "status" = 'disconnected', "leftAt" = ?, "screenSharing" = 0
        WHERE "meetingId" = ? AND "status" = 'joined' AND "lastSeenAt" < ?`,
    ).bind(nowValue, meeting.id, cutoff),
    env.DB.prepare(
      `UPDATE "unitedchat_meetingParticipant"
          SET "status" = 'removed', "leftAt" = ?, "screenSharing" = 0
        WHERE "meetingId" = ? AND "status" = 'joined'
          AND NOT EXISTS (
            SELECT 1
              FROM "unitedchat_conversationParticipant" AS cp
              JOIN "unitedchat_user" AS u ON u."id" = cp."userId"
             WHERE cp."conversationId" = ? AND cp."userId" = "unitedchat_meetingParticipant"."userId"
               AND u."status" = 'active'
          )`,
    ).bind(nowValue, meeting.id, meeting.conversationId),
  ]);

  let active = await listActiveParticipants(env, meeting.id, cutoff);
  if (active.length === 0) {
    const ended = await endMeeting(env, meeting.id, "no_participants");
    return { meeting: ended, active: [] };
  }

  const hostStillActive = active.some((row) => row.userId === meeting.hostUserId);
  if (!hostStillActive) {
    const nextHost = active[0];
    const limit = await userMeetingLimit(env, nextHost.userId);
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE "unitedchat_meetingParticipant" SET "role" = 'participant'
          WHERE "meetingId" = ? AND "role" = 'host' AND "userId" != ?`,
      ).bind(meeting.id, nextHost.userId),
      env.DB.prepare(
        `UPDATE "unitedchat_meetingParticipant" SET "role" = 'host'
          WHERE "meetingId" = ? AND "userId" = ?`,
      ).bind(meeting.id, nextHost.userId),
      env.DB.prepare(
        `UPDATE "unitedchat_meeting"
            SET "hostUserId" = ?, "maxParticipants" = ?, "updatedAt" = ?
          WHERE "id" = ? AND "status" = 'active'`,
      ).bind(nextHost.userId, limit, nowValue, meeting.id),
    ]);
    const updated = await getMeetingById(env, meeting.id);
    if (!updated) throw new Error("Meeting row missing after host transfer.");
    active = await listActiveParticipants(env, meeting.id, cutoff);
    return { meeting: updated, active };
  }

  const limit = await userMeetingLimit(
    env,
    active.find((row) => row.userId === meeting.hostUserId)!.userId,
  );
  if (limit !== meeting.maxParticipants) {
    await env.DB.prepare(
      `UPDATE "unitedchat_meeting"
          SET "maxParticipants" = ?, "updatedAt" = ?
        WHERE "id" = ? AND "status" = 'active'`,
    )
      .bind(limit, nowValue, meeting.id)
      .run();
    meeting = { ...meeting, maxParticipants: limit, updatedAt: nowValue };
  }
  return { meeting, active };
}

function publicMeeting(meeting: MeetingRow, active: ActiveParticipantRow[]) {
  if (meeting.status !== "active") {
    return {
      id: meeting.id,
      provider: meeting.provider,
      status: "ended" as const,
      hostUserId: meeting.hostUserId,
      maxParticipants: meeting.maxParticipants,
      participantCount: 0,
      createdAt: meeting.createdAt,
      endedAt: meeting.endedAt,
      endReason: meeting.endReason,
      isHost: false,
      participants: [] as Array<ReturnType<typeof publicParticipant>>,
    };
  }
  return {
    id: meeting.id,
    provider: meeting.provider,
    status: "active" as const,
    hostUserId: meeting.hostUserId,
    maxParticipants: meeting.maxParticipants,
    participantCount: active.length,
    createdAt: meeting.createdAt,
    endedAt: null,
    endReason: null,
    isHost: false,
    participants: active.map((row) => publicParticipant(row, meeting)),
  };
}

function publicParticipant(row: ActiveParticipantRow, meeting: MeetingRow) {
  const isHost = row.userId === meeting.hostUserId;
  return {
    userId: row.userId,
    name: row.name,
    username: row.username,
    image: row.image,
    role: isHost ? ("host" as const) : ("participant" as const),
    isHost,
    audioMuted: Boolean(row.audioMuted),
    videoMuted: Boolean(row.videoMuted),
    screenSharing: Boolean(row.screenSharing),
    jitsiId: row.jitsiId,
  };
}

function meetingForViewer(
  meeting: MeetingRow,
  active: ActiveParticipantRow[],
  viewerId: string,
) {
  const view = publicMeeting(meeting, active);
  view.isHost = meeting.status === "active" && meeting.hostUserId === viewerId;
  return view;
}

function mediaFor(meeting: MeetingRow, displayName: string) {
  return {
    provider: MEETING_PROVIDER,
    domain: MEETING_DOMAIN,
    roomName: meeting.roomId,
    password: meeting.roomPassword,
    displayName,
    startWithAudioMuted: true,
    startWithVideoMuted: true,
  };
}

function endedSummary(meeting: MeetingRow | null) {
  if (!meeting) return null;
  return {
    id: meeting.id,
    provider: meeting.provider,
    status: "ended" as const,
    hostUserId: meeting.hostUserId,
    maxParticipants: meeting.maxParticipants,
    participantCount: 0,
    createdAt: meeting.createdAt,
    endedAt: meeting.endedAt,
    endReason: meeting.endReason,
    isHost: false,
    participants: [] as Array<ReturnType<typeof publicParticipant>>,
  };
}

async function authorizeConversation(
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
  allowSuspended: boolean,
): Promise<
  | { ok: true; access: ConversationAccess }
  | { ok: false; response: Response }
> {
  if (!conversationId) {
    return { ok: false, response: errorResponse(404, "Not found.") };
  }
  const access = await getConversationAccess(env, conversationId, actor.id);
  if (!access) {
    return { ok: false, response: errorResponse(404, "Not found.") };
  }
  if (
    access.kind === "group" &&
    access.group &&
    access.group.status !== "active" &&
    !allowSuspended
  ) {
    return {
      ok: false,
      response: errorResponse(
        423,
        "Nhóm đang bị tạm ngưng nên không thể sử dụng Meeting.",
        "group_suspended",
      ),
    };
  }
  return { ok: true, access };
}

export async function handleMeetingCollection(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
): Promise<Response> {
  if (request.method === "GET") {
    const auth = await authorizeConversation(env, conversationId, actor, true);
    if (!auth.ok) return auth.response;
    const limit = await userMeetingLimit(env, actor.id);
    const activeMeeting = await getActiveMeetingForConversation(env, conversationId);
    if (activeMeeting) {
      const reconciled = await reconcileMeeting(env, activeMeeting);
      if (reconciled.meeting.status === "active") {
        const selfRow = await getParticipantRow(env, reconciled.meeting.id, actor.id);
        const selfStatus = selfRow?.status ?? "none";
        const view = meetingForViewer(reconciled.meeting, reconciled.active, actor.id);
        return Response.json({
          meeting: {
            ...view,
            selfStatus,
            canJoin:
              selfStatus !== "removed" &&
              (selfStatus === "joined" || reconciled.active.length < reconciled.meeting.maxParticipants),
          },
          lastEnded: null,
          limit,
          serverTime: nowIso(),
        });
      }
    }
    const ended = await getLatestEndedMeeting(env, conversationId);
    return Response.json({
      meeting: null,
      lastEnded: endedSummary(ended),
      limit,
      serverTime: nowIso(),
    });
  }

  if (request.method !== "POST") {
    return errorResponse(405, "Method not allowed.");
  }
  const auth = await authorizeConversation(env, conversationId, actor, false);
  if (!auth.ok) return auth.response;

  const existing = await getActiveMeetingForConversation(env, conversationId);
  if (existing) {
    const reconciled = await reconcileMeeting(env, existing);
    if (reconciled.meeting.status === "active") {
      return errorResponse(409, "Cuộc trò chuyện đang có Meeting.", "meeting_exists", {
        meeting: meetingForViewer(reconciled.meeting, reconciled.active, actor.id),
      });
    }
  }

  const limit = await userMeetingLimit(env, actor.id);
  const now = nowIso();
  const meetingId = crypto.randomUUID();
  const connectionId = crypto.randomUUID();
  const displayName = (actor.name || actor.username || "Người dùng").slice(0, 80);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const roomId = randomRoomId();
    const roomPassword = randomRoomPassword();
    try {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO "unitedchat_meeting" (
             "id","conversationId","provider","roomId","roomPassword","hostUserId",
             "maxParticipants","status","createdByUserId","createdAt","updatedAt",
             "endedAt","endReason"
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL)`,
        ).bind(
          meetingId,
          conversationId,
          MEETING_PROVIDER,
          roomId,
          roomPassword,
          actor.id,
          limit,
          actor.id,
          now,
          now,
        ),
        env.DB.prepare(
          `INSERT INTO "unitedchat_meetingParticipant" (
             "meetingId","userId","role","status","connectionId","jitsiId",
             "audioMuted","videoMuted","screenSharing","joinedAt","lastSeenAt",
             "leftAt","removedByUserId"
           ) VALUES (?, ?, 'host', 'joined', ?, NULL, 1, 1, 0, ?, ?, NULL, NULL)`,
        ).bind(meetingId, actor.id, connectionId, now, now),
      ]);
      const meeting = await getMeetingById(env, meetingId);
      if (!meeting) return errorResponse(500, "Không tạo được Meeting.");
      return Response.json(
        {
          ok: true,
          created: true,
          meeting: {
            ...meetingForViewer(meeting, [
              {
                meetingId: meeting.id,
                userId: actor.id,
                role: "host",
                status: "joined",
                connectionId,
                jitsiId: null,
                audioMuted: 1,
                videoMuted: 1,
                screenSharing: 0,
                joinedAt: now,
                lastSeenAt: now,
                leftAt: null,
                removedByUserId: null,
                name: actor.name ?? "",
                username: actor.username ?? "",
                image: actor.image ?? null,
              },
            ], actor.id),
          },
          participant: { userId: actor.id, connectionId, role: "host" },
          media: mediaFor(meeting, displayName),
        },
        { status: 201 },
      );
    } catch (error) {
      const live = await getActiveMeetingForConversation(env, conversationId);
      if (live) {
        const reconciled = await reconcileMeeting(env, live);
        if (reconciled.meeting.status === "active") {
          return errorResponse(409, "Cuộc trò chuyện đang có Meeting.", "meeting_exists", {
            meeting: meetingForViewer(reconciled.meeting, reconciled.active, actor.id),
          });
        }
      }
      if (attempt === 2) {
        console.error("meeting_create_failed", error);
        return errorResponse(500, "Không tạo được Meeting.");
      }
    }
  }
  return errorResponse(500, "Không tạo được Meeting.");
}

async function handleJoin(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  const auth = await authorizeConversation(env, conversationId, actor, false);
  if (!auth.ok) return auth.response;

  const found = await getActiveMeetingForConversation(env, conversationId);
  if (!found) return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended");
  const reconciled = await reconcileMeeting(env, found);
  if (reconciled.meeting.status !== "active") {
    return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended");
  }
  const { meeting } = reconciled;
  const existing = await getParticipantRow(env, meeting.id, actor.id);
  if (existing?.status === "removed") {
    return errorResponse(403, "Bạn đã bị chủ phòng loại khỏi Meeting.", "removed");
  }

  const now = nowIso();
  const connectionId = crypto.randomUUID();
  if (existing) {
    if (existing.status === "joined") {
      await env.DB.prepare(
        `UPDATE "unitedchat_meetingParticipant"
            SET "connectionId" = ?, "jitsiId" = NULL, "lastSeenAt" = ?,
                "audioMuted" = 1, "videoMuted" = 1, "screenSharing" = 0
          WHERE "meetingId" = ? AND "userId" = ? AND "status" = 'joined'`,
      )
        .bind(connectionId, now, meeting.id, actor.id)
        .run();
    } else {
      const update = await env.DB.prepare(
        `UPDATE "unitedchat_meetingParticipant"
            SET "status" = 'joined', "connectionId" = ?, "jitsiId" = NULL,
                "audioMuted" = 1, "videoMuted" = 1, "screenSharing" = 0,
                "joinedAt" = ?, "lastSeenAt" = ?, "leftAt" = NULL
          WHERE "meetingId" = ? AND "userId" = ? AND "status" IN ('left', 'disconnected')
            AND (SELECT COUNT(*) FROM "unitedchat_meetingParticipant"
                  WHERE "meetingId" = ? AND "status" = 'joined')
                < (SELECT "maxParticipants" FROM "unitedchat_meeting"
                    WHERE "id" = ? AND "status" = 'active')`,
      )
        .bind(connectionId, now, now, meeting.id, actor.id, meeting.id, meeting.id)
        .run();
      if (!update.meta.changes) {
        return errorResponse(409, "Meeting đã đủ người tham gia.", "meeting_full", {
          maxParticipants: meeting.maxParticipants,
          participantCount: reconciled.active.length,
        });
      }
    }
  } else {
    const insert = await env.DB.prepare(
      `INSERT INTO "unitedchat_meetingParticipant" (
         "meetingId","userId","role","status","connectionId","jitsiId",
         "audioMuted","videoMuted","screenSharing","joinedAt","lastSeenAt",
         "leftAt","removedByUserId"
       )
       SELECT ?, ?, 'participant', 'joined', ?, NULL, 1, 1, 0, ?, ?, NULL, NULL
        WHERE NOT EXISTS (
                SELECT 1 FROM "unitedchat_meetingParticipant"
                 WHERE "meetingId" = ? AND "userId" = ?
              )
          AND (SELECT COUNT(*) FROM "unitedchat_meetingParticipant"
                WHERE "meetingId" = ? AND "status" = 'joined')
              < (SELECT "maxParticipants" FROM "unitedchat_meeting"
                  WHERE "id" = ? AND "status" = 'active')`,
    )
      .bind(
        meeting.id,
        actor.id,
        connectionId,
        now,
        now,
        meeting.id,
        actor.id,
        meeting.id,
        meeting.id,
      )
      .run();
    if (!insert.meta.changes) {
      const after = await reconcileMeeting(env, meeting);
      if (after.meeting.status !== "active") {
        return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended");
      }
      return errorResponse(409, "Meeting đã đủ người tham gia.", "meeting_full", {
        maxParticipants: after.meeting.maxParticipants,
        participantCount: after.active.length,
      });
    }
  }

  const after = await reconcileMeeting(env, meeting);
  if (after.meeting.status !== "active") {
    return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended");
  }
  const row = after.active.find((item) => item.userId === actor.id);
  if (!row) {
    return errorResponse(409, "Không thể tham gia Meeting.", "join_failed");
  }
  const view = meetingForViewer(after.meeting, after.active, actor.id);
  view.isHost = after.meeting.hostUserId === actor.id;
  return Response.json({
    ok: true,
    created: false,
    meeting: view,
    participant: {
      userId: actor.id,
      connectionId,
      role: row.userId === after.meeting.hostUserId ? "host" : "participant",
    },
    media: mediaFor(after.meeting, (actor.name || actor.username || "Người dùng").slice(0, 80)),
  });
}

async function handleHeartbeat(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  const body = await readJson(request);
  if (!body) return errorResponse(400, "Invalid data.");
  const connectionId =
    typeof body.connectionId === "string" ? body.connectionId.trim() : "";
  if (!CONNECTION_ID_PATTERN.test(connectionId)) {
    return errorResponse(400, "connectionId không hợp lệ.");
  }
  const auth = await authorizeConversation(env, conversationId, actor, true);
  if (!auth.ok) return auth.response;

  const found = await getActiveMeetingForConversation(env, conversationId);
  if (!found) {
    const ended = await getLatestEndedMeeting(env, conversationId);
    return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended", {
      meeting: endedSummary(ended),
    });
  }
  const reconciled = await reconcileMeeting(env, found);
  if (reconciled.meeting.status !== "active") {
    return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended", {
      meeting: endedSummary(reconciled.meeting),
    });
  }
  const { meeting } = reconciled;
  const row = await getParticipantRow(env, meeting.id, actor.id);
  if (!row) {
    return errorResponse(409, "Bạn chưa tham gia Meeting.", "not_joined");
  }
  if (row.status === "removed") {
    return errorResponse(403, "Bạn đã bị chủ phòng loại khỏi Meeting.", "removed");
  }
  if (row.status !== "joined") {
    return errorResponse(410, "Bạn không còn trong Meeting.", "not_joined");
  }
  if (row.connectionId !== connectionId) {
    return errorResponse(
      409,
      "Phiên tham gia đã được thay thế bởi thiết bị khác.",
      "connection_superseded",
    );
  }

  const jitsiId =
    typeof body.jitsiId === "string" && JITSI_ID_PATTERN.test(body.jitsiId)
      ? body.jitsiId
      : body.jitsiId === null || body.jitsiId === undefined
        ? row.jitsiId
        : "";
  if (body.jitsiId !== undefined && body.jitsiId !== null && jitsiId === "") {
    return errorResponse(400, "jitsiId không hợp lệ.");
  }

  const audioMuted =
    typeof body.audioMuted === "boolean" ? (body.audioMuted ? 1 : 0) : row.audioMuted;
  const videoMuted =
    typeof body.videoMuted === "boolean" ? (body.videoMuted ? 1 : 0) : row.videoMuted;
  const screenSharing =
    typeof body.screenSharing === "boolean"
      ? body.screenSharing
        ? 1
        : 0
      : row.screenSharing;
  const now = nowIso();

  await env.DB.prepare(
    `UPDATE "unitedchat_meetingParticipant"
        SET "lastSeenAt" = ?, "jitsiId" = ?, "audioMuted" = ?, "videoMuted" = ?,
            "screenSharing" = ?
      WHERE "meetingId" = ? AND "userId" = ? AND "connectionId" = ? AND "status" = 'joined'`,
  )
    .bind(now, jitsiId, audioMuted, videoMuted, screenSharing, meeting.id, actor.id, connectionId)
    .run();

  const cutoff = new Date(Date.now() - PRESENCE_TIMEOUT_MS).toISOString();
  const active = await listActiveParticipants(env, meeting.id, cutoff);
  return Response.json({
    ok: true,
    meeting: meetingForViewer(meeting, active, actor.id),
    serverTime: now,
  });
}

async function handleLeave(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  const body = await readJson(request);
  if (!body) return errorResponse(400, "Invalid data.");
  const connectionId =
    typeof body.connectionId === "string" ? body.connectionId.trim() : "";
  if (!CONNECTION_ID_PATTERN.test(connectionId)) {
    return errorResponse(400, "connectionId không hợp lệ.");
  }
  const auth = await authorizeConversation(env, conversationId, actor, true);
  if (!auth.ok) return auth.response;

  const found = await getActiveMeetingForConversation(env, conversationId);
  if (!found) return Response.json({ ok: true, ended: true, newHost: null });
  const reconciled = await reconcileMeeting(env, found);
  if (reconciled.meeting.status !== "active") {
    return Response.json({
      ok: true,
      ended: true,
      newHost: null,
      meeting: endedSummary(reconciled.meeting),
    });
  }
  const { meeting } = reconciled;
  const row = await getParticipantRow(env, meeting.id, actor.id);
  if (row?.status === "removed") {
    return errorResponse(403, "Bạn đã bị chủ phòng loại khỏi Meeting.", "removed");
  }
  if (!row || row.status !== "joined") {
    return Response.json({ ok: true, ended: false, newHost: null });
  }
  if (row.connectionId !== connectionId) {
    return errorResponse(
      409,
      "Phiên tham gia đã được thay thế bởi thiết bị khác.",
      "connection_superseded",
    );
  }

  const now = nowIso();
  await env.DB.prepare(
    `UPDATE "unitedchat_meetingParticipant"
        SET "status" = 'left', "leftAt" = ?, "screenSharing" = 0
      WHERE "meetingId" = ? AND "userId" = ? AND "connectionId" = ? AND "status" = 'joined'`,
  )
    .bind(now, meeting.id, actor.id, connectionId)
    .run();

  const wasHost = meeting.hostUserId === actor.id;
  const updated = await reconcileMeeting(env, meeting);
  if (updated.meeting.status !== "active") {
    return Response.json({
      ok: true,
      ended: true,
      newHost: null,
      meeting: endedSummary(updated.meeting),
    });
  }
  let newHost: {
    userId: string;
    name: string;
    username: string;
    jitsiId: string | null;
  } | null = null;
  if (wasHost && updated.meeting.hostUserId && updated.meeting.hostUserId !== actor.id) {
    const host = updated.active.find((item) => item.userId === updated.meeting.hostUserId);
    if (host) {
      newHost = {
        userId: host.userId,
        name: host.name,
        username: host.username,
        jitsiId: host.jitsiId,
      };
    }
  }
  return Response.json({
    ok: true,
    ended: false,
    newHost,
    meeting: meetingForViewer(updated.meeting, updated.active, actor.id),
  });
}

async function handleEnd(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  const auth = await authorizeConversation(env, conversationId, actor, true);
  if (!auth.ok) return auth.response;

  const found = await getActiveMeetingForConversation(env, conversationId);
  if (!found) return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended");
  const reconciled = await reconcileMeeting(env, found);
  if (reconciled.meeting.status !== "active") {
    return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended", {
      meeting: endedSummary(reconciled.meeting),
    });
  }
  if (reconciled.meeting.hostUserId !== actor.id) {
    return errorResponse(403, "Chỉ chủ phòng được kết thúc Meeting.", "not_host");
  }
  const ended = await endMeeting(env, reconciled.meeting.id, "host_ended");
  return Response.json({ ok: true, ended: true, meeting: endedSummary(ended) });
}

async function handleParticipantAction(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor,
  targetUserId: string,
  action: string,
): Promise<Response> {
  if (request.method !== "POST") return errorResponse(405, "Method not allowed.");
  const auth = await authorizeConversation(env, conversationId, actor, true);
  if (!auth.ok) return auth.response;

  const found = await getActiveMeetingForConversation(env, conversationId);
  if (!found) return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended");
  const reconciled = await reconcileMeeting(env, found);
  if (reconciled.meeting.status !== "active") {
    return errorResponse(410, "Meeting đã kết thúc.", "meeting_ended");
  }
  const { meeting } = reconciled;
  if (meeting.hostUserId !== actor.id) {
    return errorResponse(403, "Chỉ chủ phòng được quản lý người tham gia.", "not_host");
  }
  if (!targetUserId) return errorResponse(400, "Thiếu người tham gia.");
  if (targetUserId === actor.id) {
    return errorResponse(400, "Không thể tự quản lý chính mình từ xa.");
  }
  const target = reconciled.active.find((row) => row.userId === targetUserId);
  if (!target) {
    return errorResponse(404, "Người tham gia không còn trong Meeting.", "not_found");
  }

  if (action === "mute") {
    const body = await readJson(request);
    if (!body) return errorResponse(400, "Invalid data.");
    const mediaType =
      body.mediaType === "audio" || body.mediaType === "video"
        ? body.mediaType
        : null;
    if (!mediaType) return errorResponse(400, "mediaType phải là audio hoặc video.");
    if (!target.jitsiId) {
      return errorResponse(
        409,
        "Người tham gia chưa kết nối Jitsi.",
        "participant_not_ready",
      );
    }
    return Response.json({
      ok: true,
      command: {
        type: "mute",
        mediaType,
        userId: target.userId,
        jitsiId: target.jitsiId,
      },
    });
  }

  if (action === "kick") {
    if (!target.jitsiId) {
      return errorResponse(
        409,
        "Người tham gia chưa kết nối Jitsi.",
        "participant_not_ready",
      );
    }
    const now = nowIso();
    const update = await env.DB.prepare(
      `UPDATE "unitedchat_meetingParticipant"
          SET "status" = 'removed', "leftAt" = ?, "removedByUserId" = ?, "screenSharing" = 0
        WHERE "meetingId" = ? AND "userId" = ? AND "status" = 'joined'`,
    )
      .bind(now, actor.id, meeting.id, target.userId)
      .run();
    if (!update.meta.changes) {
      return errorResponse(404, "Người tham gia không còn trong Meeting.", "not_found");
    }
    return Response.json({
      ok: true,
      command: {
        type: "kick",
        userId: target.userId,
        jitsiId: target.jitsiId,
      },
    });
  }

  return errorResponse(404, "Không hỗ trợ thao tác này.");
}

export async function handleMeetingSplat(
  request: Request,
  env: AppEnv,
  conversationId: string,
  actor: ConversationActor | null,
  splat: string,
): Promise<Response> {
  if (!actor) return errorResponse(401, "Sign in first.");
  const parts = splat
    .split("/")
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  const action = parts.length === 1 ? parts[0] : "";

  if (action === "join") return handleJoin(request, env, conversationId, actor);
  if (action === "heartbeat") return handleHeartbeat(request, env, conversationId, actor);
  if (action === "leave") return handleLeave(request, env, conversationId, actor);
  if (action === "end") return handleEnd(request, env, conversationId, actor);
  if (parts.length === 3 && parts[0] === "participants") {
    return handleParticipantAction(
      request,
      env,
      conversationId,
      actor,
      parts[1],
      parts[2],
    );
  }
  return errorResponse(404, "Not found.");
}
