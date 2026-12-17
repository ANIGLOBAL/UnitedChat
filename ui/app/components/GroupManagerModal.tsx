import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";

import {
  Camera,
  Check,
  Copy,
  Crown,
  Hash,
  Shield,
  Trash,
  Users,
  X,
} from "./icons";
import {
  Avatar,
  Badge,
  Button,
  EmptyState,
  IconButton,
  Modal,
  Spinner,
  Switch,
  cx,
  inputClass,
  labelClass,
  useToast,
} from "./ui";
import {
  api,
  fileUrl,
  formatRelative,
  gradientFor,
  uploadFile,
  type GroupMember,
  type GroupMeta,
  type GroupRole,
  type JoinRequest,
} from "~/lib/api";

type GroupTab = "info" | "members" | "requests";

type ConfirmState = {
  title: string;
  description: string;
  label?: string;
  action: () => Promise<void>;
};

export function GroupManagerModal({
  open,
  onClose,
  group,
  initialTab = "info",
  onChanged,
  onExit,
}: {
  open: boolean;
  onClose: () => void;
  group: GroupMeta;
  initialTab?: GroupTab;
  onChanged: () => Promise<void> | void;
  onExit: (reason: "left" | "deleted") => void;
}) {
  const toast = useToast();
  const isOwner = group.role === "owner";
  const canAdd = isOwner || group.role === "admin";
  const [tab, setTab] = useState<GroupTab>(initialTab);
  const [displayName, setDisplayName] = useState(group.displayName);
  const [description, setDescription] = useState(group.description ?? "");
  const [approval, setApproval] = useState(group.requireOwnerApproval);
  const [memberChat, setMemberChat] = useState(group.allowMemberChat);
  const [avatarFileId, setAvatarFileId] = useState(group.avatarFileId);
  const [coverFileId, setCoverFileId] = useState(group.coverFileId);
  const [transferTo, setTransferTo] = useState("");
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [requestsLoading, setRequestsLoading] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState<"avatar" | "cover" | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const avatarInput = useRef<HTMLInputElement | null>(null);
  const coverInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setIdentifier("");
    setConfirm(null);
    setTransferTo("");
  }, [open, initialTab, group.groupId]);

  useEffect(() => {
    if (!open) return;
    setDisplayName(group.displayName);
    setDescription(group.description ?? "");
    setApproval(group.requireOwnerApproval);
    setMemberChat(group.allowMemberChat);
    setAvatarFileId(group.avatarFileId);
    setCoverFileId(group.coverFileId);
  }, [
    open,
    group.groupId,
    group.displayName,
    group.description,
    group.requireOwnerApproval,
    group.allowMemberChat,
    group.avatarFileId,
    group.coverFileId,
  ]);

  const refreshMembers = useCallback(async () => {
    setMembersLoading(true);
    const answer = await api<{ members: GroupMember[] }>(
      `/api/groups/${encodeURIComponent(group.groupId)}/members`,
    );
    setMembersLoading(false);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    setMembers(answer.data.members);
  }, [group.groupId, toast]);

  const refreshRequests = useCallback(async () => {
    setRequestsLoading(true);
    const answer = await api<{ requests: JoinRequest[] }>(
      `/api/groups/${encodeURIComponent(group.groupId)}/requests`,
    );
    setRequestsLoading(false);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    setRequests(answer.data.requests);
  }, [group.groupId, toast]);

  useEffect(() => {
    if (!open) return;
    void refreshMembers();
    if (isOwner) void refreshRequests();
    else setRequests([]);
  }, [open, isOwner, refreshMembers, refreshRequests]);

  async function upload(kind: "avatar" | "cover", file: File | undefined) {
    if (!file) return;
    setUploading(kind);
    const answer = await uploadFile(file);
    setUploading(null);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    if (kind === "avatar") setAvatarFileId(answer.data.id);
    else setCoverFileId(answer.data.id);
  }

  async function save() {
    if (!displayName.trim()) {
      toast.push("Nhập tên nhóm.", "error");
      return;
    }
    setBusy(true);
    const answer = await api<GroupMeta>(
      `/api/groups/${encodeURIComponent(group.groupId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          displayName: displayName.trim(),
          description: description.trim(),
          requireOwnerApproval: approval,
          allowMemberChat: memberChat,
          ...(avatarFileId ? { avatarFileId } : {}),
          ...(coverFileId ? { coverFileId } : {}),
        }),
      },
    );
    setBusy(false);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push("Đã lưu thông tin nhóm.", "success");
    await onChanged();
    onClose();
  }

  async function transfer() {
    if (!transferTo) return;
    setBusy(true);
    const answer = await api(
      `/api/groups/${encodeURIComponent(group.groupId)}/transfer`,
      {
        method: "POST",
        body: JSON.stringify({ userId: transferTo }),
      },
    );
    setBusy(false);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push("Đã chuyển quyền Owner.", "success");
    await onChanged();
    onClose();
  }

  async function removeGroup() {
    const answer = await api(`/api/groups/${encodeURIComponent(group.groupId)}`, {
      method: "DELETE",
    });
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push("Đã xoá nhóm.", "success");
    onClose();
    onExit("deleted");
  }

  async function leaveGroup() {
    const answer = await api(
      `/api/groups/${encodeURIComponent(group.groupId)}/leave`,
      { method: "DELETE" },
    );
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push("Đã rời nhóm.", "success");
    onClose();
    onExit("left");
  }

  async function addMember() {
    const value = identifier.trim();
    if (!value) {
      toast.push("Nhập username hoặc User ID.", "error");
      return;
    }
    setActionBusy("add");
    const answer = await api(
      `/api/groups/${encodeURIComponent(group.groupId)}/members`,
      {
        method: "POST",
        body: JSON.stringify({ identifier: value }),
      },
    );
    setActionBusy(null);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    setIdentifier("");
    toast.push("Đã thêm thành viên.", "success");
    await refreshMembers();
    await onChanged();
  }

  async function setRole(target: string, role: "admin" | "member") {
    setActionBusy(`role:${target}`);
    const answer = await api(
      `/api/groups/${encodeURIComponent(group.groupId)}/members/${encodeURIComponent(target)}`,
      { method: "PATCH", body: JSON.stringify({ role }) },
    );
    setActionBusy(null);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push(role === "admin" ? "Đã thăng cấp Admin." : "Đã chuyển về Member.", "success");
    await refreshMembers();
    await onChanged();
  }

  async function kick(target: string) {
    setActionBusy(`kick:${target}`);
    const answer = await api(
      `/api/groups/${encodeURIComponent(group.groupId)}/members/${encodeURIComponent(target)}`,
      { method: "DELETE" },
    );
    setActionBusy(null);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push("Đã xoá thành viên khỏi nhóm.", "success");
    await refreshMembers();
    await onChanged();
  }

  async function decide(requestId: string, decision: "approve" | "reject") {
    setActionBusy(`request:${requestId}`);
    const answer = await api(
      `/api/groups/${encodeURIComponent(group.groupId)}/requests/${encodeURIComponent(requestId)}`,
      { method: "POST", body: JSON.stringify({ action: decision }) },
    );
    setActionBusy(null);
    if (!answer.ok) {
      toast.push(answer.error, "error");
      return;
    }
    toast.push(
      decision === "approve" ? "Đã duyệt yêu cầu tham gia." : "Đã từ chối yêu cầu.",
      "success",
    );
    await refreshRequests();
    if (decision === "approve") await refreshMembers();
    await onChanged();
  }

  function roleTone(role: GroupRole): "amber" | "indigo" | "slate" {
    if (role === "owner") return "amber";
    if (role === "admin") return "indigo";
    return "slate";
  }

  function canKick(member: GroupMember) {
    if (member.role === "owner") return false;
    if (isOwner) return true;
    return group.role === "admin" && member.role === "member";
  }

  const cover = coverFileId ? fileUrl(coverFileId) : null;
  const tabs: { key: GroupTab; label: string; icon: React.ReactNode; ownerOnly?: boolean }[] = [
    { key: "info", label: "Thông tin", icon: <Hash size={14} /> },
    { key: "members", label: "Thành viên", icon: <Users size={14} /> },
    { key: "requests", label: "Yêu cầu", icon: <Check size={14} />, ownerOnly: true },
  ];
  const footer =
    tab === "info" && isOwner ? (
      <>
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Huỷ
        </Button>
        <Button loading={busy} disabled={uploading !== null} onClick={() => void save()}>
          Lưu thay đổi
        </Button>
      </>
    ) : (
      <Button variant="secondary" onClick={onClose}>
        Đóng
      </Button>
    );

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title="Quản lý nhóm"
        description={`${group.displayName} · Group ID: ${group.groupId}`}
        size="lg"
        footer={footer}
      >
        <div className="mb-4 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          {tabs
            .filter((item) => !item.ownerOnly || isOwner)
            .map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={cx(
                  "flex items-center justify-center gap-1.5 rounded-lg py-2 text-[12.5px] font-semibold transition",
                  tab === item.key
                    ? "bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white"
                    : "text-slate-500 hover:text-slate-700 dark:text-slate-400",
                )}
              >
                {item.icon}
                {item.label}
                {item.key === "requests" && requests.length > 0 ? (
                  <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white">
                    {requests.length}
                  </span>
                ) : null}
              </button>
            ))}
        </div>

        {tab === "info" ? (
          <div className="space-y-5">
            <div className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-700">
              <div className="relative h-28">
                {cover ? (
                  <img src={cover} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className={`h-full w-full bg-gradient-to-br ${gradientFor(displayName || group.displayName)}`} />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/55 to-transparent" />
                <div className="absolute bottom-3 left-3">
                  <Avatar
                    name={displayName || group.displayName}
                    fileId={avatarFileId}
                    size="xl"
                    ring
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                <Badge tone={roleTone(group.role)}>{group.role}</Badge>
                {group.status === "suspended" ? <Badge tone="rose">Tạm ngừng</Badge> : null}
                {!group.allowMemberChat ? <Badge tone="amber">Hạn chế chat</Badge> : null}
                {!group.requireOwnerApproval ? <Badge tone="emerald">Tham gia tự do</Badge> : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3.5 py-2.5 dark:border-slate-700">
              <div className="flex min-w-0 items-center gap-2">
                <Hash size={14} className="shrink-0 text-slate-400" />
                <span className="truncate font-mono text-[12px] text-slate-600 dark:text-slate-300">
                  {group.groupId}
                </span>
              </div>
              <Button
                size="sm"
                variant="secondary"
                icon={<Copy size={13} />}
                onClick={() => {
                  void navigator.clipboard?.writeText(group.groupId);
                  toast.push("Đã sao chép Group ID.", "success");
                }}
              >
                Sao chép Group ID
              </Button>
            </div>

            {isOwner ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <p className={labelClass}>Ảnh đại diện nhóm</p>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={uploading === "avatar"}
                      icon={<Camera size={14} />}
                      onClick={() => avatarInput.current?.click()}
                    >
                      Đổi ảnh đại diện
                    </Button>
                    <input
                      ref={avatarInput}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(event) => {
                        void upload("avatar", event.target.files?.[0]);
                        event.target.value = "";
                      }}
                    />
                  </div>
                  <div>
                    <p className={labelClass}>Ảnh bìa nhóm</p>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={uploading === "cover"}
                      icon={<Camera size={14} />}
                      onClick={() => coverInput.current?.click()}
                    >
                      Đổi ảnh bìa
                    </Button>
                    <input
                      ref={coverInput}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(event) => {
                        void upload("cover", event.target.files?.[0]);
                        event.target.value = "";
                      }}
                    />
                  </div>
                </div>

                <div>
                  <label className={labelClass} htmlFor="group-settings-name">
                    Tên nhóm
                  </label>
                  <input
                    id="group-settings-name"
                    value={displayName}
                    maxLength={80}
                    onChange={(event) => setDisplayName(event.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="group-settings-description">
                    Mô tả
                  </label>
                  <textarea
                    id="group-settings-description"
                    value={description}
                    maxLength={500}
                    onChange={(event) => setDescription(event.target.value)}
                    rows={3}
                    className={inputClass}
                  />
                </div>

                <div className="space-y-3 rounded-xl border border-slate-200 p-3.5 dark:border-slate-700">
                  <Switch
                    checked={approval}
                    onChange={setApproval}
                    label="Duyệt thành viên mới"
                    description="Người muốn vào nhóm cần Owner chấp thuận trước khi tham gia."
                  />
                  <div className="h-px bg-slate-100 dark:bg-slate-800" />
                  <Switch
                    checked={memberChat}
                    onChange={setMemberChat}
                    label="Cho phép thành viên nhắn tin"
                    description="Tắt để chỉ Owner/Admin được gửi tin nhắn."
                  />
                </div>

                <div>
                  <p className={labelClass}>Chuyển quyền Owner</p>
                  <div className="flex gap-2">
                    <select
                      value={transferTo}
                      onChange={(event) => setTransferTo(event.target.value)}
                      className={inputClass}
                    >
                      <option value="">Chọn thành viên…</option>
                      {members
                        .filter((member) => member.role !== "owner")
                        .map((member) => (
                          <option key={member.userId} value={member.userId}>
                            {member.name || member.username} (@{member.username})
                          </option>
                        ))}
                    </select>
                    <Button
                      variant="secondary"
                      disabled={!transferTo || busy}
                      onClick={() => void transfer()}
                    >
                      Chuyển
                    </Button>
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                    Người nhận phải là thành viên và còn hạn mức sở hữu nhóm.
                  </p>
                </div>

                <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3.5 dark:border-rose-500/20 dark:bg-rose-500/5">
                  <p className="text-[13px] font-bold text-rose-700 dark:text-rose-300">Xoá nhóm</p>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-rose-600/80 dark:text-rose-300/70">
                    Toàn bộ thành viên, yêu cầu tham gia và tin nhắn sẽ bị xoá vĩnh viễn. Group ID
                    không thể dùng lại.
                  </p>
                  <Button
                    size="sm"
                    variant="danger"
                    className="mt-2.5"
                    icon={<Trash size={14} />}
                    onClick={() =>
                      setConfirm({
                        title: "Xoá nhóm?",
                        description: `“${group.displayName}” sẽ bị xoá vĩnh viễn. Group ID sẽ bị thu hồi.`,
                        label: "Xoá vĩnh viễn",
                        action: removeGroup,
                      })
                    }
                  >
                    Xoá vĩnh viễn
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div>
                  <p className={labelClass}>Tên nhóm</p>
                  <p className="text-[14px] font-bold text-slate-900 dark:text-white">
                    {group.displayName}
                  </p>
                </div>
                <div>
                  <p className={labelClass}>Mô tả</p>
                  <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
                    {group.description || "Nhóm này chưa có mô tả."}
                  </p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3.5 dark:border-rose-500/20 dark:bg-rose-500/5">
                  <p className="text-[13px] font-bold text-rose-700 dark:text-rose-300">Rời nhóm</p>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-rose-600/80 dark:text-rose-300/70">
                    Bạn sẽ không thể đọc tin nhắn mới cho tới khi tham gia lại.
                  </p>
                  <Button
                    size="sm"
                    variant="danger"
                    className="mt-2.5"
                    onClick={() =>
                      setConfirm({
                        title: "Rời nhóm?",
                        description: "Bạn sẽ không thể đọc tin nhắn mới cho tới khi tham gia lại.",
                        label: "Rời nhóm",
                        action: leaveGroup,
                      })
                    }
                  >
                    Rời nhóm
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : null}

        {tab === "members" ? (
          <div className="space-y-4">
            {canAdd ? (
              group.status === "suspended" ? (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-[12px] font-medium text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                  Nhóm đang tạm ngừng nên chưa thể thêm thành viên.
                </p>
              ) : (
                <div>
                  <label className={labelClass} htmlFor="group-add-member">
                    Thêm thành viên
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="group-add-member"
                      value={identifier}
                      onChange={(event) => setIdentifier(event.target.value)}
                      placeholder="username hoặc User ID"
                      className={inputClass}
                    />
                    <Button
                      variant="secondary"
                      loading={actionBusy === "add"}
                      disabled={!identifier.trim()}
                      onClick={() => void addMember()}
                    >
                      Thêm
                    </Button>
                  </div>
                </div>
              )
            ) : null}

            {membersLoading && members.length === 0 ? (
              <div className="grid place-items-center py-10">
                <Spinner size={22} className="text-indigo-500" />
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {members.map((member) => (
                  <li key={member.userId} className="flex items-center gap-3 py-2.5">
                    <Avatar name={member.name} fileId={member.avatarFileId} size="md" />
                    <div className="min-w-0 flex-1">
                      <Link
                        to={`/u/${member.username}`}
                        className="flex items-center gap-1.5 truncate text-[13px] font-bold text-slate-800 hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-400"
                      >
                        {member.name || member.username}
                        {member.role === "owner" ? (
                          <Crown size={13} className="shrink-0 text-amber-500" />
                        ) : member.role === "admin" ? (
                          <Shield size={13} className="shrink-0 text-indigo-500" />
                        ) : null}
                      </Link>
                      <p className="truncate text-[11px] text-slate-400">
                        @{member.username} · tham gia {formatRelative(member.joinedAt)}
                      </p>
                    </div>
                    <Badge tone={roleTone(member.role)}>{member.role}</Badge>
                    {isOwner && member.role !== "owner" ? (
                      <div className="flex gap-1">
                        <IconButton
                          label={member.role === "admin" ? "Hạ xuống Member" : "Thăng cấp Admin"}
                          disabled={actionBusy === `role:${member.userId}`}
                          onClick={() =>
                            void setRole(member.userId, member.role === "admin" ? "member" : "admin")
                          }
                        >
                          {member.role === "admin" ? <X size={15} /> : <Shield size={15} />}
                        </IconButton>
                        <IconButton
                          label="Xoá khỏi nhóm"
                          disabled={actionBusy === `kick:${member.userId}`}
                          className="text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                          onClick={() =>
                            setConfirm({
                              title: `Xoá ${member.name || member.username}?`,
                              description: "Thành viên này sẽ bị đưa ra khỏi nhóm ngay lập tức.",
                              label: "Xoá khỏi nhóm",
                              action: () => kick(member.userId),
                            })
                          }
                        >
                          <Trash size={15} />
                        </IconButton>
                      </div>
                    ) : null}
                    {!isOwner && canKick(member) ? (
                      <IconButton
                        label="Xoá khỏi nhóm"
                        disabled={actionBusy === `kick:${member.userId}`}
                        className="text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                        onClick={() =>
                          setConfirm({
                            title: `Xoá ${member.name || member.username}?`,
                            description: "Thành viên này sẽ bị đưa ra khỏi nhóm ngay lập tức.",
                            label: "Xoá khỏi nhóm",
                            action: () => kick(member.userId),
                          })
                        }
                      >
                        <Trash size={15} />
                      </IconButton>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {isOwner && tab === "requests" ? (
          <div>
            {requestsLoading && requests.length === 0 ? (
              <div className="grid place-items-center py-10">
                <Spinner size={22} className="text-indigo-500" />
              </div>
            ) : requests.length === 0 ? (
              <EmptyState icon={<Check size={22} />} title="Không có yêu cầu mới" />
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {requests.map((request) => (
                  <li key={request.requestId} className="flex items-center gap-3 py-2.5">
                    <Avatar name={request.name || request.username} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-bold text-slate-800 dark:text-slate-100">
                        {request.name || request.username}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        @{request.username} · {formatRelative(request.createdAt)}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      loading={actionBusy === `request:${request.requestId}`}
                      onClick={() => void decide(request.requestId, "approve")}
                    >
                      Duyệt
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={actionBusy === `request:${request.requestId}`}
                      onClick={() => void decide(request.requestId, "reject")}
                    >
                      Từ chối
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Huỷ
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const action = confirm?.action;
                setConfirm(null);
                if (action) void action();
              }}
            >
              {confirm?.label ?? "Xác nhận"}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
          Hành động này không thể hoàn tác.
        </p>
      </Modal>
    </>
  );
}
