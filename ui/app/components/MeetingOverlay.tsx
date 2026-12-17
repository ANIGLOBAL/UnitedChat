import { useEffect, useRef, useState, type ReactNode } from "react";

import type { Attachment, Message, Participant } from "~/lib/api";
import {
  createJitsiProvider,
} from "~/lib/jitsi-provider";
import type {
  LocalMediaState,
  MediaKind,
  MediaProvider,
  MediaRole,
  PermissionMedia,
  PermissionState,
} from "~/lib/media-provider";
import {
  formatMeetingDuration,
  meetingEndReasonLabel,
  meetingPath,
  meetingRequest,
  type MeetingParticipant,
  type MeetingPayload,
  type MeetingRequestResult,
  type MeetingSessionResponse,
  type MeetingView,
} from "~/lib/meeting";
import { Composer, MessageList } from "./chat";
import {
  Alert,
  Ban,
  Chat,
  Mic,
  MicOff,
  PhoneOff,
  ScreenShare,
  Users,
  Video,
  VideoOff,
  X,
} from "./icons";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  IconButton,
  Spinner,
  cx,
  useToast,
} from "./ui";

type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "failed";

type TerminalKind = "ended" | "removed" | "superseded" | "error";

type TerminalState = {
  kind: TerminalKind;
  title: string;
  message: string;
  meeting?: MeetingView | null;
};

type PanelTab = "chat" | "people";

type ConfirmState =
  | { kind: "leave" }
  | { kind: "end" }
  | { kind: "kick"; participant: MeetingParticipant };

type MeetingOverlayProps = {
  conversationId: string;
  initialSession: MeetingSessionResponse;
  conversationTitle: string;
  meId: string;
  messages: Message[];
  people: Participant[];
  showSenderNames: boolean;
  chatBlocked: boolean;
  chatDisabledReason: string | null;
  onSendMessage: (body: string, attachment: Attachment | null) => Promise<boolean>;
  onClose: () => void;
  onStateChanged: () => void;
};

