import type { MeetingMediaConfig } from "./meeting";

export type MediaRole = "moderator" | "participant" | "none";
export type MediaKind = "audio" | "video";
export type PermissionMedia = "audio" | "video" | "screen" | "unknown";
export type PermissionState = "granted" | "denied" | "prompt" | "unavailable";

export type LocalMediaState = {
  audioMuted: boolean;
  videoMuted: boolean;
  screenSharing: boolean;
};

export type MediaProviderCallbacks = {
  onConferenceJoined(info: {
    jitsiId: string;
    role: MediaRole;
    displayName: string;
  }): void;
  onConferenceLeft(info: { unexpected: boolean }): void;
  onKickedByHost(): void;
  onConnectionStatus(
    status: "connecting" | "connected" | "reconnecting" | "failed",
    detail?: string,
  ): void;
  onLocalMediaState(state: LocalMediaState): void;
  onRemoteMediaState(state: {
    jitsiId: string;
    audioMuted?: boolean;
    videoMuted?: boolean;
  }): void;
  onSharingParticipantsChanged(ids: string[]): void;
  onRoleChanged(info: { jitsiId: string; role: MediaRole }): void;
  onPermission(info: {
    media: PermissionMedia;
    state: PermissionState;
    reason?: string;
  }): void;
  onDeviceAvailability(info: { media: MediaKind; available: boolean }): void;
  onDeviceError(info: { media: MediaKind; message: string; type?: string }): void;
  onProviderError(info: { message: string; code?: string; fatal: boolean }): void;
  onRosterChanged(): void;
};

export type MediaProvider = {
  readonly provider: "jitsi";
  destroy(): void;
  toggleAudio(): boolean;
  toggleVideo(): boolean;
  toggleScreenShare(): boolean;
  hangup(): boolean;
  endForEveryone(): boolean;
  muteRemote(jitsiId: string, mediaType: MediaKind): boolean;
  kickRemote(jitsiId: string): boolean;
  grantModerator(jitsiId: string): boolean;
  getLocalJitsiId(): string | null;
  getLocalRole(): MediaRole;
};

export interface MediaProviderFactory {
  create(
    container: HTMLElement,
    config: MeetingMediaConfig,
    callbacks: MediaProviderCallbacks,
  ): Promise<MediaProvider>;
}
