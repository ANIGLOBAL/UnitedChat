import { apiBase, storedAuthToken } from "./api";

export type MeetingMediaConfig = {
  provider: "jitsi";
  domain: string;
  roomName: string;
  password: string;
  displayName: string;
  startWithAudioMuted: boolean;
  startWithVideoMuted: boolean;
};

export type MeetingParticipant = {
  userId: string;
  name: string;
  username: string;
  image: string | null;
  role: "host" | "participant";
  isHost: boolean;
  audioMuted: boolean;
  videoMuted: boolean;
  screenSharing: boolean;
  jitsiId: string | null;
};

export type MeetingView = {
  id: string;
  provider: string;
  status: "active" | "ended";
  hostUserId: string | null;
  maxParticipants: number;
  participantCount: number;
  createdAt: string;
  endedAt: string | null;
  endReason: string | null;
  isHost: boolean;
  participants: MeetingParticipant[];
  selfStatus?: "joined" | "left" | "disconnected" | "removed" | "none";
  canJoin?: boolean;
};

export type MeetingStateResponse = {
  meeting: MeetingView | null;
  lastEnded: MeetingView | null;
  limit: number;
  serverTime: string;
};

export type MeetingSessionResponse = {
  ok: true;
  created?: boolean;
  meeting: MeetingView;
  participant: {
    userId: string;
    connectionId: string;
    role: "host" | "participant";
  };
  media: MeetingMediaConfig;
};

export type MeetingPayload = {
  error?: string;
  code?: string;
  meeting?: MeetingView | null;
  maxParticipants?: number;
  participantCount?: number;
  newHost?: {
    userId: string;
    name: string;
    username: string;
    jitsiId: string | null;
  } | null;
  ended?: boolean;
  command?: {
    type: "mute" | "kick";
    mediaType?: "audio" | "video";
    userId: string;
    jitsiId: string;
  };
};

export type MeetingRequestResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; code: string | null; payload: MeetingPayload | null };

export function meetingPath(conversationId: string, suffix = "") {
  return `/api/conversations/${encodeURIComponent(conversationId)}/meeting${suffix}`;
}

export async function meetingRequest<T = MeetingPayload>(
  path: string,
  init?: RequestInit,
): Promise<MeetingRequestResult<T>> {
  const headers = new Headers(init?.headers);
  if (init?.body && typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const token = storedAuthToken();
  if (token) headers.set("authorization", `Bearer ${token}`);

  let response: Response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      credentials: "include",
      ...init,
      headers,
    });
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.",
      code: null,
      payload: null,
    };
  }

  let payload: MeetingPayload | null = null;
  try {
    const value: unknown = await response.json();
    if (value && typeof value === "object") payload = value as MeetingPayload;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error:
        payload?.error ??
        (response.status === 401
          ? "Đăng nhập để tiếp tục."
          : `Lỗi HTTP ${response.status}`),
      code: payload?.code ?? null,
      payload,
    };
  }
  return { ok: true, status: response.status, data: (payload ?? {}) as T };
}

export function formatMeetingDuration(startIso: string, endMs: number) {
  const start = new Date(startIso).getTime();
  if (!Number.isFinite(start)) return "00:00";
  const total = Math.max(0, Math.floor((endMs - start) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function meetingEndReasonLabel(reason: string | null) {
  switch (reason) {
    case "host_ended":
      return "Chủ phòng đã kết thúc cuộc họp.";
    case "no_participants":
      return "Không còn người tham gia.";
    case "group_suspended":
      return "Nhóm đã bị tạm ngưng.";
    case "conversation_deleted":
      return "Cuộc trò chuyện đã bị xoá.";
    default:
      return reason ? "Cuộc họp đã kết thúc." : "";
  }
}
