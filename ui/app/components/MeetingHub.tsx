import { useCallback, useEffect, useRef, useState } from "react";

import {
  formatMeetingDuration,
  meetingEndReasonLabel,
  meetingPath,
  meetingRequest,
  type MeetingSessionResponse,
  type MeetingStateResponse,
} from "~/lib/meeting";
import { Button, IconButton, useToast } from "./ui";
import { PhoneOff, Refresh, Video, X } from "./icons";

type MeetingHubProps = {
  conversationId: string;
  refreshToken: number;
  suspended: boolean;
  onOpen: (session: MeetingSessionResponse) => void;
};

export function MeetingHub({
  conversationId,
  refreshToken,
  suspended,
  onOpen,
}: MeetingHubProps) {
  const toast = useToast();
  const [state, setState] = useState<MeetingStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [dismissedEnded, setDismissedEnded] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const stateRef = useRef<MeetingStateResponse | null>(null);
  const requestSeqRef = useRef(0);

  stateRef.current = state;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const load = useCallback(
    async (showSpinner = false) => {
      const seq = (requestSeqRef.current += 1);
      if (showSpinner && !stateRef.current) setLoading(true);
      const answer = await meetingRequest<MeetingStateResponse>(
        meetingPath(conversationId),
      );
      if (!aliveRef.current || seq !== requestSeqRef.current) return;
      if (!answer.ok) {
        setError(answer.error);
        setLoading(false);
        return;
      }
      setError(null);
      setState(answer.data);
      setLoading(false);
    },
    [conversationId],
  );

  useEffect(() => {
    setDismissedEnded(null);
  }, [conversationId]);

  useEffect(() => {
    void load(true);
  }, [load, refreshToken]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 10_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (state?.meeting?.status !== "active") return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state?.meeting?.status]);

  async function start() {
    if (busy) return;
    setBusy("create");
    const answer = await meetingRequest<MeetingSessionResponse>(
      meetingPath(conversationId),
      { method: "POST" },
    );
    setBusy(null);
    if (answer.ok) {
      setState((current) =>
        current
          ? { ...current, meeting: answer.data.meeting, lastEnded: null }
          : current,
      );
      onOpen(answer.data);
      return;
    }
    if (answer.code === "meeting_exists") {
      toast.push("Meeting vừa được bắt đầu bởi người khác.", "info");
      await load();
      return;
    }
    if (answer.code === "group_suspended") {
      toast.push("Nhóm đang bị tạm ngưng nên không thể bắt đầu Meeting.", "error");
      await load();
      return;
    }
    toast.push(answer.error, "error");
  }

  async function join() {
    if (busy) return;
    setBusy("join");
    const answer = await meetingRequest<MeetingSessionResponse>(
      meetingPath(conversationId, "/join"),
      { method: "POST" },
    );
    setBusy(null);
    if (answer.ok) {
      onOpen(answer.data);
      return;
    }
    if (answer.code === "removed") {
      toast.push("Bạn đã bị chủ phòng loại khỏi Meeting.", "error");
      await load();
      return;
    }
    if (answer.code === "meeting_full") {
      toast.push("Meeting đã đủ người tham gia.", "error");
      await load();
      return;
    }
    if (answer.code === "meeting_ended" || answer.status === 410) {
      toast.push("Meeting đã kết thúc.", "info");
      await load();
      return;
    }
    if (answer.code === "group_suspended") {
      toast.push("Nhóm đang bị tạm ngưng nên không thể tham gia Meeting.", "error");
      await load();
      return;
    }
    toast.push(answer.error, "error");
  }

  if (suspended) return null;

  const meeting = state?.meeting ?? null;
  const lastEnded = state?.lastEnded ?? null;
  const limit = meeting?.maxParticipants ?? state?.limit ?? 5;

  if (!state) {
    if (loading) return null;
    return (
      <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-[11.5px] text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        <span className="min-w-0 flex-1 truncate">
          {error ?? "Không tải được trạng thái Meeting."}
        </span>
        <IconButton
          label="Tải lại trạng thái Meeting"
          onClick={() => void load(true)}
          className="h-7 w-7"
        >
          <Refresh size={14} />
        </IconButton>
      </div>
    );
  }

  if (meeting?.status === "active") {
    const host =
      meeting.participants.find((participant) => participant.isHost) ??
      meeting.participants.find(
        (participant) => participant.userId === meeting.hostUserId,
      );
    const removed = meeting.selfStatus === "removed";
    const full =
      !meeting.canJoin &&
      !removed &&
      meeting.selfStatus !== "joined" &&
      meeting.participantCount >= meeting.maxParticipants;
    return (
      <section className="border-b border-indigo-200/70 bg-gradient-to-r from-indigo-50 via-violet-50 to-indigo-50 px-3 py-2.5 dark:border-indigo-500/20 dark:from-indigo-500/10 dark:via-violet-500/10 dark:to-indigo-500/10 sm:px-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-600/25">
            <Video size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate text-[13px] font-extrabold text-slate-900 dark:text-white">
                Meeting đang diễn ra
              </p>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                Live
              </span>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-slate-600 dark:text-slate-300">
              {meeting.participantCount}/{meeting.maxParticipants} người
              {host ? ` · ${host.name || host.username}` : ""} ·{" "}
              {formatMeetingDuration(meeting.createdAt, now)}
            </p>
          </div>
          <Button
            size="sm"
            className="h-9 shrink-0"
            loading={busy === "join"}
            disabled={!meeting.canJoin || removed || full || busy !== null}
            onClick={() => void join()}
            icon={<Video size={15} />}
          >
            {meeting.selfStatus === "joined" ? "Quay lại" : "Tham gia"}
          </Button>
        </div>
        {removed ? (
          <p className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] font-medium text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
            Bạn đã bị chủ phòng loại khỏi Meeting này.
          </p>
        ) : full ? (
          <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
            Meeting đã đủ {meeting.maxParticipants} người. Hãy thử lại khi có
            người rời phòng.
          </p>
        ) : null}
      </section>
    );
  }

  if (lastEnded && lastEnded.id !== dismissedEnded) {
    const endedAt = lastEnded.endedAt
      ? new Date(lastEnded.endedAt).getTime()
      : Date.now();
    return (
      <section className="border-b border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/70 sm:px-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            <PhoneOff size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-bold text-slate-700 dark:text-slate-200">
              Meeting gần nhất đã kết thúc
            </p>
            <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
              {meetingEndReasonLabel(lastEnded.endReason)} ·{" "}
              {formatMeetingDuration(lastEnded.createdAt, endedAt)}
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            className="h-9 shrink-0"
            loading={busy === "create"}
            disabled={busy !== null}
            onClick={() => void start()}
            icon={<Video size={15} />}
          >
            Bắt đầu mới
          </Button>
          <IconButton
            label="Ẩn thông báo Meeting đã kết thúc"
            className="h-8 w-8 shrink-0"
            onClick={() => setDismissedEnded(lastEnded.id)}
          >
            <X size={15} />
          </IconButton>
        </div>
      </section>
    );
  }

  return (
    <section className="border-b border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900 sm:px-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/10 dark:text-indigo-300">
          <Video size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12.5px] font-bold text-slate-800 dark:text-slate-100">
            Bắt đầu Meeting video
          </p>
          <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
            Tối đa {limit} người · Jitsi · Không cần cài đặt
          </p>
        </div>
        <Button
          size="sm"
          className="h-9 shrink-0"
          loading={busy === "create"}
          disabled={busy !== null}
          onClick={() => void start()}
          icon={<Video size={15} />}
        >
          Bắt đầu Meeting
        </Button>
      </div>
      {error ? (
        <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
          {error}
        </p>
      ) : null}
    </section>
  );
}
