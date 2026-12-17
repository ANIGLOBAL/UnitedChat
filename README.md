# UnitedChat

Hợp nhất ChatIndex + ChatSpace thành một sản phẩm: **UI SPA React Router** tĩnh trên GitHub Pages và **API Cloudflare Worker** (D1, Durable Objects, B2, Better Auth). Nhóm chat dùng chung mô hình hội thoại chuẩn; ChatSpace cũ chỉ còn tương thích qua API/route legacy.

```
UnitedChat/
├─ ui/    # React Router 8 SPA + Tailwind 4, build tĩnh
├─ api/   # Cloudflare Worker API-only + D1 migrations
└─ .github/workflows/pages.yml
```

## Chạy local

```powershell
# API
cd api
npm install
Copy-Item .dev.vars.example .dev.vars   # điền secret local
npm run db:migrate:local
npm run dev                              # API: http://localhost:5173

# UI (terminal khác)
cd ui
npm install
npm run dev                              # UI: http://localhost:5174
```

UI đọc cấu hình runtime từ `ui/public/api-config.js`:

```js
window.UNITEDCHAT_CONFIG = {
  api: "https://unitedchat-api.aniviet.workers.dev", // local: http://localhost:5173
  site: "",
  name: "UnitedChat",
  // base: "/UnitedChat", // tuỳ chọn; mặc định tự nhận từ URL asset
};
```

## Cấu hình backend

1. Dùng chung D1 `aniglobal-db` đã cấu hình trong `api/wrangler.jsonc` (không tạo DB riêng):

   ```powershell
   cd api
   npm run db:migrate:remote
   ```

2. Tạo bucket B2 `UnitedChat`, điền `B2_BUCKET_ID` trong `wrangler.jsonc`, rồi đặt secret:

   ```powershell
   npx wrangler secret put B2_KEY_ID
   npx wrangler secret put B2_APPLICATION_KEY
   ```

   Key B2 phải giới hạn đúng bucket. Không commit key vào repo.

3. Turnstile (tuỳ chọn): điền `TURNSTILE_SITE_KEY` trong `wrangler.jsonc` và secret `TURNSTILE_SECRET_KEY`. Khi secret trống, server bỏ qua kiểm tra.

4. Secret bắt buộc khác: `SESSION_SIGNING_SECRET`, `TOTP_ENCRYPTION_KEY`, `CONVERSATION_KEY_ENCRYPTION_KEY` (32-128 ký tự hex).

5. CORS/trusted origin: sửa `UI_ORIGIN` trong `wrangler.jsonc` thành origin GitHub Pages, ví dụ `https://aniglobal.github.io` (không kèm path).

6. Deploy API:

   ```powershell
   cd api
   npm run deploy
   ```

   Tạo admin đầu tiên bằng `npm run bootstrap:admin`:

   ```powershell
   $env:UNITEDCHAT_ADMIN_USERNAME = "owner"
   $env:UNITEDCHAT_ADMIN_EMAIL = "you@example.com"
   $env:UNITEDCHAT_ADMIN_PASSWORD = "..."
   npm run bootstrap:admin
   ```

## Deploy UI lên GitHub Pages

Workflow `.github/workflows/pages.yml` build `ui/` và publish `ui/build/client` (gồm `index.html`, `404.html`, asset). Trong repo Settings → Pages, chọn **Source: GitHub Actions**.

Base mặc định là `/<tên-repo>/`. Nếu dùng user site hoặc path khác, đặt repository variable `UNITEDCHAT_BASE` (ví dụ `/` hoặc `/UnitedChat/`).

Build thủ công:

```powershell
cd ui
$env:UNITEDCHAT_BASE = "/UnitedChat/"
npm run build
```

`scripts/write-index.mjs` dựng lại `index.html` + `404.html` với đúng prefix; router tự nhận basename từ URL của asset nên không cần sửa code khi đổi path.

## Meeting (Jitsi)

