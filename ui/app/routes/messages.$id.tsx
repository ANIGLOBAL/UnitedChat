import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { Composer, MessageList } from "~/components/chat";
import { GroupManagerModal } from "~/components/GroupManagerModal";
import { MeetingHub } from "~/components/MeetingHub";
import { MeetingOverlay } from "~/components/MeetingOverlay";
import {
  Chat,
  ChevronLeft,
  Settings,
  Users,
} from "~/components/icons";
import {
  Avatar,
  EmptyState,
  IconButton,
  Spinner,
  useToast,
} from "~/components/ui";
import {
  api,
  conversationName,
  peerOf,
  wsUrl,
  type Attachment,
  type ConversationDetail,
  type Message,
  type MessageDeleteScope,
} from "~/lib/api";
import { useAuth } from "~/lib/auth";
import type { MeetingSessionResponse } from "~/lib/meeting";

export default function MessageThread() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const toast = useToast();
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(false);
  const [groupModal, setGroupModal] = useState<"info" | "members" | "requests" | null>(
    null,
  );
  const [meetingSession, setMeetingSession] = useState<MeetingSessionResponse | null>(
    null,
  );
  const [meetingRevision, setMeetingRevision] = useState(0);
  const lastSeq = useRef(0);
  const meId = user?.id ?? "";

  const handleMeetingStateChanged = useCallback(() => {
    setMeetingRevision((current) => current + 1);
  }, []);

  const handleMeetingClosed = useCallback(() => {
    setMeetingSession(null);
    setMeetingRevision((current) => current + 1);
  }, []);

  const append = useCallback((message: Message) => {
    setMessages((current) => {
      if (current.some((item) => item.id === message.id)) return current;
      const next = [...current, message].sort((a, b) => a.seq - b.seq);
      lastSeq.current = next.length ? next[next.length - 1].seq : 0;
      return next;
    });
  }, []);

  const load = useCallback(
    async (incremental = false) => {
      const answer = await api<ConversationDetail>(
        `/api/conversations/${encodeURIComponent(id)}${
          incremental ? `?after=${lastSeq.current}` : ""
        }`,
      );
      if (!answer.ok) {
        setError(answer.error);
        setLoading(false);
        return;
      }
      setError(null);
      setDetail(answer.data);
      setMessages((current) => {
        const map = new Map(current.map((message) => [message.id, message]));
        for (const message of answer.data.messages) map.set(message.id, message);
        const merged = [...map.values()].sort((a, b) => a.seq - b.seq);
        lastSeq.current = merged.length ? merged[merged.length - 1].seq : 0;
        return merged;
      });
      setLoading(false);
      if (!incremental) {
        void api(`/api/conversations/${encodeURIComponent(id)}`, { method: "PUT" });
      }
    },
    [id],
  );

  useEffect(() => {
    setMessages([]);
    setDetail(null);
    setError(null);
    setGroupModal(null);
    setMeetingSession(null);
    setLoading(true);
    lastSeq.current = 0;
    void load(false);
  }, [id, load]);

  useEffect(() => {
    if (!id) return;
    let socket: WebSocket | null = null;
    try {
      socket = new WebSocket(wsUrl(id));
    } catch {
      socket = null;
    }
    if (!socket) return;
    socket.onmessage = (event) => {
      try {
        const payload = JSON.parse(String(event.data)) as {
          type?: string;
          message?: Message;
          messageId?: string;
          userId?: string;
        };
        if ((payload.type === "message" || payload.type === "msg") && payload.message) {
          append({ ...payload.message, mine: payload.message.senderId === meId });
        }
        if (payload.type === "message-deleted" && payload.messageId) {
          setMessages((current) =>
            current.map((message) =>
              message.id === payload.messageId
                ? { ...message, body: "", attachment: null, deletedForEveryone: true }
                : message,
            ),
          );
        }
        if (
          payload.type === "message-hidden" &&
          payload.messageId &&
          payload.userId === meId
        ) {
          setMessages((current) =>
            current.filter((message) => message.id !== payload.messageId),
          );
        }
      } catch {
        // ignore malformed frames
      }
    };
    return () => socket?.close();
  }, [id, append, meId]);

  useEffect(() => {
    if (!id) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, 12_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [id, load]);

  const peer = detail && meId ? peerOf(detail, meId) : null;

  useEffect(() => {
    if (!peer?.username) {
      setOnline(false);
      return;
    }
    let alive = true;
    const check = async () => {
      const answer = await api<{ online: boolean }>(
        `/api/presence/${encodeURIComponent(peer.username)}`,
      );
      if (alive && answer.ok) setOnline(Boolean(answer.data.online));
    };
    void check();
    const timer = window.setInterval(() => void check(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [peer?.username]);

  useEffect(() => {
    if (!user) return;
    const beat = () => {
      if (document.visibilityState === "visible") {
        void api("/api/presence", { method: "POST" });
      }
    };
    beat();
    const timer = window.setInterval(beat, 45_000);
    return () => window.clearInterval(timer);
  }, [user]);

  async function send(body: string, attachment: Attachment | null) {
    const answer = await api<{ message: Message }>(
      `/api/conversations/${encodeURIComponent(id)}`,
      {
        method: "POST",
        body: JSON.stringify({
          body,
          ...(attachment ? { attachmentId: attachment.id } : {}),
        }),
      },
    );
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return false;
    }
    append({ ...answer.data.message, mine: true });
    void api(`/api/conversations/${encodeURIComponent(id)}`, { method: "PUT" });
    return true;
  }

  async function deleteMessage(message: Message, scope: MessageDeleteScope) {
    const answer = await api(
      `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(
        message.id,
      )}?scope=${scope}`,
      { method: "DELETE" },
    );
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return false;
    }
    if (scope === "me") {
      setMessages((current) => current.filter((item) => item.id !== message.id));
    } else {
      setMessages((current) =>
        current.map((item) =>
          item.id === message.id
            ? { ...item, body: "", attachment: null, deletedForEveryone: true }
            : item,
        ),
      );
    }
    toast.push(
      scope === "everyone" ? "Đã xóa tin nhắn ở mọi người." : "Đã xóa tin nhắn ở tôi.",
      "success",
    );
    return true;
  }

  if (loading) {
    return (
      <div className="grid h-full flex-1 place-items-center">
        <Spinner size={24} className="text-indigo-500" />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="flex h-full flex-1 flex-col">
        <div className="flex items-center border-b border-slate-200 px-3 py-2 dark:border-slate-800">
          <Link
            to="/messages"
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12px] font-semibold text-slate-500 hover:bg-slate-100 md:hidden dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <ChevronLeft size={15} /> Danh sách
          </Link>
        </div>
        <EmptyState
          icon={<Chat size={24} />}
          title="Không mở được cuộc trò chuyện"
          description={error ?? "Cuộc trò chuyện không tồn tại hoặc bạn không phải thành viên."}
        />
      </div>
    );
  }

  const title = conversationName(detail, meId);
  const isGroup = detail.kind !== "dm";
  const group = detail.group ?? null;
  const suspended = group?.status === "suspended";
  const chatDisabledReason = suspended
    ? "Nhóm đang tạm ngừng nên không thể gửi tin."
    : group && !group.allowMemberChat && group.role === "member"
      ? "Owner đang tắt quyền nhắn tin cho thành viên. Chỉ Owner/Admin được gửi."
      : null;
  const chatBlocked = chatDisabledReason !== null;
  const roleLabel = group
    ? group.role === "owner"
      ? "Owner"
      : group.role === "admin"
        ? "Admin"
        : "Member"
    : "";

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b border-slate-200 bg-white/80 px-3 py-2.5 backdrop-blur dark:border-slate-800 dark:bg-slate-900/80 sm:px-4">
        <Link
          to="/messages"
          className="inline-flex items-center rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 md:hidden dark:text-slate-400 dark:hover:bg-slate-800"
          aria-label="Quay lại danh sách"
        >
          <ChevronLeft size={18} />
        </Link>

        {isGroup && group ? (
          <>
            <button
              type="button"
              onClick={() => setGroupModal("info")}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left transition hover:opacity-80"
              aria-label="Mở thông tin nhóm"
            >
              <Avatar name={title} fileId={group.avatarFileId} size="md" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="truncate text-[14px] font-extrabold text-slate-900 dark:text-white">
                    {title}
                  </p>
                  <Users size={13} className="shrink-0 text-slate-400" />
                </div>
                <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                  {detail.participants.length} thành viên · {roleLabel}
                  {suspended ? " · Tạm ngừng" : ""}
                </p>
              </div>
            </button>
            {group.role === "owner" ? (
              <IconButton
                label="Quản lý nhóm"
                onClick={() => setGroupModal("info")}
              >
                <Settings size={17} />
              </IconButton>
            ) : null}
            <IconButton
              label="Thành viên"
              onClick={() => setGroupModal("members")}
            >
              <Users size={17} />
            </IconButton>
          </>
        ) : (
          <>
            <Avatar
              name={title}
              fileId={peer?.image}
              size="md"
              online={!isGroup && online}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                {peer?.username && !isGroup ? (
                  <Link
                    to={`/u/${peer.username}`}
                    className="truncate text-[14px] font-extrabold text-slate-900 hover:text-indigo-600 dark:text-white dark:hover:text-indigo-400"
                  >
                    {title}
                  </Link>
                ) : (
                  <p className="truncate text-[14px] font-extrabold text-slate-900 dark:text-white">
                    {title}
                  </p>
                )}
                {isGroup ? <Users size={13} className="text-slate-400" /> : null}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isGroup
                  ? `${detail.participants.length} thành viên`
                  : online
                    ? "Đang hoạt động"
                    : "Ngoại tuyến"}
              </p>
            </div>
          </>
        )}
      </header>

      <MeetingHub
        conversationId={id}
        refreshToken={meetingRevision}
        suspended={suspended}
        onOpen={setMeetingSession}
      />

      {isGroup && chatBlocked ? (
        <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-[12px] font-medium text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
          {suspended
            ? "Nhóm đang bị tạm ngừng. Bạn vẫn đọc được lịch sử nhưng không thể gửi tin nhắn."
            : "Owner đang tắt quyền nhắn tin cho thành viên. Chỉ Owner/Admin được gửi tin."}
        </p>
      ) : null}

      <MessageList
        messages={messages}
        meId={meId}
        people={detail.participants}
        showSenderNames={isGroup}
        onDeleteMessage={deleteMessage}
        empty={
          <EmptyState
            icon={<Chat size={24} />}
            title="Chưa có tin nhắn"
            description={`Gửi lời chào đầu tiên tới ${title}.`}
          />
        }
      />

      <Composer
        onSend={send}
        disabled={chatBlocked}
        disabledReason={chatDisabledReason}
        placeholder={isGroup ? `Nhắn trong ${title}…` : `Nhắn cho ${title}…`}
      />

      {group ? (
        <GroupManagerModal
          open={groupModal !== null}
          onClose={() => setGroupModal(null)}
          group={group}
          initialTab={groupModal ?? "info"}
          onChanged={() => load(false)}
          onExit={() => navigate("/")}
        />
      ) : null}

      {meetingSession ? (
        <MeetingOverlay
          conversationId={id}
          initialSession={meetingSession}
          conversationTitle={title}
          meId={meId}
          messages={messages}
          people={detail.participants}
          showSenderNames={isGroup}
          chatBlocked={chatBlocked}
          chatDisabledReason={chatDisabledReason}
          onSendMessage={send}
          onClose={handleMeetingClosed}
          onStateChanged={handleMeetingStateChanged}
        />
      ) : null}
    </div>
  );
}
