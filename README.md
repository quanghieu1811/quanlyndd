# Hệ Thống Quản Lý Thi Đua & Nề Nếp Học Đường

Tài liệu này mô tả **kiến trúc và cơ chế vận hành thực tế** của hệ thống — từ kiến trúc Full-stack SPA & PWA, luồng dữ liệu thời gian thực, xác thực & phân quyền chặt chẽ, lõi tính điểm – khóa sổ, cơ chế ẩn danh giao diện & ẩn danh dữ liệu AI (Data Masking), OCR, thông báo đẩy FCM cho đến trình chiếu hai màn hình và xuất báo cáo.

---

## 1. Kiến trúc tổng thể (Full-Stack SPA + PWA)

Hệ thống được xây dựng trên nền **React 19 + TypeScript + Vite 8 + Tailwind CSS v4** kết hợp **Backend Express (`api/index.ts`)**:

- **Server phát triển & Production (`server.ts`)**: Khởi chạy Express trên cổng `3000`, gắn trực tiếp `vite.middlewares` ở chế độ dev (`npm run dev`) hoặc phục vụ bản build `dist/` ở chế độ production (`npm run start`).
- **Triển khai Serverless (`vercel.json` -> `api/index.ts`)**: Toàn bộ API `/api/*` đi qua Express app trong `api/index.ts`; các đường dẫn còn lại trả về `index.html` để điều hướng phía client.
- **Mở giao diện tức thì & Nạp song song (`src/App.tsx`)**: Giao diện chính hiển thị ngay lập tức khi mở trang; quá trình xác thực và đồng bộ dữ liệu Firestore chạy nền song song (kèm biểu tượng trạng thái không chặn thao tác và timeout an toàn 5 giây).
- **Giao diện thích ứng Desktop / Mobile (`src/App.tsx` & `MobileScoreView.tsx`)**: Theo dõi breakpoint `< 768px` theo thời gian thực để chuyển đổi mượt mà giữa thanh điều hướng Desktop (`Navbar` + từng module) và giao diện Mobile tối ưu cảm ứng (`MobileScoreView`).
- **Progressive Web App & Offline (`vite.config.ts`, `src/hooks/usePWAInstall.ts`, `src/hooks/useOnlineStatus.ts`)**: Tích hợp `vite-plugin-pwa` (chế độ `registerType: 'prompt'` tránh tự reload trang), hỗ trợ cài đặt thành ứng dụng, chỉ báo trạng thái mạng (`OfflineIndicator`) và Service Worker cho Web Push.
- **Điều hướng đồng bộ URL (`src/utils/router.ts`)**: Đồng bộ tab và modal (`/home`, `/to-1`..`/to-4`, `/xep-hang-to`, `/xep-hang-thang`, `/tien-trinh-hoc-sinh`, `/dashboard`, `/in-bao-cao`, `/hom-thu`, `/nop-ho-so`, `/tam-tu-cua-em`, `/trinh-chieu`, `/man-hinh-chieu`, `/login`, ...) với Browser History.

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                        CLIENT (React 19 SPA + PWA)                      │
│  AuthContext ──► Eager onSnapshot Listeners ──► Privacy & Data Masking  │
│       │                    │                           │                │
│       ▼                    ▼                           ▼                │
│  Bearer Token (RAM)   Firestore (17 Collections)   UI / Export / AI     │
└───────┬────────────────────┬───────────────────────────┬────────────────┘
        │ /api/auth/*        │ Real-time & Legacy Mirror │ /api/ai-*, /api/fcm/*
        ▼                    ▼                           ▼
┌────────────────────────────┐              ┌─────────────────────────────┐
│  BACKEND (api/index.ts)    │              │ GOOGLE GENAI, FCM & FIRESTORE│
│ • Xác thực & Ký HMAC Token │              │ • AI Chat (Multi-Key + SSE) │
│ • Verify Google ID Token   │◄────────────►│ • OCR Ảnh / Chữ viết tay    │
│ • Enforce Data Isolation   │  REST / SDK  │ • FCM Web Push Notification │
└────────────────────────────┘              └─────────────────────────────┘
```

---

## 2. Bộ máy Dữ liệu Thời gian thực (Real-time Data Engine)

Lớp truy cập dữ liệu tập trung tại `src/services/db.ts`, sử dụng **Firebase Firestore** với **17 collections** (đặc tả trong `firebase-blueprint.json`):

1. **Nạp dữ liệu song song ngay khi mở app (`src/App.tsx`)**:
   - Luồng toàn cục: `system_settings`, `notifications`, `supplemental_score_requests`, `parent_doc_configs`, `parent_submissions`, `student_confessions`, `score_reports`, `feature_suggestions`, `week_locks` (toàn trường).
   - Luồng theo lớp (`selectedClassId`): `students`, `scoring_rules`, `point_records`, `week_locks` của lớp đang chọn.
2. **Cô lập dữ liệu đa lớp (`Multi-Class Scoping`)**:
   - Dữ liệu `students`, `scoring_rules`, `point_records`, `week_locks` được phân tách theo `classId` (như `8A1`, `6A1`, `6A4`, `7A5`, `8A3`, `9A3`...).
   - Lớp `8A1` có bộ lọc bổ sung (`getOtherClassNamesFor8A1()` và kiểm tra tiền tố ID) để chống trộn dữ liệu chéo lớp.
3. **Phản chiếu kép tương thích ngược (`src/services/legacySync.ts`)**:
   - Nếu cấu hình `VITE_FIREBASE_LEGACY_DB_ID`, mọi thao tác ghi/sửa/xóa của lớp `8A1` sẽ tự động phản chiếu bất đồng bộ sang cơ sở dữ liệu cũ ở chế độ nền.
4. **Đệm cấu hình cục bộ**:
   - `system_settings/school_config` được lưu đệm vào `localStorage` (`cached_school_system_config`) để hiển thị ngay trước khi `onSnapshot` trả về bản mới nhất.

---

## 3. Bộ máy Xác thực, Phân quyền & Bảo mật

### 3.1. Hệ thống 9 vai trò (RBAC)
Định nghĩa tại `src/types.ts` và `src/context/AuthContext.tsx`:
- **`admin`**: Quản trị toàn trường, cấu hình hệ thống, quản lý lớp/môn/tài khoản, xem hòm thư góp ý, chuyển đổi mọi lớp.
- **`gvcn`**: Giáo viên chủ nhiệm của 1 lớp (`classId`), quản lý học sinh, nội quy, khóa sổ, duyệt đơn, đọc tâm sự kín của lớp mình, xuất báo cáo.
- **`loptruong` / `loppho`**: Ban cán sự lớp, quản lý điểm 4 tổ trong lớp mình; riêng `loptruong` được duyệt đơn xin nhập điểm bổ sung (`canApproveSupplementalRequests`).
- **`to1` – `to4`**: Tổ trưởng phụ trách đúng 1 tổ (`assignedGroup`) trong lớp (`canManageGroup`), được nhập/xóa điểm khi tuần chưa khóa hoặc đang có đơn bổ sung còn hiệu lực.
- **`phhs`**: Phụ huynh học sinh, gắn với `studentId`, `studentName` và `assignedGroup` (tổ của con để điều hướng xem bảng tổ). **Chỉ có quyền xem**, bị chặn hoàn toàn khỏi `canManageGroup`, nhập điểm (`AddPointModal`), xóa điểm (`PointHistoryModal`) và xin nhập điểm bổ sung (`RequestSupplementalScoreModal`).

### 3.2. Đăng nhập & Phiên làm việc (`api/index.ts` & `src/utils/security.ts`)
- **Xác thực phía Server**: Mọi đăng nhập qua `POST /api/auth/login`.
  - Tài khoản `admin`: Đối chiếu qua `ADMIN_PASSWORD`, khóa `scryptSync` thiết lập/đổi mật khẩu, `account_credentials/admin` (PBKDF2), hoặc đăng nhập Google Admin (`ADMIN_EMAILS`) bằng so sánh hằng thời gian `timingSafeStringEqual`.
  - Tài khoản non-admin: Băm mật khẩu bằng **PBKDF2-SHA256 (100.000 iterations + salt 16 bytes)** lưu tại `account_credentials`.
- **Token phiên chỉ lưu trên RAM (`src/utils/sessionTokenStore.ts`)**:
  - Server ký token `payloadB64.hmacSha256Sig` bằng `SESSION_SECRET` (hạn 24 giờ).
  - Client giữ Bearer Token duy nhất trong RAM (xóa sạch token cũ trong `localStorage`).

### 3.3. Liên kết Google (Gmail) 1–1 & Luật bảo mật Firestore (`firestore.rules`)
- Đăng nhập Google (`signInWithPopup`) gửi `idToken` lên `POST /api/auth/google-login` để server xác thực chữ ký RS256, `aud`, `iss` và `email_verified === true`.
- Khóa liên kết 2 chiều qua `google_account_links/{uid}` (có chữ ký `linkProof` HMAC-SHA256) và `username_google_links/{username}` (mỗi tài khoản tối đa 1 Gmail).
- `firestore.rules` áp dụng **Default-Deny**, cấm `list` trên `account_credentials`, cấm plaintext password trên `accounts` và cấm client thường đọc/ghi thông tin xác thực Admin.

---

## 4. Lõi Nghiệp vụ Thi đua, Lịch học & Khóa sổ

### 4.1. Lịch 35 tuần & Quy tắc gom Tháng (`src/utils/academicWeeks.ts`)
- Tự động xác định tuần học hiện tại (`detectCurrentAcademicWeek`) từ `startDate` (mặc định Thứ Hai `07/09/2026`).
- Tuần 1–18 thuộc **Học kỳ 1**; Tuần 19–35 thuộc **Học kỳ 2**.
- **Quy tắc gom tháng (`buildAcademicMonths`)**: Ngày Thứ Hai đầu tuần thuộc tháng nào thì toàn bộ tuần đó thuộc về tháng ấy.

### 4.2. Cơ chế tính điểm & Xếp hạng tự động
- Điểm khởi đầu mỗi học sinh là `baseScore` (mặc định `100`); tổng điểm tuần = `baseScore + Tổng điểm cộng - Tổng điểm trừ`.
- Lỗi cấp trường (`school_penalty`) áp dụng hệ số nhân (`schoolPenaltyMultiplier`, mặc định `x2`); vượt ngưỡng `penaltyWarningThreshold` (mặc định `6` điểm trừ/tuần) sẽ gắn cờ cảnh báo chép phạt.
- **Tự động xếp theo thứ hạng**: Các bảng xếp hạng tổ, bảng điểm tuần, xếp hạng tháng, ma trận 35 tuần và danh sách chọn ẩn danh tự động sắp xếp theo thứ hạng điểm (đã gỡ bỏ tùy chọn xếp theo ABC ở giao diện xếp hạng).
- **Báo cáo sai điểm mọi tuần (`CreateScoreReportModal`)**: Học sinh và phụ huynh có thể báo cáo sai sót điểm số ở **tất cả các tuần** (bao gồm cả tuần đang mở và tuần đã khóa sổ).

### 4.3. Khóa sổ Tuần & Đơn xin nhập bổ sung
- **Lazy Auto-Lock Sweeper (`src/App.tsx`)**: Kiểm tra định kỳ mỗi 15 giây; khi quá mốc `lockDeadline` của tuần có bật `autoLockEnabled`, client tự chốt `isLocked: true` qua `finalizeAutoLock()` và phát thông báo.
- **Đơn xin nhập bổ sung (`supplemental_score_requests`)**: Khi tuần đã khóa, Tổ trưởng gửi đơn xin mở sổ theo số giờ; Admin/GVCN/Lớp trưởng duyệt -> `getActiveSupplementalGrant()` mở khóa tạm thời quyền nhập/xóa điểm cho tổ đó đến mốc `expiresAt`.

---

## 5. Bộ máy Bảo vệ Quyền riêng tư & Ẩn danh dữ liệu (`src/utils/privacyMasking.ts`)

1. **Chế độ Khách (chưa đăng nhập)**:
   - Ẩn danh toàn bộ họ tên học sinh (`Học sinh`), ẩn STT thật và tắt tìm kiếm theo tên.
   - **Giữ nguyên điểm số, thứ hạng và biểu đồ** trên Sổ điểm Tổ, Xếp hạng lớp/tháng, Ma trận 35 tuần và **So sánh đối đầu** (cả Desktop lẫn Mobile).
2. **Chế độ PHHS (Phụ huynh)**:
   - Hiển thị đầy đủ tên thật và chi tiết điểm của **riêng con mình**.
   - Các học sinh khác đều được ẩn danh tên và STT nhưng vẫn giữ nguyên điểm số và thứ hạng, kể cả trong **So sánh đối đầu** (Học sinh 1 cố định là con mình, Học sinh 2 ẩn danh học sinh khác).
3. **Ẩn điểm có kiểm soát**:
   - Hỗ trợ ẩn toàn cục (`systemConfig.hideRankingScores`) và ẩn từng tuần/tháng theo lớp (`hiddenWeeks2_1`, `hiddenMonths2_2`, `hiddenMonths2_3_2`) đối với người dùng ngoài `admin` và `gvcn` (riêng tuần ẩn vẫn hiển thị cho cán bộ quản lý tổ đó).
4. **Ẩn danh dữ liệu trước khi gọi AI (AI Data Masking)**:
   - Trước khi gửi dữ liệu lên API Gemini, `createStudentMaskingMap` tạo bảng ánh xạ 2 chiều để thay toàn bộ tên thật học sinh trong câu hỏi và dữ liệu ngữ cảnh bằng mã giả (`HS01`, `HS02`, ...) qua `maskTextWithStudentAliases` và `maskPayloadWithStudentAliases`.
   - Khi nhận phản hồi từ API (kể cả chế độ streaming SSE), `unmaskTextWithStudentAliases` tự động đổi ngược mã giả về tên thật trước khi hiển thị cho người dùng có quyền xem.

---

## 6. Bộ máy Trợ lý AI, OCR & Thông báo đẩy FCM

### 6.1. Trợ lý AI (`src/services/aiAssistant.ts` & `api/index.ts`)
- **Phân tích ý định & Cắt lát dữ liệu (`dissectQueryIntent` & `buildAuthorizedContext`)**: Trích xuất tuần, dải tuần, tháng, học kỳ, lớp, tổ, tên học sinh, môn học, thứ trong tuần hoặc tách riêng câu hỏi nội quy để chỉ gửi lát cắt dữ liệu liên quan nhất.
- **Cô lập dữ liệu 2 lớp**: Lọc theo vai trò ở cả client và server (`enforceDataIsolation` + `pruneContextForQuery` dựa trên Bearer Token).
- **Multi-Key Failover & Streaming**: Hỗ trợ nhiều API Key trên nhiều dòng trong `VITE_GEMINI_API_KEY`; tự động xoay vòng key khi gặp lỗi `401/403/429`. Sử dụng **`gemini-3.1-flash-lite`** (dự phòng **`gemini-3.5-flash-lite`**) hỗ trợ phản hồi luồng SSE.
- **Giám sát tải thời gian thực (`/api/ai-assistant/status`)**: Theo dõi `activeAiUsers`, `activeWebUsers`, `concurrentRequests`, lưu lượng 60 giây, độ trễ trung bình và trạng thái cụm API Key.

### 6.2. OCR Đọc đơn & Chữ viết tay (`/api/ocr-document`)
- **Tầng 1 (Client - `Tesseract.js`)**: Nhận diện văn bản thô tiếng Việt/Anh ngay trên trình duyệt.
- **Tầng 2 (Server - `gemma-4-31b-it` & `gemma-4-26b-a4b-it`)**: Kết hợp ảnh gốc, văn bản OCR nháp và danh sách học sinh để chuẩn hóa JSON (`detectedStudentName`, `matchedStudentId`, `matchedStudentGroup`, `parentName`, `parentPhone`, `documentType`, `documentDate`, `reasonOrSummary`, `fullText`) điền vào biểu mẫu nộp hồ sơ PHHS.

### 6.3. Thông báo đẩy nền FCM (`src/services/fcm.ts` & `/api/fcm/*`)
- Đăng ký/hủy token thiết bị (`fcm_tokens`), lắng nghe thông báo nền qua `public/firebase-messaging-sw.js` và foreground message trong `App.tsx`.
- Hỗ trợ gửi thông báo đẩy HTTP v1 qua `FIREBASE_SERVICE_ACCOUNT_JSON` (server) và `VITE_FIREBASE_VAPID_KEY` (client).

---

## 7. Các Phân hệ Giao tiếp, Trình chiếu, Đồng bộ & Xuất bản

- **Hòm thư 3 luồng (`MailboxView`)**: Báo cáo sai điểm (`score_reports`), Góp ý ẩn danh/riêng tư cho Admin (`feature_suggestions`), và Đơn xin nhập điểm bổ sung (`supplemental_score_requests`).
- **Cổng Nộp Hồ Sơ PHHS (`ParentSubmissionDeskView`)**: Quản lý danh mục hồ sơ và tiếp nhận ảnh/PDF (có AI OCR) để GVCN/Admin xét duyệt.
- **Tâm tư của em (`StudentConfessionsView`)**: Gửi tâm sự ẩn danh hoặc riêng tư cho GVCN; thả tim dùng Firestore Transaction (`runTransaction`).
- **Trình chiếu màn hình kép (`PresentationControlView`, `PresentationStageView`, `src/services/presentationSync.ts`)**: Điều khiển bài trình chiếu kết quả thi đua (`/trinh-chieu`) đồng bộ thời gian thực với màn hình chiếu toàn màn hình (`/man-hinh-chieu`).
- **Đồng bộ Google Sheets (`src/services/googleSheetsSync.ts`)**: Đọc CSV trực tiếp từ Google Sheets 4 tổ và cập nhật hàng loạt qua `writeBatch`.
- **Trung tâm Xuất bản (`ExportStudioView`, `src/utils/docxExporter.ts`)**: Xuất báo cáo Word (`.docx`), Excel (`.xlsx`), và Poster vinh danh A4 dạng ảnh (`html-to-image`).

---

## 8. Lệnh chạy & Cấu trúc thư mục

### Lệnh chạy (`package.json`)
- `npm run dev`: Chạy máy chủ Express + Vite dev middleware tại cổng `3000` (`tsx server.ts`).
- `npm run build`: Biên dịch frontend production ra thư mục `dist/` (`vite build`).
- `npm run start`: Chạy server Express production phục vụ `dist/` và `/api/*` (`tsx server.ts`).
- `npm run lint`: Kiểm tra kiểu TypeScript toàn dự án (`tsc --noEmit`).

### Biến môi trường chính (`.env.example`)
- **AI & OCR (Server-side)**: `VITE_GEMINI_API_KEY` (hỗ trợ nhiều key trên nhiều dòng).
- **Firebase Client & Web Push**: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_FIREBASE_DATABASE_ID`, `VITE_FIREBASE_LEGACY_DB_ID`, `VITE_FIREBASE_VAPID_KEY`.
- **FCM & Admin Server-side**: `FIREBASE_SERVICE_ACCOUNT_JSON`, `ADMIN_PASSWORD`.
- **Google Sheets Sync (Tùy chọn)**: `VITE_GSHEET_TO1_ID` .. `VITE_GSHEET_TO4_ID`.

### Cấu trúc thư mục
```text
├── api/
│   └── index.ts                    # Express API: Auth, HMAC session, Google verify, AI Multi-Key, OCR, FCM
├── server.ts                       # Entry point HTTP server (dev Vite middleware / prod static)
├── vite.config.ts                  # Cấu hình Vite + Tailwind v4 + VitePWA (registerType: 'prompt')
├── firestore.rules                 # Luật bảo mật Firestore (Default-Deny, PBKDF2 protection, schema rules)
├── firebase-blueprint.json         # Đặc tả cấu trúc 17 collections Firestore
├── vercel.json                     # Cấu hình Serverless Function & SPA rewrite
└── src/
    ├── App.tsx                     # Điều phối trung tâm: mở UI tức thì + tải song song, routing, auto-lock sweeper
    ├── types.ts                    # TypeScript interfaces & types
    ├── context/
    │   ├── AuthContext.tsx         # Quản lý phiên, liên kết Google, RBAC (chặn quyền sửa của PHHS)
    │   └── ThemeContext.tsx        # Chuyển đổi giao diện Sáng / Tối
    ├── firebase/config.ts          # Khởi tạo Firebase App, Auth, GoogleAuthProvider, Firestore
    ├── hooks/
    │   ├── useOnlineStatus.ts      # Theo dõi trạng thái mạng Online / Offline
    │   └── usePWAInstall.ts        # Hỗ trợ lời nhắc cài đặt ứng dụng PWA
    ├── services/
    │   ├── db.ts                   # Lớp CRUD & onSnapshot real-time cho 17 collections
    │   ├── legacySync.ts           # Phản chiếu nền sang DB kế thừa lớp 8A1
    │   ├── aiAssistant.ts          # Query slicing, Data Masking (HS01..), cô lập dữ liệu & gọi AI
    │   ├── fcm.ts                  # Đăng ký token thiết bị & nhận thông báo đẩy FCM
    │   ├── presentationSync.ts     # Đồng bộ điều khiển & màn hình trình chiếu
    │   └── googleSheetsSync.ts     # Đọc & đồng bộ CSV từ Google Sheets 4 tổ
    ├── utils/
    │   ├── academicWeeks.ts        # Tính 35 tuần học & 9 tháng thi đua theo ngày Thứ Hai đầu tuần
    │   ├── privacyMasking.ts       # Ẩn danh Khách/PHHS, ẩn tuần/tháng & ánh xạ mã giả AI (HS01..)
    │   ├── security.ts             # PBKDF2 hashing, salt & constant-time compare
    │   ├── sessionTokenStore.ts    # Lưu Bearer Token duy nhất trong RAM
    │   ├── docxExporter.ts         # Xuất báo cáo Word (.docx)
    │   ├── excelStudentImporter.ts # Nhập danh sách học sinh từ Excel
    │   ├── vietnameseSorting.ts    # Sắp xếp tên tiếng Việt & STT chuẩn
    │   └── router.ts               # Đồng bộ tab/modal với Browser History
    └── components/                 # Giao diện Desktop, MobileScoreView, Trình chiếu, PWA & Modals nghiệp vụ
```