- Meeting dùng Jitsi công khai (`meet.jit.si`) qua IFrame API, bọc trong Media Provider Adapter; Jitsi xử lý media/signaling, UnitedChat quản lý quyền, host, thành viên, trạng thái và giới hạn.
- API: `GET/POST /api/conversations/:id/meeting`; `POST .../join`, `.../heartbeat`, `.../leave`, `.../end`; `POST .../participants/:userId/mute` và `.../participants/:userId/kick`.
- Giới hạn người tham gia theo gói của host: Free 5, Basic 10, Premium 30. Mỗi conversation chỉ có một Meeting active. Host rời phòng sẽ chuyển cho người còn hoạt động; mất heartbeat quá 90 giây bị coi là rời phòng.
- Client chỉ nhận `roomName`/`password`/cấu hình media qua session của người tham gia; các API xem trạng thái không trả về các trường này. Chat trong phòng dùng lại tin nhắn của conversation và không có nút xoá tin.
- Chạy migration `0011_meetings.sql` (`npm run db:migrate:local` hoặc `npm run db:migrate:remote`) trước khi dùng. Bảng mới: `unitedchat_meeting`, `unitedchat_meetingParticipant`; partial unique index bảo đảm một Meeting active mỗi conversation.
- Cần `SESSION_SIGNING_SECRET` và `CONVERSATION_KEY_ENCRYPTION_KEY` (32-128 ký tự hex) trong secret; thiếu một trong hai sẽ lỗi khi tạo/băm khoá hội thoại.
- **Giới hạn Jitsi công khai:** khi kiểm thử không có moderator đăng nhập, `meet.jit.si` không cho bắt đầu phòng mới và hiển thị yêu cầu đăng nhập để trở thành moderator. Chưa xác minh được giới hạn 95 phút hay bảo vệ phòng chỉ bằng link trên môi trường live; cần tài khoản moderator hợp lệ hoặc cân nhắc provider khác nếu cần các bảo đảm đó.

## Kiểm tra

```powershell
cd api; npm run typecheck; npm run build
cd ..\ui; npm run typecheck; npm run build
```

## Ghi chú

- Client **không gửi tin qua WebSocket**; WS chỉ nhận broadcast. Mọi thao tác gửi/sửa/xoá đi qua REST để kiểm tra quyền.
- File/ảnh tải qua `GET /api/files/:id` cần session cookie; ảnh cross-origin dựa trên cookie `SameSite=None; Secure`.
- Nhóm chat dùng mô hình hội thoại chuẩn: `unitedchat_conversation` (`kind='group'`), thành viên/quyền (`owner`, `admin`, `member`) trong `unitedchat_conversationParticipant`, metadata riêng trong `unitedchat_groupSpace`. DM vẫn là `kind='dm'`.
- Nhóm mới nhận Group ID dạng `grp-<hex>`; Group ID của Space đã migrate được giữ nguyên. `/api/groups/*` là API chuẩn, `/api/spaces/*` là wrapper tương thích; link legacy `/groups/:groupId` vẫn hoạt động.
- Duyệt thành viên bật/tắt bằng `requireOwnerApproval`; khi tắt, người dùng vào nhóm ngay và yêu cầu chờ cũ (nếu có) được đánh dấu đã duyệt khi họ vào trực tiếp. `allowMemberChat=false` chỉ chặn `member` gửi tin; nhóm bị tạm ngưng vẫn đọc được nhưng không gửi tin, vào nhóm hay duyệt thành viên.
- Hạn mức nhóm theo gói Free/Basic/Premium lần lượt 1/2/3 nhóm sở hữu; admin không giới hạn. Chỉ Owner được chuyển quyền sở hữu và người nhận không được vượt hạn mức. Xoá nhóm sẽ xoá conversation, thành viên, yêu cầu tham gia, Meeting và metadata liên quan, sau đó purge toàn bộ storage của `ConversationRoomDO` (đóng WebSocket đang mở bằng mã 1000).
- Migration `0010_unify_group_chat.sql` chuyển Space cũ sang nhóm chuẩn, giữ metadata/role/yêu cầu chờ và gộp công tắc tạo nhóm; `0011_meetings.sql` thêm schema Meeting.
