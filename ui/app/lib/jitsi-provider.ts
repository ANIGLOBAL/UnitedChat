import type {
  LocalMediaState,
  MediaKind,
  MediaProvider,
  MediaProviderCallbacks,
  MediaRole,
  PermissionState,
} from "./media-provider";
import type { MeetingMediaConfig } from "./meeting";

type JitsiParticipantInfo = {
  id?: string;
  role?: string;
  displayName?: string;
  audioMuted?: boolean;
  videoMuted?: boolean;
};

type JitsiRoomInfo = {
  participants?: JitsiParticipantInfo[];
};

type JitsiRoomsResponse =
  | JitsiRoomInfo[]
  | {
      rooms?: JitsiRoomInfo[];
    };

type JitsiSharingResponse =
  | string[]
  | {
      sharingParticipantIds?: string[];
    };

type JitsiApi = {
  executeCommand(command: string, ...args: unknown[]): void;
  on(event: string, listener: (payload: Record<string, unknown>) => void): void;
  dispose(): void;
  getRoomsInfo?(includeHidden?: boolean): Promise<JitsiRoomsResponse>;
  getContentSharingParticipants?(): Promise<JitsiSharingResponse>;
  isAudioAvailable?(): Promise<boolean>;
  isVideoAvailable?(): Promise<boolean>;
};

type JitsiApiCtor = new (
  domain: string,
  options: Record<string, unknown>,
) => JitsiApi;

const scriptPromises = new Map<string, Promise<void>>();

function loadJitsiScript(domain: string): Promise<void> {
  const holder = window as unknown as { JitsiMeetExternalAPI?: JitsiApiCtor };
  if (typeof holder.JitsiMeetExternalAPI === "function") return Promise.resolve();
  const existing = scriptPromises.get(domain);
  if (existing) return existing;

  const promise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://${domain}/external_api.js`;
    script.async = true;
    script.dataset.ucJitsi = domain;
    const timer = window.setTimeout(() => {
      script.remove();
      scriptPromises.delete(domain);
      reject(new Error("Hết thời gian tải Jitsi IFrame API."));
    }, 20_000);
    script.onload = () => {
      window.clearTimeout(timer);
      if (typeof holder.JitsiMeetExternalAPI === "function") resolve();
      else {
        scriptPromises.delete(domain);
        reject(new Error("Jitsi IFrame API không khả dụng."));
      }
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      script.remove();
      scriptPromises.delete(domain);
      reject(new Error("Không tải được Jitsi IFrame API. Kiểm tra kết nối mạng."));
    };
    document.head.appendChild(script);
  });
  scriptPromises.set(domain, promise);
  return promise;
}

function roleFrom(value: unknown): MediaRole {
  const role = String(value ?? "").toLowerCase();
  if (role === "moderator") return "moderator";
  if (role === "participant" || role === "visitor") return "participant";
  return "none";
}