function delay(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

function permissionDeniedMessage(info: {
  media: PermissionMedia;
  state: PermissionState;
  reason?: string;
}) {
  if (info.state !== "denied") return null;
  const label =
    info.media === "audio"
      ? "micro"
      : info.media === "video"
        ? "camera"
        : info.media === "screen"
          ? "chia sẻ màn hình"
          : "thiết bị";
  const reason = (info.reason ?? "").toLowerCase();
  if (reason.includes("user")) {
    return `Bạn đã từ chối quyền truy cập ${label}. Hãy cho phép trong cài đặt trình duyệt rồi thử lại.`;
  }
  if (reason.includes("browser")) {
    return `Trình duyệt đang chặn quyền truy cập ${label}. Hãy kiểm tra cài đặt quyền của trang.`;
  }
  if (reason.includes("os") || reason.includes("system")) {
    return `Hệ điều hành đang chặn quyền truy cập ${label}. Hãy kiểm tra quyền riêng tư của hệ thống.`;
  }
  if (reason.includes("policy") || reason.includes("permission")) {
    return `Chính sách thiết bị hoặc trình duyệt đang chặn quyền truy cập ${label}.`;
  }
  return `Không có quyền truy cập ${label}. Hãy kiểm tra cài đặt trình duyệt rồi thử lại.`;
}

export function MeetingOverlay({
  conversationId,
  initialSession,
  conversationTitle,
  meId,
  messages,
  people,
  showSenderNames,
  chatBlocked,
  chatDisabledReason,
  onSendMessage,
  onClose,
  onStateChanged,
}: MeetingOverlayProps) {
  const toast = useToast();
  const [session, setSession] = useState(initialSession);
  const [meeting, setMeeting] = useState(initialSession.meeting);
  const [terminal, setTerminal] = useState<TerminalState | null>(null);
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>("connecting");
  const [slowConnect, setSlowConnect] = useState(false);
  const [localMedia, setLocalMedia] = useState<LocalMediaState>({
    audioMuted: initialSession.media.startWithAudioMuted,
    videoMuted: initialSession.media.startWithVideoMuted,
    screenSharing: false,
  });
  const [remoteMedia, setRemoteMedia] = useState<
    Record<string, { audioMuted?: boolean; videoMuted?: boolean }>
  >({});
  const [sharingIds, setSharingIds] = useState<string[]>([]);
  const [jitsiRole, setJitsiRole] = useState<MediaRole>("none");
  const [availability, setAvailability] = useState<{ audio: boolean; video: boolean }>({
    audio: true,
    video: true,
  });
  const [permission, setPermission] = useState<{
    media: PermissionMedia;
    state: PermissionState;
    reason?: string;
  } | null>(null);
  const [deviceError, setDeviceError] = useState<{
    media: MediaKind;
    message: string;
  } | null>(null);
  const [providerError, setProviderError] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelTab | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const containerRef = useRef<HTMLDivElement | null>(null);
  const providerRef = useRef<MediaProvider | null>(null);
  const sessionRef = useRef(session);
  const meetingRef = useRef(meeting);
  const terminalRef = useRef<TerminalState | null>(null);
  const closingRef = useRef(false);
  const localRef = useRef(localMedia);
  const jitsiIdRef = useRef<string | null>(null);
  const roleRef = useRef<MediaRole>(jitsiRole);
  const statusRef = useRef<ConnectionStatus>(connectionStatus);
  const heartbeatInFlightRef = useRef(false);
  const heartbeatQueuedRef = useRef(false);
  const rejoinInFlightRef = useRef(false);
  const autoRejoinUsedRef = useRef(false);
  const sendHeartbeatRef = useRef<() => void>(() => undefined);
  const onCloseRef = useRef(onClose);
  const onStateChangedRef = useRef(onStateChanged);
  const toastRef = useRef(toast);

  sessionRef.current = session;
  meetingRef.current = meeting;
  onCloseRef.current = onClose;
  onStateChangedRef.current = onStateChanged;
  toastRef.current = toast;

  function applyMeeting(next: MeetingView) {
    meetingRef.current = next;
    setMeeting(next);
  }

  function applyLocal(next: LocalMediaState) {
    localRef.current = next;
    setLocalMedia(next);
  }

  function applyStatus(next: ConnectionStatus) {
    statusRef.current = next;
    setConnectionStatus(next);
  }

  function enterTerminal(next: TerminalState) {
    if (terminalRef.current) return;
    closingRef.current = true;
    terminalRef.current = next;
    setTerminal(next);
    setProviderError(null);
    setSlowConnect(false);
    applyStatus("failed");
    onStateChangedRef.current();
  }

  function applyFailureTerminal(
    result: Extract<MeetingRequestResult<unknown>, { ok: false }>,
    fallback: string,
  ): boolean {
    if (result.status === 0 || result.status >= 500) return false;
    if (result.code === "removed" || result.status === 403) {
      enterTerminal({
        kind: "removed",
        title: "Bạn đã bị loại khỏi Meeting",
        message: result.error || "Chủ phòng đã loại bạn khỏi cuộc họp này.",
      });
      return true;
    }
    if (result.code === "connection_superseded") {
      enterTerminal({
        kind: "superseded",
        title: "Phiên tham gia đã được thay thế",
        message:
          "Tài khoản của bạn đã tham gia Meeting trên thiết bị hoặc cửa sổ khác.",
      });
      return true;
    }
    if (result.code === "group_suspended" || result.status === 423) {
      enterTerminal({
        kind: "ended",
        title: "Meeting không thể tiếp tục",
        message:
          result.error || "Nhóm đang bị tạm ngưng nên Meeting đã dừng.",
        meeting: result.payload?.meeting ?? null,
      });
      return true;
    }
    if (result.code === "meeting_ended" || result.status === 410) {
      const ended = result.payload?.meeting ?? null;
      enterTerminal({
        kind: "ended",
        title: "Meeting đã kết thúc",
        message:
          (ended?.endReason ? meetingEndReasonLabel(ended.endReason) : "") ||
          result.error ||
          fallback,
        meeting: ended,
      });
      return true;
    }
    if (result.code === "not_joined") {
      enterTerminal({
        kind: "removed",
        title: "Bạn không còn trong Meeting",
        message: result.error || "Phiên tham gia của bạn đã kết thúc.",
      });
      return true;
    }
    if (result.status === 401) {
      enterTerminal({
        kind: "error",
        title: "Phiên đăng nhập đã hết hạn",
        message: result.error || "Hãy đăng nhập lại để tiếp tục sử dụng Meeting.",
      });
      return true;
    }
    return false;
  }

  async function sendHeartbeat() {
    if (terminalRef.current || closingRef.current) return;
    const currentSession = sessionRef.current;
    if (!currentSession) return;
    if (heartbeatInFlightRef.current) {
      heartbeatQueuedRef.current = true;
      return;
    }
    heartbeatInFlightRef.current = true;
    try {
      const result = await meetingRequest<{ meeting: MeetingView }>(
        meetingPath(conversationId, "/heartbeat"),
        {
          method: "POST",
          body: JSON.stringify({
            connectionId: currentSession.participant.connectionId,
            jitsiId: jitsiIdRef.current,
            audioMuted: localRef.current.audioMuted,
            videoMuted: localRef.current.videoMuted,
            screenSharing: localRef.current.screenSharing,
          }),
        },
      );
      if (
        terminalRef.current ||
        sessionRef.current.participant.connectionId !==
          currentSession.participant.connectionId
      ) {
        return;
      }
      if (result.ok) {
        if (result.data.meeting) applyMeeting(result.data.meeting);
        if (statusRef.current === "reconnecting") {
          applyStatus("connected");
        }
        return;
      }
      if (result.status === 0 || result.status >= 500) {
        if (statusRef.current === "connected") applyStatus("reconnecting");
        return;
      }
      applyFailureTerminal(result, "Không thể cập nhật trạng thái Meeting.");
    } finally {
      heartbeatInFlightRef.current = false;
      if (heartbeatQueuedRef.current && !terminalRef.current) {
        heartbeatQueuedRef.current = false;
        sendHeartbeatRef.current();
      }
    }
  }

  async function rejoin(reason: "retry" | "unexpected") {
    if (
      terminalRef.current ||
      closingRef.current ||
      rejoinInFlightRef.current
    ) {
      return false;
    }
    rejoinInFlightRef.current = true;
    setProviderError(null);
    setSlowConnect(false);
    applyStatus(reason === "unexpected" ? "reconnecting" : "connecting");
    try {
      const result = await meetingRequest<MeetingSessionResponse>(
        meetingPath(conversationId, "/join"),
        { method: "POST" },
      );
      if (terminalRef.current || closingRef.current) return false;
      if (!result.ok) {
        if (applyFailureTerminal(result, "Không thể tham gia lại Meeting.")) {
          return false;
        }
        setProviderError(result.error || "Không thể kết nối lại Meeting.");
        applyStatus("failed");
        return false;
      }
      const data = result.data;
      sessionRef.current = data;
      setSession(data);
      applyMeeting(data.meeting);
      applyLocal({
        audioMuted: data.media.startWithAudioMuted,
        videoMuted: data.media.startWithVideoMuted,
        screenSharing: false,
      });
      setRemoteMedia({});
      setSharingIds([]);
      jitsiIdRef.current = null;
      roleRef.current = "none";
      setJitsiRole("none");
      setPermission(null);
      setDeviceError(null);
      setAvailability({ audio: true, video: true });
      applyStatus("connecting");
      return true;
    } finally {
      rejoinInFlightRef.current = false;
    }
  }

  async function retryConnection() {
    if (busy) return;
    setBusy("retry");
    autoRejoinUsedRef.current = false;
    await rejoin("retry");
    setBusy(null);
  }

  async function performLeave() {
    if (busy) return;
    closingRef.current = true;
    setBusy("leave");
    const currentSession = sessionRef.current;
    const currentMeeting = meetingRef.current;
    const wasHost = Boolean(
      currentMeeting.isHost || currentMeeting.hostUserId === meId,
    );
    const provider = providerRef.current;
    const result = await meetingRequest<MeetingPayload>(
      meetingPath(conversationId, "/leave"),
      {
        method: "POST",
        body: JSON.stringify({
          connectionId: currentSession.participant.connectionId,
        }),
      },
    );
    if (terminalRef.current) {
      setBusy(null);
      return;
    }
    if (!result.ok) {
      closingRef.current = false;
      setBusy(null);
      if (!applyFailureTerminal(result, result.error)) {
        toastRef.current.push(result.error, "error");
      }
      return;
    }
    const payload = result.data;
    if (payload.ended) {
      setBusy(null);
      try {
        provider?.hangup();
      } catch {
        // Provider cleanup below removes the iframe.
      }
      enterTerminal({
        kind: "ended",
        title: "Meeting đã kết thúc",
        message:
          (payload.meeting?.endReason
            ? meetingEndReasonLabel(payload.meeting.endReason)
            : "") || "Không còn người tham gia Meeting.",
        meeting: payload.meeting ?? null,
      });
      return;
    }
    if (
      wasHost &&
      payload.newHost?.jitsiId &&
      provider?.getLocalRole() === "moderator"
    ) {
      provider.grantModerator(payload.newHost.jitsiId);
      await delay(350);
      if (payload.newHost.name) {
        toastRef.current.push(
          `Đã chuyển quyền chủ phòng cho ${payload.newHost.name}.`,
          "info",
        );
      }
    }
    try {
      provider?.hangup();
    } catch {
      // Closing the overlay disposes the provider anyway.
    }
    setBusy(null);
    onStateChangedRef.current();
    onCloseRef.current();
  }

  async function performEnd() {
    if (busy) return;
    closingRef.current = true;
    setBusy("end");
    const result = await meetingRequest<MeetingPayload>(
      meetingPath(conversationId, "/end"),
      { method: "POST" },
    );
    if (terminalRef.current) {
      setBusy(null);
      return;
    }
    if (!result.ok) {
      closingRef.current = false;
      setBusy(null);
      if (result.code === "not_host") {
        toastRef.current.push(
          "Bạn không còn là chủ phòng nên không thể kết thúc Meeting.",
          "error",
        );
        onStateChangedRef.current();
        return;
      }
      if (!applyFailureTerminal(result, result.error)) {
        toastRef.current.push(result.error, "error");
      }
      return;
    }
    const provider = providerRef.current;
    try {
      if (provider?.getLocalRole() === "moderator") {
        provider.endForEveryone();
      }
      await delay(250);
      provider?.hangup();
    } catch {
      // The server already ended the meeting; cleanup removes the iframe.
    }
    setBusy(null);
    enterTerminal({
      kind: "ended",
      title: "Meeting đã kết thúc",
      message: "Bạn đã kết thúc Meeting cho mọi người.",
      meeting: result.data.meeting ?? null,
    });
  }

  async function performKick(participant: MeetingParticipant) {
    if (busy) return;
    if (!participant.jitsiId) {
      toastRef.current.push(
        "Người tham gia chưa kết nối Jitsi nên chưa thể loại.",
        "info",
      );
      return;
    }
    setBusy(`kick:${participant.userId}`);
    const result = await meetingRequest<MeetingPayload>(
      meetingPath(
        conversationId,
        `/participants/${encodeURIComponent(participant.userId)}/kick`,
      ),
      { method: "POST" },
    );
    setBusy(null);
    if (!result.ok) {
      if (result.code === "not_host") {
        toastRef.current.push("Bạn không còn là chủ phòng.", "error");
        onStateChangedRef.current();
        return;
      }
      if (!applyFailureTerminal(result, result.error)) {
        toastRef.current.push(result.error, "error");
      }
      return;
    }
    const command = result.data.command;
    let sentToJitsi = false;
    if (command?.jitsiId) {
      sentToJitsi = providerRef.current?.kickRemote(command.jitsiId) ?? false;
    }
    const current = meetingRef.current;
    const next: MeetingView = {
      ...current,
      participants: current.participants.filter(
        (item) => item.userId !== participant.userId,
      ),
      participantCount: Math.max(0, current.participantCount - 1),
    };
    applyMeeting(next);
    const name = participant.name || participant.username || "Người tham gia";
    toastRef.current.push(
      sentToJitsi
        ? `Đã loại ${name} khỏi Meeting.`
        : `Đã loại ${name} khỏi UnitedChat Meeting. Jitsi có thể cần thêm thời gian để đóng kết nối.`,
      sentToJitsi ? "success" : "info",
    );
  }

  async function muteParticipant(
    participant: MeetingParticipant,
    mediaType: MediaKind,
  ) {
    if (busy) return;
    if (jitsiRole !== "moderator") {
      toastRef.current.push(
        "Jitsi chưa cấp quyền moderator nên chưa thể tắt thiết bị từ xa.",
        "info",
      );
      return;
    }
    if (!participant.jitsiId) {
      toastRef.current.push("Người tham gia chưa kết nối Jitsi.", "info");
      return;
    }
    setBusy(`mute:${participant.userId}:${mediaType}`);
    const result = await meetingRequest<MeetingPayload>(
      meetingPath(
        conversationId,
        `/participants/${encodeURIComponent(participant.userId)}/mute`,
      ),
      { method: "POST", body: JSON.stringify({ mediaType }) },
    );
    setBusy(null);
    if (!result.ok) {
      if (result.code === "not_host") {
        toastRef.current.push("Bạn không còn là chủ phòng.", "error");
        onStateChangedRef.current();
        return;
      }
      if (!applyFailureTerminal(result, result.error)) {
        toastRef.current.push(result.error, "error");
      }
      return;
    }
    const command = result.data.command;
    const sent = command?.jitsiId
      ? (providerRef.current?.muteRemote(command.jitsiId, mediaType) ?? false)
      : false;
    const name = participant.name || participant.username || "Người tham gia";
    const mediaLabel = mediaType === "audio" ? "micro" : "camera";
    toastRef.current.push(
      sent
        ? `Đã yêu cầu tắt ${mediaLabel} của ${name}.`
        : "Server đã ghi nhận yêu cầu nhưng Jitsi chưa thực thi. Hãy kiểm tra quyền moderator và thử lại.",
      sent ? "success" : "info",
    );
  }

  async function acceptConfirm() {
    const current = confirm;
    if (!current || busy) return;
    setConfirm(null);
    if (current.kind === "leave") await performLeave();
    else if (current.kind === "end") await performEnd();
    else await performKick(current.participant);
  }

  function toggleAudio() {
    const provider = providerRef.current;
    if (!provider) return;
    if (!provider.toggleAudio()) {
      toastRef.current.push(
        "Chưa thể thay đổi micro. Hãy thử lại khi Jitsi đã kết nối.",
        "info",
      );
    }
  }

  function toggleVideo() {
    const provider = providerRef.current;
    if (!provider) return;
    if (!provider.toggleVideo()) {
      toastRef.current.push(
        "Chưa thể thay đổi camera. Hãy thử lại khi Jitsi đã kết nối.",
        "info",
      );
    }
  }

  function toggleScreenShare() {
    const provider = providerRef.current;
    if (!provider) return;
    if (!provider.toggleScreenShare()) {
      toastRef.current.push(
        "Chưa thể chia sẻ màn hình. Hãy thử lại khi Jitsi đã kết nối.",
        "info",
      );
    }
  }

  sendHeartbeatRef.current = () => {
    void sendHeartbeat();
  };

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(min-width: 1024px)").matches) {
      setPanel("chat");
    }
  }, []);

  useEffect(() => {
    if (terminal) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [terminal]);

  useEffect(() => {
    if (
      terminal ||
      connectionStatus === "connected" ||
      connectionStatus === "failed"
    ) {
      setSlowConnect(false);
      return;
    }
    setSlowConnect(false);
    const timer = window.setTimeout(() => setSlowConnect(true), 15_000);
    return () => window.clearTimeout(timer);
  }, [connectionStatus, terminal, session.participant.connectionId]);

  useEffect(() => {
    if (!confirm) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setConfirm(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm, busy]);

  useEffect(() => {
    if (terminal) return;
    const timer = window.setInterval(() => {
      sendHeartbeatRef.current();
    }, 15_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") sendHeartbeatRef.current();
    };
    const onOnline = () => sendHeartbeatRef.current();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [conversationId, session.participant.connectionId, terminal]);

  useEffect(() => {
    if (terminal) return;
    const container = containerRef.current;
    if (!container) return;

    let cancelled = false;
    let provider: MediaProvider | null = null;
    setProviderError(null);
    setSlowConnect(false);
    applyStatus("connecting");
    container.replaceChildren();

    createJitsiProvider(container, session.media, {
      onConferenceJoined(info) {
        if (cancelled || terminalRef.current) return;
        jitsiIdRef.current = info.jitsiId;
        roleRef.current = info.role;
        setJitsiRole(info.role);
        autoRejoinUsedRef.current = false;
        setProviderError(null);
        setSlowConnect(false);
        applyStatus("connected");
        sendHeartbeatRef.current();
      },
      onConferenceLeft(info) {
        if (cancelled || terminalRef.current || closingRef.current) return;
        if (!info.unexpected) return;
        if (autoRejoinUsedRef.current) {
          setProviderError(
            "Jitsi đã ngắt kết nối ngoài ý muốn. Hãy thử lại để tham gia lại Meeting.",
          );
          applyStatus("failed");
          return;
        }
        autoRejoinUsedRef.current = true;
        applyStatus("reconnecting");
        void rejoin("unexpected");
      },
      onKickedByHost() {
        if (cancelled) return;
        enterTerminal({
          kind: "removed",
          title: "Bạn đã bị loại khỏi Meeting",
          message: "Chủ phòng đã loại bạn khỏi cuộc họp này.",
        });
      },
      onConnectionStatus(next, detail) {
        if (cancelled) return;
        applyStatus(next);
        if (next === "failed" && detail) setProviderError(detail);
      },
      onLocalMediaState(next) {
        if (cancelled) return;
        applyLocal(next);
        sendHeartbeatRef.current();
      },
      onRemoteMediaState(next) {
        if (cancelled) return;
        setRemoteMedia((current) => ({
          ...current,
          [next.jitsiId]: { ...current[next.jitsiId], ...next },
        }));
      },
      onSharingParticipantsChanged(ids) {
        if (cancelled) return;
        setSharingIds(ids);
      },
      onRoleChanged(info) {
        if (cancelled) return;
        roleRef.current = info.role;
        setJitsiRole(info.role);
      },
      onPermission(info) {
        if (cancelled) return;
        setPermission(info.state === "denied" ? info : null);
      },
      onDeviceAvailability(info) {
        if (cancelled) return;
        setAvailability((current) => ({
          ...current,
          [info.media]: info.available,
        }));
      },
      onDeviceError(info) {
        if (cancelled) return;
        setDeviceError({ media: info.media, message: info.message });
        toastRef.current.push(
          `${info.media === "audio" ? "Micro" : "Camera"}: ${info.message}`,
          "error",
        );
      },
      onProviderError(info) {
        if (cancelled) return;
        if (info.fatal) {
          setProviderError(info.message);
          applyStatus("failed");
        } else {
          toastRef.current.push(info.message, "error");
        }
      },
      onRosterChanged() {
        if (cancelled) return;
        sendHeartbeatRef.current();
      },
    })
      .then((created) => {
        if (cancelled || terminalRef.current) {
          created.destroy();
          return;
        }
        provider = created;
        providerRef.current = created;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setProviderError(
          error instanceof Error
            ? error.message
            : "Không khởi tạo được Jitsi trong trình duyệt này.",
        );
        applyStatus("failed");
      });

    return () => {
      cancelled = true;
      providerRef.current = null;
      try {
        provider?.destroy();
      } catch {
        // Ignore cleanup failures from a disposed iframe.
      }
      container.replaceChildren();
    };
  }, [session, terminal]);

  if (terminal) {
    return (
      <div
        className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-950 p-6 text-center text-white"
        role="dialog"
        aria-modal="true"
        aria-label="Meeting đã kết thúc"
      >
        <div className="uc-pop w-full max-w-md rounded-2xl border border-white/10 bg-slate-900/90 p-6 shadow-2xl">
          <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-2xl bg-white/10 text-white">
            {terminal.kind === "ended" ? (
              <PhoneOff size={28} />
            ) : terminal.kind === "removed" ? (
              <Ban size={28} />
            ) : (
              <Alert size={28} />
            )}
          </div>
          <h2 className="text-[19px] font-extrabold text-white">{terminal.title}</h2>
          <p className="mx-auto mt-2 max-w-sm text-[13px] leading-relaxed text-slate-300">
            {terminal.message}
          </p>
          {terminal.meeting?.endedAt ? (
            <p className="mt-2 text-[11.5px] font-medium text-slate-400">
              Thời lượng:{" "}
              {formatMeetingDuration(
                terminal.meeting.createdAt,
                new Date(terminal.meeting.endedAt).getTime(),
              )}
            </p>
          ) : null}
          <Button
            variant="secondary"
            className="mt-6 min-w-28"
            onClick={() => onCloseRef.current()}
          >
            Đóng
          </Button>
        </div>
      </div>
    );
  }

  const participants = [...meeting.participants].sort((a, b) => {
    if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
    return (a.name || a.username || "").localeCompare(
      b.name || b.username || "",
      "vi",
    );
  });
  const permissionWarning = permission ? permissionDeniedMessage(permission) : null;
  const availabilityWarning = !availability.audio
    ? "Không tìm thấy micro khả dụng. Bạn vẫn có thể nghe và xem Meeting."
    : !availability.video
      ? "Không tìm thấy camera khả dụng. Bạn vẫn có thể nghe Meeting."
      : null;
  const hostModeratorWarning =
    meeting.isHost &&
    connectionStatus === "connected" &&
    jitsiRole !== "moderator";
  const statusLabel =
    connectionStatus === "connected"
      ? "Đang trong Meeting"
      : connectionStatus === "connecting"
        ? "Đang kết nối"
        : connectionStatus === "reconnecting"
          ? "Đang kết nối lại"
          : "Mất kết nối";
  const statusDot =
    connectionStatus === "connected"
      ? "bg-emerald-400"
      : connectionStatus === "failed"
        ? "bg-rose-500"
        : "bg-amber-400";

  const confirmTitle =
    confirm?.kind === "leave"
      ? "Rời Meeting?"
      : confirm?.kind === "end"
        ? "Kết thúc Meeting?"
        : confirm?.kind === "kick"
          ? `Loại ${confirm.participant.name || confirm.participant.username}?`
          : "";
  const confirmDescription =
    confirm?.kind === "leave"
      ? meeting.isHost
        ? "Bạn là chủ phòng. Nếu vẫn còn người tham gia, quyền chủ phòng sẽ được chuyển cho người kế tiếp."
        : "Bạn sẽ rời khỏi cuộc họp. Bạn có thể tham gia lại khi Meeting còn diễn ra."
      : confirm?.kind === "end"
        ? "Tất cả người tham gia sẽ bị đưa ra khỏi cuộc họp. Hành động này không thể hoàn tác."
        : confirm?.kind === "kick"
          ? "Người này sẽ bị đưa ra khỏi Meeting và không thể tham gia lại trong cuộc họp này."
          : "";
  const confirmActionLabel =
    confirm?.kind === "leave"
      ? "Rời Meeting"
      : confirm?.kind === "end"
        ? "Kết thúc"
        : "Loại khỏi Meeting";

  const hasNotices =
    Boolean(providerError) ||
    connectionStatus === "reconnecting" ||
    (slowConnect && connectionStatus !== "connected") ||
    hostModeratorWarning ||
    Boolean(permissionWarning) ||
    Boolean(deviceError) ||
    Boolean(availabilityWarning) ||
    localMedia.screenSharing;

  return (
    <div
      className="fixed inset-0 z-[55] flex flex-col bg-slate-950 text-slate-100"
      role="dialog"
      aria-modal="true"
      aria-label={`Meeting ${conversationTitle}`}
    >
      <header className="flex items-center gap-2 border-b border-white/10 bg-slate-950/95 px-3 py-2.5 sm:px-4">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-500 text-white shadow-lg shadow-indigo-500/30">
          <Video size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[14px] font-extrabold text-white">
            {conversationTitle}
          </h1>
          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-slate-400">
            <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", statusDot)} />
            <span className="truncate">
              {statusLabel} · {meeting.participantCount}/{meeting.maxParticipants}{" "}
              người · {formatMeetingDuration(meeting.createdAt, now)}
            </span>
          </p>
        </div>
        <button
          type="button"
          aria-label="Trò chuyện trong Meeting"
          title="Trò chuyện trong Meeting"
          aria-pressed={panel === "chat"}
          onClick={() => setPanel(panel === "chat" ? null : "chat")}
          className={cx(
            "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition",
            panel === "chat"
              ? "bg-indigo-500 text-white"
              : "text-slate-300 hover:bg-white/10 hover:text-white",
          )}
        >
          <Chat size={17} />
        </button>
        <button
          type="button"
          aria-label="Danh sách người tham gia"
          title="Danh sách người tham gia"
          aria-pressed={panel === "people"}
          onClick={() => setPanel(panel === "people" ? null : "people")}
          className={cx(
            "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition",
            panel === "people"
              ? "bg-indigo-500 text-white"
              : "text-slate-300 hover:bg-white/10 hover:text-white",
          )}
        >
          <Users size={17} />
        </button>
      </header>

      <div className="relative flex min-h-0 flex-1">
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          {hasNotices ? (
            <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto border-b border-white/10 bg-slate-950 px-3 py-2 sm:px-4">
              {connectionStatus === "reconnecting" && !providerError ? (
                <Notice tone="amber">
                  Mất kết nối tạm thời. Đang thử kết nối lại và đồng bộ trạng thái
                  Meeting.
                </Notice>
              ) : null}
              {slowConnect && connectionStatus === "connecting" && !providerError ? (
                <Notice tone="amber">
                  Đang kết nối lâu hơn bình thường. Nếu khung Jitsi yêu cầu đăng nhập
                  Google/GitHub/Facebook, hãy đăng nhập trong khung đó để tiếp tục.
                </Notice>
              ) : null}
              {slowConnect && connectionStatus === "reconnecting" && !providerError ? (
                <Notice tone="amber">
                  Quá trình kết nối lại đang mất nhiều thời gian hơn bình thường.
                </Notice>
              ) : null}
              {hostModeratorWarning ? (
                <Notice tone="amber">
                  Server xác nhận bạn là chủ phòng nhưng Jitsi chưa cấp quyền
                  moderator. Một số điều khiển từ xa có thể chưa hiệu lực.
                </Notice>
              ) : null}
              {permissionWarning ? (
                <Notice tone="rose" onDismiss={() => setPermission(null)}>
                  {permissionWarning}
                </Notice>
              ) : null}
              {deviceError ? (
                <Notice tone="rose" onDismiss={() => setDeviceError(null)}>
                  {deviceError.media === "audio" ? "Micro" : "Camera"}:{" "}
                  {deviceError.message}
                </Notice>
              ) : null}
              {availabilityWarning ? (
                <Notice tone="amber">{availabilityWarning}</Notice>
              ) : null}
              {localMedia.screenSharing ? (
                <Notice tone="indigo">
                  Bạn đang chia sẻ màn hình. Âm thanh màn hình (nếu có) phụ thuộc
                  trình duyệt và hệ điều hành; UnitedChat không hiển thị trạng thái
                  chia sẻ âm thanh.
                </Notice>
              ) : null}
            </div>
          ) : null}

          <div className="relative min-h-0 flex-1 bg-black">
            <div
              ref={containerRef}
              className="absolute inset-0 h-full w-full [&>iframe]:h-full [&>iframe]:w-full"
            />

            {providerError ? (
              <div className="absolute inset-0 z-20 grid place-items-center bg-slate-950/90 p-6 text-center">
                <div className="uc-pop w-full max-w-sm rounded-2xl border border-white/10 bg-slate-900 p-5 shadow-2xl">
                  <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-xl bg-rose-500/15 text-rose-300">
                    <Alert size={22} />
                  </div>
                  <h2 className="text-[15px] font-extrabold text-white">
                    Không kết nối được Meeting
                  </h2>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-slate-300">
                    {providerError}
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                    <Button
                      size="sm"
                      loading={busy === "retry"}
                      disabled={busy !== null}
                      onClick={() => void retryConnection()}
                    >
                      Thử lại
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={busy === "leave"}
                      disabled={busy !== null}
                      onClick={() => void performLeave()}
                    >
                      Rời Meeting
                    </Button>
                  </div>
                </div>
              </div>
            ) : connectionStatus !== "connected" ? (
              <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-slate-950/55 p-6 text-center">
                <div className="rounded-2xl border border-white/10 bg-slate-900/90 px-5 py-4 shadow-2xl">
                  <Spinner size={24} className="mx-auto text-indigo-300" />
                  <p className="mt-2 text-[12.5px] font-semibold text-white">
                    {connectionStatus === "reconnecting"
                      ? "Đang kết nối lại..."
                      : "Đang kết nối vào phòng..."}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {conversationTitle}
                  </p>
                </div>
              </div>
            ) : null}
          </div>

          <footer className="border-t border-white/10 bg-slate-950 px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
              <MediaControl
                label={
                  localMedia.audioMuted
                    ? "Bật micro"
                    : "Tắt micro"
                }
                active={!localMedia.audioMuted}
                tone={localMedia.audioMuted ? "danger" : "neutral"}
                disabled={!availability.audio || Boolean(providerError)}
                onClick={toggleAudio}
              >
                {localMedia.audioMuted ? <MicOff size={18} /> : <Mic size={18} />}
                <span>{localMedia.audioMuted ? "Mic tắt" : "Mic"}</span>
              </MediaControl>
              <MediaControl
                label={
                  localMedia.videoMuted
                    ? "Bật camera"
                    : "Tắt camera"
                }
                active={!localMedia.videoMuted}
                tone={localMedia.videoMuted ? "danger" : "neutral"}
                disabled={!availability.video || Boolean(providerError)}
                onClick={toggleVideo}
              >
                {localMedia.videoMuted ? (
                  <VideoOff size={18} />
                ) : (
                  <Video size={18} />
                )}
                <span>{localMedia.videoMuted ? "Cam tắt" : "Camera"}</span>
              </MediaControl>
              <MediaControl
                label={
                  localMedia.screenSharing
                    ? "Dừng chia sẻ màn hình"
                    : "Chia sẻ màn hình"
                }
                active={localMedia.screenSharing}
                tone={localMedia.screenSharing ? "indigo" : "neutral"}
                disabled={Boolean(providerError)}
                onClick={toggleScreenShare}
              >
                <ScreenShare size={18} />
                <span>Màn hình</span>
              </MediaControl>

              <span className="mx-1 hidden h-8 w-px bg-white/10 sm:block" />

              <Button
                size="sm"
                variant="secondary"
                className="h-10"
                icon={<PhoneOff size={15} />}
                loading={busy === "leave"}
                disabled={busy !== null}
                onClick={() => setConfirm({ kind: "leave" })}
              >
                Rời Meeting
              </Button>
              {meeting.isHost ? (
                <Button
                  size="sm"
                  variant="danger"
                  className="h-10"
                  icon={<Ban size={15} />}
                  loading={busy === "end"}
                  disabled={busy !== null}
                  onClick={() => setConfirm({ kind: "end" })}
                >
                  Kết thúc
                </Button>
              ) : null}
            </div>
          </footer>
        </section>

        {panel ? (
          <aside className="absolute inset-y-0 right-0 z-10 flex w-full max-w-sm flex-col border-l border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 sm:static sm:w-[340px] sm:max-w-none sm:shadow-none">
            <div className="flex items-center gap-1 border-b border-slate-200 px-2 py-2 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setPanel("chat")}
                className={cx(
                  "rounded-lg px-3 py-1.5 text-[12px] font-bold transition",
                  panel === "chat"
                    ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300"
                    : "text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800",
                )}
              >
                Trò chuyện
              </button>
              <button
                type="button"
                onClick={() => setPanel("people")}
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-bold transition",
                  panel === "people"
                    ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300"
                    : "text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800",
                )}
              >
                Thành viên
                <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-extrabold text-slate-500 dark:bg-slate-800 dark:text-slate-300">
                  {meeting.participantCount}
                </span>
              </button>
              <IconButton
                label="Đóng bảng"
                className="ml-auto h-8 w-8"
                onClick={() => setPanel(null)}
              >
                <X size={16} />
              </IconButton>
            </div>

            {panel === "chat" ? (
              <div className="flex min-h-0 flex-1 flex-col">
                <MessageList
                  messages={messages}
                  meId={meId}
                  people={people}
                  showSenderNames={showSenderNames}
                  empty={
                    <EmptyState
                      icon={<Chat size={20} />}
                      title="Chưa có tin nhắn"
                      description="Tin nhắn trong Meeting dùng chung cuộc trò chuyện này."
                    />
                  }
                />
                <Composer
                  onSend={onSendMessage}
                  disabled={chatBlocked}
                  disabledReason={chatDisabledReason}
                  placeholder={`Nhắn trong ${conversationTitle}…`}
                />
              </div>
            ) : (
              <div className="uc-scroll min-h-0 flex-1 overflow-y-auto p-2">
                {hostModeratorWarning ? (
                  <div className="mb-2 rounded-xl bg-amber-50 px-2.5 py-2 text-[11px] font-medium leading-relaxed text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                    Jitsi chưa cấp quyền moderator cho tài khoản của bạn. Tắt
                    micro/camera từ xa sẽ khả dụng sau khi Jitsi đồng bộ quyền.
                  </div>
                ) : null}
                <div className="space-y-0.5">
                  {participants.map((participant) => {
                    const isMe = participant.userId === meId;
                    const media =
                      isMe
                        ? { audioMuted: localMedia.audioMuted, videoMuted: localMedia.videoMuted }
                        : {
                            audioMuted:
                              (participant.jitsiId
                                ? remoteMedia[participant.jitsiId]?.audioMuted
                                : undefined) ?? participant.audioMuted,
                            videoMuted:
                              (participant.jitsiId
                                ? remoteMedia[participant.jitsiId]?.videoMuted
                                : undefined) ?? participant.videoMuted,
                          };
                    const sharing =
                      isMe
                        ? localMedia.screenSharing
                        : Boolean(
                            (participant.jitsiId &&
                              sharingIds.includes(participant.jitsiId)) ||
                              participant.screenSharing,
                          );
                    const audioLabel =
                      jitsiRole !== "moderator"
                        ? "Jitsi chưa cấp quyền moderator"
                        : !participant.jitsiId
                          ? "Người tham gia chưa kết nối Jitsi"
                          : `Tắt micro của ${participant.name || participant.username}`;
                    const videoLabel =
                      jitsiRole !== "moderator"
                        ? "Jitsi chưa cấp quyền moderator"
                        : !participant.jitsiId
                          ? "Người tham gia chưa kết nối Jitsi"
                          : `Tắt camera của ${participant.name || participant.username}`;
                    return (
                      <div
                        key={participant.userId}
                        className="flex items-center gap-2.5 rounded-xl px-2 py-2 transition hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <Avatar
                          name={participant.name || participant.username || "?"}
                          fileId={participant.image}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-bold text-slate-800 dark:text-slate-100">
                              {participant.name || participant.username || "Người dùng"}
                              {isMe ? " (Bạn)" : ""}
                            </span>
                            {participant.isHost ? (
                              <Badge tone="indigo">Host</Badge>
                            ) : null}
                          </div>
                          <p className="truncate text-[10.5px] text-slate-400">
                            @{participant.username || "unitedchat"}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1">
                              {media.audioMuted ? (
                                <MicOff size={11} />
                              ) : (
                                <Mic size={11} />
                              )}
                              {media.audioMuted ? "Mic tắt" : "Mic bật"}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              {media.videoMuted ? (
                                <VideoOff size={11} />
                              ) : (
                                <Video size={11} />
                              )}
                              {media.videoMuted ? "Cam tắt" : "Camera bật"}
                            </span>
                            {sharing ? (
                              <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-300">
                                <ScreenShare size={11} /> Đang chia sẻ màn hình
                              </span>
                            ) : null}
                            {!isMe && !participant.jitsiId ? (
                              <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                                <Spinner size={10} /> Đang kết nối Jitsi
                              </span>
                            ) : null}
                          </div>
                        </div>

                        {meeting.isHost && !isMe ? (
                          <div className="flex shrink-0 items-center gap-0.5">
                            <IconButton
                              label={audioLabel}
                              disabled={
                                !canModerateParticipant(
                                  jitsiRole,
                                  connectionStatus,
                                  participant.jitsiId,
                                ) ||
                                busy !== null
                              }
                              onClick={() =>
                                void muteParticipant(participant, "audio")
                              }
                              className="h-7 w-7"
                            >
                              <MicOff size={14} />
                            </IconButton>
                            <IconButton
                              label={videoLabel}
                              disabled={
                                !canModerateParticipant(
                                  jitsiRole,
                                  connectionStatus,
                                  participant.jitsiId,
                                ) ||
                                busy !== null
                              }
                              onClick={() =>
                                void muteParticipant(participant, "video")
                              }
                              className="h-7 w-7"
                            >
                              <VideoOff size={14} />
                            </IconButton>
                            <IconButton
                              label={
                                !participant.jitsiId
                                  ? "Người tham gia chưa kết nối Jitsi"
                                  : `Loại ${participant.name || participant.username} khỏi Meeting`
                              }
                              disabled={!participant.jitsiId || busy !== null}
                              onClick={() =>
                                setConfirm({ kind: "kick", participant })
                              }
                              className="h-7 w-7 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                            >
                              <Ban size={14} />
                            </IconButton>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {confirm ? (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-slate-950/75 backdrop-blur-sm"
            aria-hidden="true"
            onClick={() => {
              if (!busy) setConfirm(null);
            }}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={confirmTitle}
            className="uc-pop relative w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
            <h2 className="text-[16px] font-extrabold">{confirmTitle}</h2>
            <p className="mt-2 text-[12.5px] leading-relaxed text-slate-500 dark:text-slate-400">
              {confirmDescription}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={Boolean(busy)}
                onClick={() => setConfirm(null)}
              >
                Huỷ
              </Button>
              <Button
                size="sm"
                variant={confirm.kind === "leave" ? "primary" : "danger"}
                disabled={Boolean(busy)}
                onClick={() => void acceptConfirm()}
              >
                {confirmActionLabel}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function canModerateParticipant(
  role: MediaRole,
  status: ConnectionStatus,
  jitsiId: string | null,
) {
  return role === "moderator" && status === "connected" && Boolean(jitsiId);
}

function Notice({
  tone = "slate",
  children,
  onDismiss,
}: {
  tone?: "slate" | "amber" | "rose" | "indigo";
  children: ReactNode;
  onDismiss?: () => void;
}) {
  const tones = {
    slate: "bg-slate-800 text-slate-200 border-slate-700",
    amber:
      "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:border-amber-500/20",
    rose:
      "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-500/10 dark:text-rose-200 dark:border-rose-500/20",
    indigo:
      "bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-200 dark:border-indigo-500/20",
  };
  return (
    <div
      className={cx(
        "flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium leading-relaxed",
        tones[tone],
      )}
    >
      <span className="mt-0.5 shrink-0">
        <Alert size={13} />
      </span>
      <span className="min-w-0 flex-1">{children}</span>
      {onDismiss ? (
        <button
          type="button"
          aria-label="Ẩn thông báo"
          title="Ẩn thông báo"
          onClick={onDismiss}
          className="-mr-0.5 -mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md opacity-70 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
        >
          <X size={12} />
        </button>
      ) : null}
    </div>
  );
}

function MediaControl({
  label,
  active,
  tone,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  tone?: "neutral" | "danger" | "indigo";
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "inline-flex h-12 min-w-14 flex-col items-center justify-center gap-0.5 rounded-xl px-2 text-[9.5px] font-bold transition disabled:cursor-not-allowed disabled:opacity-40",
        tone === "danger"
          ? "bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
          : tone === "indigo"
            ? "bg-indigo-500 text-white hover:bg-indigo-400"
            : "bg-white/10 text-slate-100 hover:bg-white/15",
      )}
    >
      {children}
    </button>
  );
}
