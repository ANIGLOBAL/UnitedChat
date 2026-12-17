import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";

import {
  Alert,
  ChevronLeft,
  Copy,
  Hash,
  Lock,
  Users,
} from "~/components/icons";
import { Badge, Button, Spinner, useToast } from "~/components/ui";
import {
  api,
  type GroupMeta,
  type PublicGroup,
} from "~/lib/api";
import { useAuth } from "~/lib/auth";

type GroupState = GroupMeta | PublicGroup | null;

function isMemberState(state: GroupState): state is GroupMeta {
  return Boolean(state && "conversationId" in state);
}

export default function GroupPage() {
  const { groupId = "" } = useParams();
  const { user, loading: authLoading } = useAuth();
  const toast = useToast();
  const [state, setState] = useState<GroupState>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);

  const loadState = useCallback(async () => {
    const answer = await api<GroupMeta | PublicGroup>(
      `/api/groups/${encodeURIComponent(groupId)}`,
    );
    if (!answer.ok) {
      if (answer.status === 404) {
        setState({
          groupId,
          exists: false,
          status: "deleted",
          requireOwnerApproval: false,
          membership: "none",
        });
        setError(null);
      } else {
        setError(answer.error);
      }
      setLoading(false);
      return;
    }
    setState(answer.data);
    setError(null);
    setLoading(false);
  }, [groupId]);

  useEffect(() => {
    if (authLoading) return;
    setState(null);
    setError(null);
    setJoinBusy(false);
    if (!user) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void loadState();
  }, [authLoading, user, loadState]);

  async function join() {
    setJoinBusy(true);
    const answer = await api<{ ok: boolean; membership: string }>(
      `/api/groups/${encodeURIComponent(groupId)}/join`,
      { method: "POST", body: JSON.stringify({}) },
    );
    setJoinBusy(false);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push(
      answer.data.membership === "pending"
        ? "Đã gửi yêu cầu tham gia. Chờ Owner duyệt."
        : "Bạn đã tham gia nhóm.",
      "success",
    );
    await loadState();
  }

  async function cancelJoin() {
    setJoinBusy(true);
    const answer = await api(`/api/groups/${encodeURIComponent(groupId)}/join`, {
      method: "DELETE",
    });
    setJoinBusy(false);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push("Đã huỷ yêu cầu tham gia.", "success");
    await loadState();
  }

  if (authLoading || (user && loading)) {
    return (
      <div className="grid min-h-[60vh] place-items-center">
        <Spinner size={26} className="text-indigo-500" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-16">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-indigo-50 text-indigo-500 dark:bg-indigo-500/10 dark:text-indigo-300">
            <Hash size={26} />
          </div>
          <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
            Đăng nhập để xem nhóm
          </h1>
          <p className="mt-2 text-[13px] text-slate-500 dark:text-slate-400">
            Bạn cần tài khoản UnitedChat để tham gia nhóm và đọc tin nhắn.
          </p>
          <div className="mt-6 flex justify-center gap-2">
            <Link to="/sign-in">
              <Button>Đăng nhập</Button>
            </Link>
            <Link to="/sign-up">
              <Button variant="secondary">Tạo tài khoản</Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-16">
        <div className="rounded-2xl border border-rose-200 bg-white p-8 text-center shadow-sm dark:border-rose-500/30 dark:bg-slate-900">
          <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-rose-50 text-rose-500 dark:bg-rose-500/10">
            <Alert size={26} />
          </div>
          <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
            Không mở được nhóm
          </h1>
          <p className="mt-2 text-[13px] text-slate-500 dark:text-slate-400">{error}</p>
          <Link to="/" className="mt-6 inline-block">
            <Button variant="secondary">Về trang chủ</Button>
          </Link>
        </div>
      </div>
    );
  }

  if (isMemberState(state)) {
    return (
      <Navigate
        to={`/messages/${encodeURIComponent(state.conversationId)}`}
        replace
      />
    );
  }

  if (!state) return null;

  if (!state.exists) {
    return (
      <div className="mx-auto w-full max-w-lg px-4 py-16">
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-300">
            <Hash size={26} />
          </div>
          <h1 className="text-xl font-extrabold text-slate-900 dark:text-white">
            Nhóm không tồn tại
          </h1>
          <p className="mt-2 text-[13px] text-slate-500 dark:text-slate-400">
            Group ID <span className="font-mono">{groupId}</span> không hợp lệ hoặc nhóm đã bị xoá.
          </p>
          <Link to="/" className="mt-6 inline-block">
            <Button variant="secondary">Về trang chủ</Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-10 sm:py-16">
      <Link
        to="/"
        className="mb-5 inline-flex items-center gap-1 text-[12.5px] font-semibold text-slate-500 hover:text-indigo-600 dark:text-slate-400"
      >
        <ChevronLeft size={15} /> Trang chủ
      </Link>
      <div className="uc-fade overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl shadow-slate-900/5 dark:border-slate-800 dark:bg-slate-900">
        <div className="h-32 bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 sm:h-40" />
        <div className="relative px-6 pb-7">
          <div className="-mt-10 mb-4 grid h-20 w-20 place-items-center rounded-2xl border-4 border-white bg-slate-900 text-white shadow-lg dark:border-slate-900">
            <Lock size={30} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-black text-slate-900 dark:text-white">
              Nhóm riêng tư
            </h1>
            {state.status === "suspended" ? (
              <Badge tone="rose">Tạm ngừng</Badge>
            ) : (
              <Badge tone="indigo">Cần tham gia</Badge>
            )}
          </div>
          <p className="mt-2 max-w-lg text-[13px] leading-relaxed text-slate-500 dark:text-slate-400">
            Nội dung và thành viên của nhóm này được ẩn với người chưa tham gia.
            {state.requireOwnerApproval
              ? " Owner cần duyệt yêu cầu của bạn trước khi vào nhóm."
              : " Bạn có thể tham gia ngay."}
          </p>
          <p className="mt-4 inline-flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-1.5 font-mono text-[11.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <Hash size={13} /> {groupId}
            <button
              type="button"
              className="ml-1 text-indigo-600 dark:text-indigo-400"
              onClick={() => {
                void navigator.clipboard?.writeText(groupId);
                toast.push("Đã sao chép Group ID.", "success");
              }}
              aria-label="Sao chép Group ID"
            >
              <Copy size={13} />
            </button>
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-2">
            {state.status === "suspended" ? (
              <p className="rounded-lg bg-rose-50 px-3 py-2 text-[12.5px] font-medium text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
                Nhóm đang bị tạm ngừng, chưa thể tham gia.
              </p>
            ) : state.membership === "pending" ? (
              <>
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] font-medium text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                  Yêu cầu của bạn đang chờ Owner duyệt.
                </p>
                <Button
                  variant="secondary"
                  loading={joinBusy}
                  onClick={() => void cancelJoin()}
                >
                  Huỷ yêu cầu
                </Button>
              </>
            ) : (
              <Button
                loading={joinBusy}
                onClick={() => void join()}
                icon={<Users size={16} />}
              >
                {state.requireOwnerApproval ? "Gửi yêu cầu tham gia" : "Tham gia ngay"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