function permissionStateFrom(value: unknown): PermissionState {
  return value === "granted" || value === "denied" || value === "prompt"
    ? value
    : "unavailable";
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export async function createJitsiProvider(
  container: HTMLElement,
  config: MeetingMediaConfig,
  callbacks: MediaProviderCallbacks,
): Promise<MediaProvider> {
  if (config.provider !== "jitsi" || config.domain !== "meet.jit.si") {
    throw new Error("Nhà cung cấp media Jitsi không hợp lệ.");
  }
  await loadJitsiScript(config.domain);
  const holder = window as unknown as { JitsiMeetExternalAPI?: JitsiApiCtor };
  const Ctor = holder.JitsiMeetExternalAPI;
  if (typeof Ctor !== "function") {
    throw new Error("Jitsi IFrame API không khả dụng.");
  }

  let api: JitsiApi;
  try {
    api = new Ctor(config.domain, {
      roomName: config.roomName,
      parentNode: container,
      width: "100%",
      height: "100%",
      userInfo: { displayName: config.displayName },
      configOverwrite: {
        startWithAudioMuted: config.startWithAudioMuted,
        startWithVideoMuted: config.startWithVideoMuted,
        prejoinPageEnabled: false,
        prejoinConfig: { enabled: false },
        disableDeepLinking: true,
        disableInviteFunctions: true,
        readOnlyName: true,
        hideConferenceSubject: true,
        hideConferenceTimer: true,
        toolbarButtons: [],
        enableWelcomePage: false,
        defaultLanguage: "vi",
      },
      interfaceConfigOverwrite: {
        SHOW_JITSI_WATERMARK: false,
        SHOW_WATERMARK_FOR_GUESTS: false,
        SHOW_BRAND_WATERMARK: false,
        DEFAULT_BACKGROUND: "#0f172a",
        DISABLE_JOIN_LEAVE_NOTIFICATIONS: true,
        MOBILE_APP_PROMO: false,
        TOOLBAR_BUTTONS: [],
        DISABLE_VIDEO_BACKGROUND: true,
        ENABLE_DIAL_OUT: false,
      },
    });
  } catch {
    throw new Error("Không khởi tạo được Jitsi trong trình duyệt này.");
  }

  let destroyed = false;
  let intentionalLeave = false;
  let joined = false;
  let joinedNotified = false;
  let leftNotified = false;
  let localId: string | null = null;
  let localRole: MediaRole = "none";
  let local: LocalMediaState = {
    audioMuted: config.startWithAudioMuted,
    videoMuted: config.startWithVideoMuted,
    screenSharing: false,
  };
  let pollTimer: number | null = null;
  let lastRemoteSnapshot = "";

  function safeExec(command: string, ...args: unknown[]): boolean {
    if (destroyed) return false;
    try {
      api.executeCommand(command, ...args);
      return true;
    } catch {
      return false;
    }
  }

  function applyRoomPassword() {
    if (localRole === "moderator") safeExec("password", config.password);
  }

  function setLocalRole(next: MediaRole) {
    if (next === localRole) return;
    localRole = next;
    applyRoomPassword();
    if (joined && localId) {
      callbacks.onRoleChanged({ jitsiId: localId, role: localRole });
    }
  }

  function emitJoined() {
    if (joinedNotified || !joined || !localId || destroyed) return;
    joinedNotified = true;
    callbacks.onConferenceJoined({
      jitsiId: localId,
      role: localRole,
      displayName: config.displayName,
    });
    callbacks.onConnectionStatus("connected");
    callbacks.onRosterChanged();
    window.setTimeout(() => {
      void refreshRoomInfo();
      void refreshSharing();
      void probeAvailability();
    }, 250);
  }

  function emitLocal(next: LocalMediaState) {
    if (
      next.audioMuted === local.audioMuted &&
      next.videoMuted === local.videoMuted &&
      next.screenSharing === local.screenSharing
    ) {
      return;
    }
    local = next;
    if (!destroyed) callbacks.onLocalMediaState(local);
  }

  function notifyLeft() {
    if (leftNotified || destroyed) return;
    leftNotified = true;
    joined = false;
    joinedNotified = false;
    stopPolling();
    callbacks.onConferenceLeft({ unexpected: !intentionalLeave });
  }

  function updateSharing(ids: string[]) {
    if (destroyed) return;
    callbacks.onSharingParticipantsChanged(ids);
  }

  async function refreshSharing() {
    if (destroyed || !api.getContentSharingParticipants) return;
    try {
      const response = await api.getContentSharingParticipants();
      if (destroyed) return;
      const ids = Array.isArray(response)
        ? stringArray(response)
        : stringArray(response?.sharingParticipantIds);
      updateSharing(ids);
    } catch {
      // Jitsi may not expose screen-share participants before joining.
    }
  }

  async function probeAvailability() {
    if (destroyed) return;
    if (api.isAudioAvailable) {
      try {
        const available = Boolean(await api.isAudioAvailable());
        if (!destroyed) callbacks.onDeviceAvailability({ media: "audio", available });
      } catch {
        // Availability is best-effort; Jitsi error events remain authoritative.
      }
    }
    if (api.isVideoAvailable) {
      try {
        const available = Boolean(await api.isVideoAvailable());
        if (!destroyed) callbacks.onDeviceAvailability({ media: "video", available });
      } catch {
        // Availability is best-effort; Jitsi error events remain authoritative.
      }
    }
  }

  async function refreshRoomInfo() {
    if (destroyed || !joined || !api.getRoomsInfo) return;
    try {
      const response = await api.getRoomsInfo(false);
      if (destroyed) return;
      const rooms = Array.isArray(response) ? response : response?.rooms ?? [];
      const participants = rooms.flatMap((room) =>
        Array.isArray(room.participants) ? room.participants : [],
      );
      const self = localId
        ? participants.find((participant) => participant.id === localId)
        : undefined;
      if (self && typeof self.role === "string") {
        const role = roleFrom(self.role);
        if (role !== "none") setLocalRole(role);
      }

      const remote: Array<{
        jitsiId: string;
        audioMuted?: boolean;
        videoMuted?: boolean;
      }> = [];
      for (const participant of participants) {
        if (!participant.id || participant.id === localId) continue;
        const entry: {
          jitsiId: string;
          audioMuted?: boolean;
          videoMuted?: boolean;
        } = { jitsiId: participant.id };
        if (typeof participant.audioMuted === "boolean") {
          entry.audioMuted = participant.audioMuted;
        }
        if (typeof participant.videoMuted === "boolean") {
          entry.videoMuted = participant.videoMuted;
        }
        remote.push(entry);
      }
      const snapshot = JSON.stringify(remote);
      if (snapshot !== lastRemoteSnapshot) {
        lastRemoteSnapshot = snapshot;
        for (const state of remote) callbacks.onRemoteMediaState(state);
      }
    } catch {
      // The room-info function is optional across Jitsi deployments.
    }
  }

  function startPolling() {
    if (pollTimer !== null || destroyed) return;
    pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshRoomInfo();
    }, 3500);
  }

  function stopPolling() {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  const on = (event: string, listener: (payload: Record<string, unknown>) => void) => {
    try {
      api.on(event, listener);
    } catch {
      // Ignore events not implemented by the current Jitsi build.
    }
  };

  on("videoConferenceJoined", (payload) => {
    if (destroyed) return;
    localId = typeof payload.id === "string" ? payload.id : localId;
    joined = true;
    leftNotified = false;
    const payloadRole = roleFrom(payload.role);
    if (payloadRole !== "none") localRole = payloadRole;
    applyRoomPassword();
    emitJoined();
    startPolling();
    window.setTimeout(() => {
      void refreshRoomInfo();
    }, 600);
  });

  on("videoConferenceLeft", () => {
    notifyLeft();
  });

  on("readyToClose", () => {
    if (!destroyed && !intentionalLeave) notifyLeft();
  });

  on("participantRoleChanged", (payload) => {
    if (destroyed) return;
    const id = typeof payload.id === "string" ? payload.id : localId;
    if (!localId && id) localId = id;
    if (id && localId && id !== localId) return;
    setLocalRole(roleFrom(payload.role));
    emitJoined();
  });

  on("audioMuteStatusChanged", (payload) => {
    emitLocal({ ...local, audioMuted: Boolean(payload.muted) });
  });

  on("videoMuteStatusChanged", (payload) => {
    emitLocal({ ...local, videoMuted: Boolean(payload.muted) });
  });

  on("screenSharingStatusChanged", (payload) => {
    emitLocal({ ...local, screenSharing: Boolean(payload.on) });
    void refreshSharing();
  });

  on("participantMuted", (payload) => {
    const id = typeof payload.participantId === "string" ? payload.participantId : "";
    if (!id) return;
    const mediaType: MediaKind = payload.mediaType === "video" ? "video" : "audio";
    const muted = Boolean(payload.isMuted);
    if (id === localId) {
      emitLocal({
        ...local,
        [mediaType === "audio" ? "audioMuted" : "videoMuted"]: muted,
      });
    } else {
      callbacks.onRemoteMediaState({
        jitsiId: id,
        [mediaType === "audio" ? "audioMuted" : "videoMuted"]: muted,
      });
    }
  });

  on("contentSharingParticipantsChanged", (payload) => {
    updateSharing(stringArray(payload.data));
  });

  on("participantJoined", () => {
    callbacks.onRosterChanged();
    window.setTimeout(() => void refreshRoomInfo(), 500);
  });

  on("participantLeft", () => {
    callbacks.onRosterChanged();
  });

  on("participantKickedOut", (payload) => {
    const kicked = payload.kicked as { local?: boolean } | undefined;
    if (kicked?.local) callbacks.onKickedByHost();
    else callbacks.onRosterChanged();
  });

  on("devicePermissionsChanged", (payload) => {
    const permissions = payload.permissions as
      | Record<string, { state?: unknown; reason?: unknown } | undefined>
      | undefined;
    if (!permissions || typeof permissions !== "object") return;
    for (const media of ["audio", "video"] as const) {
      const entry = permissions[media];
      if (!entry) continue;
      callbacks.onPermission({
        media,
        state: permissionStateFrom(entry.state),
        reason: typeof entry.reason === "string" ? entry.reason : undefined,
      });
    }
  });

  on("cameraError", (payload) => {
    callbacks.onDeviceError({
      media: "video",
      message:
        typeof payload.message === "string" && payload.message.trim()
          ? payload.message
          : "Không truy cập được camera.",
      type: typeof payload.type === "string" ? payload.type : undefined,
    });
  });

  on("micError", (payload) => {
    callbacks.onDeviceError({
      media: "audio",
      message:
        typeof payload.message === "string" && payload.message.trim()
          ? payload.message
          : "Không truy cập được micro.",
      type: typeof payload.type === "string" ? payload.type : undefined,
    });
  });

  on("audioAvailabilityChanged", (payload) => {
    callbacks.onDeviceAvailability({ media: "audio", available: Boolean(payload.available) });
  });

  on("videoAvailabilityChanged", (payload) => {
    callbacks.onDeviceAvailability({ media: "video", available: Boolean(payload.available) });
  });

  on("passwordRequired", () => {
    safeExec("password", config.password);
  });

  on("errorOccurred", (payload) => {
    const parts = [payload.type, payload.name].filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
    const code = parts.length ? String(payload.name || payload.type || "") : undefined;
    const message =
      typeof payload.message === "string" && payload.message.trim()
        ? payload.message
        : "Jitsi gặp lỗi khi kết nối phòng.";
    const fatal = Boolean(payload.isFatal);
    callbacks.onProviderError({ message, code: code || undefined, fatal });
    if (fatal) callbacks.onConnectionStatus("failed", message);
  });

  callbacks.onLocalMediaState(local);

  return {
    provider: "jitsi",
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopPolling();
      joined = false;
      try {
        api.dispose();
      } catch {
        container.replaceChildren();
      }
    },
    toggleAudio() {
      return safeExec("toggleAudio");
    },
    toggleVideo() {
      return safeExec("toggleVideo");
    },
    toggleScreenShare() {
      return safeExec("toggleShareScreen");
    },
    hangup() {
      intentionalLeave = true;
      const ok = safeExec("hangup");
      return ok;
    },
    endForEveryone() {
      if (localRole !== "moderator") return false;
      return safeExec("endConference");
    },
    muteRemote(jitsiId, mediaType) {
      if (localRole !== "moderator" || !jitsiId) return false;
      return safeExec("muteRemoteParticipant", jitsiId, mediaType);
    },
    kickRemote(jitsiId) {
      if (localRole !== "moderator" || !jitsiId) return false;
      return safeExec("kickParticipant", jitsiId);
    },
    grantModerator(jitsiId) {
      if (localRole !== "moderator" || !jitsiId) return false;
      return safeExec("grantModerator", jitsiId);
    },
    getLocalJitsiId() {
      return localId;
    },
    getLocalRole() {
      return localRole;
    },
  };
}

export const jitsiMediaProvider = { create: createJitsiProvider };
