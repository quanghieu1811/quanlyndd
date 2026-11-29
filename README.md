# Hệ Thống Quản Lý Thi Đua & Nề Nếp Học Đường

Tài liệu này mô tả **cơ chế vận hành bên trong ("bộ máy")** của hệ thống — từ kiến trúc Full-stack, luồng dữ liệu thời gian thực, phân quyền bảo mật, lõi tính điểm – khóa sổ, cơ chế bảo vệ quyền riêng tư cho đến bộ máy Trợ lý AI, OCR và đồng bộ/xuất báo cáo.

---

## 1. Kiến trúc tổng thể (Hybrid Full-Stack SPA)

Hệ thống được xây dựng theo mô hình **Single Page Application (React 19 + TypeScript + Vite + Tailwind CSS v4)** kết hợp **Backend Express (`api/index.ts`)**:

- **Môi trường phát triển / Server độc lập (`server.ts`)**: Khởi chạy Express trên cổng `3000`, gắn trực tiếp `vite.middlewares` ở chế độ dev hoặc phục vụ thư mục `dist/` ở chế độ production.
- **Môi trường Serverless (`vercel.json` -> `api/index.ts`)**: Toàn bộ các route `/api/*` được định tuyến vào Express app trong `api/index.ts`; mọi route giao diện còn lại trả về `index.html` để điều hướng phía client.
- **Giao diện thích ứng 2 chế độ (`src/App.tsx`)**: Theo dõi `window.matchMedia('(max-width: 767px)')` theo thời gian thực để tự động chuyển đổi giữa giao diện Desktop (`Navbar` + từng module) và giao diện Mobile chuyên biệt (`MobileScoreView`).
- **Điều hướng đồng bộ URL (`src/utils/router.ts`)**: Đồng bộ trạng thái Tab và Modal (đăng nhập, nội quy, thông báo, khóa sổ, tiến trình từng học sinh) với `window.history` (`pushState` / `popstate`) và cập nhật `document.title` động.

```text
┌──────────────────────────────────────────────────────────────────────┐
│                         CLIENT (React 19 SPA)                        │
│  AuthContext ──► Eager onSnapshot Listeners ──► Privacy Masking      │
│       │                    │                           │             │
│       ▼                    ▼                           ▼             │
│  Bearer Token (RAM)   Firestore (16 Collections)   UI / Export / AI  │
└───────┬────────────────────┬───────────────────────────┬─────────────┘
        │ /api/auth/*        │ Real-time & Legacy Mirror │ /api/ai-*
        ▼                    ▼                           ▼
┌────────────────────────────┐              ┌──────────────────────────┐
│  BACKEND (api/index.ts)    │              │  GOOGLE GENAI & FIRESTORE│
│ • Xác thực & Ký HMAC Token │              │ • AI Chat (Multi-Key)    │
│ • Verify Google ID Token   │◄────────────►│ • OCR Ảnh / Chữ viết tay │
│ • Enforce Data Isolation   │  REST / SDK  │ • Live Load Telemetry    │
└────────────────────────────┘              └──────────────────────────┘
```

---

## 2. Bộ máy Dữ liệu Thời gian thực (Real-time Data Engine)

Lớp dữ liệu tập trung tại `src/services/db.ts`, sử dụng **Firebase Firestore** với 16 collection (định nghĩa chuẩn trong `firebase-blueprint.json`):

1. **Nạp dữ liệu chủ động khi khởi động (`Eager Preloading` trong `src/App.tsx`)**:
   - Luồng toàn cục: `system_settings`, `notifications`, `supplemental_score_requests`, `parent_doc_configs`, `parent_submissions`, `student_confessions`, `score_reports`, `feature_suggestions`, `week_locks` (toàn trường).
   - Luồng theo lớp (`selectedClassId`): `students`, `scoring_rules`, `point_records`, `week_locks` của lớp đang chọn.
   - Cơ chế `markStreamLoaded` kết hợp timeout an toàn 5 giây đảm bảo màn hình tải không bị treo nếu mạng yếu hoặc một collection rỗng.

2. **Cô lập dữ liệu đa lớp (`Multi-Class Scoping`)**:
   - Các bảng `students`, `scoring_rules`, `point_records`, `week_locks` đều gắn `classId` (ví dụ `8A1`, `6A1`, `6A4`, `7A5`, `8A3`, `9A3`...).
   - Khi lọc dữ liệu lớp `8A1`, hệ thống áp dụng thêm bộ lọc chống rò rỉ chéo lớp (`getOtherClassNamesFor8A1()` và kiểm tra prefix ID) để đảm bảo danh sách và điểm số không bao giờ bị trộn lẫn.

3. **Phản chiếu kép tương thích ngược (`src/services/legacySync.ts`)**:
   - Nếu biến môi trường `VITE_FIREBASE_LEGACY_DB_ID` được cấu hình, mọi thao tác ghi/sửa/xóa của lớp `8A1` trên DB chính sẽ tự động phản chiếu bất đồng bộ (`mirrorToLegacy8A1`, `deleteFromLegacy8A1`) sang DB cũ ở chế độ nền.

4. **Cache cấu hình cục bộ**:
   - `system_settings/school_config` được lưu đệm vào `localStorage` (`cached_school_system_config`) để giao diện đọc ngay lập tức khi mở trang trước khi `onSnapshot` trả về bản mới nhất.

---

## 3. Bộ máy Xác thực, Phân quyền & Bảo mật

### 3.1. Hệ thống 9 vai trò (RBAC)
Định nghĩa trong `src/types.ts` và `src/context/AuthContext.tsx`:
- **`admin`**: Quản trị toàn trường, cấu hình hệ thống, quản lý lớp/môn/tài khoản, xem hòm thư góp ý, chuyển đổi mọi lớp.
- **`gvcn`**: Giáo viên chủ nhiệm của 1 lớp (`classId`), quản lý học sinh, nội quy, khóa sổ, duyệt đơn, đọc tâm sự kín của lớp mình, xuất báo cáo A4/Docx/Excel.
- **`loptruong` / `loppho`**: Ban cán sự lớp, quản lý điểm 4 tổ trong lớp mình; riêng `loptruong` có quyền duyệt đơn xin nhập điểm bổ sung (`canApproveSupplementalRequests`).
- **`to1` – `to4`**: Tổ trưởng phụ trách đúng 1 tổ (`assignedGroup`) trong lớp (`canManageGroup`), được nhập điểm khi tuần chưa khóa hoặc đang có đơn xin nhập bổ sung còn hiệu lực.
- **`phhs`**: Phụ huynh học sinh, gắn chặt với `studentId` và `studentName` của con mình; tài khoản được sinh động theo tên học sinh chuẩn PascalCase + mã lớp (`studentAccountHelper.ts`).

### 3.2. Cơ chế đăng nhập & Phiên làm việc (`api/index.ts` & `src/utils/security.ts`)
- **Xác thực hoàn toàn phía Server**: Mọi đăng nhập mật khẩu đi qua `POST /api/auth/login`.
  - Tài khoản `admin`: Không bao giờ kiểm tra trên client hay sử dụng mật khẩu mặc định; server đối chiếu qua biến môi trường `ADMIN_PASSWORD`, khóa `scryptSync` thiết lập lần đầu / đổi mật khẩu, `account_credentials/admin` (PBKDF2), hoặc đăng nhập Google Admin (`ADMIN_EMAILS`) bằng hàm so sánh hằng thời gian `timingSafeStringEqual`.
  - Tài khoản non-admin: Mật khẩu băm bằng **PBKDF2-SHA256 (100.000 iterations + salt 16 bytes)** lưu tại collection `account_credentials`.
- **Token phiên trong RAM (`src/utils/sessionTokenStore.ts`)**:
  - Sau khi xác thực thành công, server ký token dạng `payloadB64.hmacSha256Sig` bằng `SESSION_SECRET` (thời hạn 24 giờ).
  - Client lưu Bearer Token **duy nhất trong biến RAM** (tự động xóa bỏ mọi token cũ trong `localStorage`), tránh bị đánh cắp qua XSS lưu trữ cục bộ.

### 3.3. Liên kết Google (Gmail) 1–1
- Khi đăng nhập bằng Google (`signInWithPopup`), client gửi `idToken` lên `POST /api/auth/google-login`.
- Server tự tải chứng chỉ công khai RS256 của Google (`securetoken@system.gserviceaccount.com`), kiểm tra chữ ký, `aud`, `iss`, hạn dùng và `email_verified === true`.
- Dữ liệu liên kết được khóa 2 chiều trên Firestore:
  - `google_account_links/{uid}`: Lưu tài khoản hệ thống đã gắn kèm chữ ký **`linkProof` (HMAC-SHA256)** do server cấp.
  - `username_google_links/{username}`: Khóa ngược đảm bảo **1 tài khoản hệ thống chỉ gắn tối đa 1 Gmail**, ngăn chiếm đoạt tài khoản.

### 3.4. Luật bảo mật Firestore (`firestore.rules`)
- Áp dụng **Default-Deny** ở gốc (`allow read, write: if false;`).
- `account_credentials`: Cấm `list` tuyệt đối; cấm client thường đọc `account_credentials/admin`; chỉ Admin xác thực Google (`isFirebaseAdmin()`) mới có quyền tạo/cập nhật hash mật khẩu.
- `accounts`: Cấm lưu trường `password` dạng plaintext; chỉ `isFirebaseAdmin()` được tạo/sửa.
- Kiểm tra kiểu dữ liệu, độ dài chuỗi và miền giá trị hợp lệ trên mọi collection nghiệp vụ.

---

## 4. Lõi Nghiệp vụ Thi đua, Lịch học & Khóa sổ

### 4.1. Lịch 35 tuần & Quy tắc gom Tháng (`src/utils/academicWeeks.ts`)
- Tự động xác định tuần học hiện tại (`detectCurrentAcademicWeek`) dựa trên `startDate` (mặc định Thứ Hai `07/09/2026`).
- Tuần 1–18 thuộc **Học kỳ 1**; Tuần 19–35 thuộc **Học kỳ 2**.
- **Quy tắc tính tháng (`buildAcademicMonths`)**: *"Ngày Thứ Hai đầu tuần thuộc tháng nào thì toàn bộ tuần đó thuộc về tháng ấy"* — đảm bảo không bao giờ bị xé lẻ điểm của một tuần sang hai tháng khác nhau.

### 4.2. Cơ chế tính điểm & Chống trùng lặp
- Mỗi học sinh có điểm khởi đầu `baseScore` (mặc định `100`), tổng điểm tuần = `baseScore + Tổng điểm cộng - Tổng điểm trừ`.
- Các lỗi cấp trường (`school_penalty`, do Sao đỏ/Cờ đỏ chấm) tự động áp dụng hệ số nhân (`schoolPenaltyMultiplier`, mặc định `x2`).
- **Cảnh báo nề nếp**: Khi tổng điểm trừ trong tuần $\ge$ `penaltyWarningThreshold` (mặc định `6` điểm), học sinh tự động gắn cờ cảnh báo (`isPenaltyWarning`).
- **Chống trùng lặp & Sắp xếp**: `deduplicatePointRecords()` loại bỏ bản ghi trùng chữ ký nội dung; `vietnameseSorting.ts` chuẩn hóa sắp xếp danh sách học sinh theo bảng chữ cái tiếng Việt (tên -> họ đệm).

### 4.3. Khóa sổ Tuần & Bộ quét tự động (`Lazy Auto-Lock Sweeper`)
- Mỗi tuần của mỗi lớp có một cấu hình `week_locks/{classId}_week_{week}` gồm khóa thủ công (`isLocked`) hoặc hẹn giờ (`autoLockEnabled` + `lockDeadline`).
- **Cơ chế Lazy Sweeper (trong `src/App.tsx`)**: Thay vì phụ thuộc tiến trình nền server (cron), trình duyệt của bất kỳ người dùng nào đang mở app sẽ chạy bộ kiểm tra mỗi **15 giây**. Ngay khi thời gian thực vượt qua `lockDeadline`, client gọi `finalizeAutoLock()` để chốt cứng `isLocked: true` lên Firestore (có kiểm tra chống ghi/thông báo trùng) và phát thông báo hệ thống.

### 4.4. Quy trình Đơn xin nhập điểm bổ sung
- Khi tuần đã khóa, Tổ trưởng không thể thêm/xóa điểm trực tiếp mà phải tạo đơn `supplemental_score_requests` nêu lý do và số giờ xin mở (`requestedDurationHours`).
- **Admin / GVCN / Lớp trưởng** phê duyệt -> hệ thống tính mốc hết hạn `expiresAt` đếm ngược theo giờ thực tế.
- Hàm `getActiveSupplementalGrant()` kiểm tra theo thời gian thực xem Tổ trưởng có đang giữ quyền mở sổ hợp lệ (đã duyệt, chưa hết hạn, chưa bị `revokedAt`) để mở khóa nút nhập điểm và gắn cờ `isSupplemental: true` cho bản ghi tạo ra trong thời gian đó.

---

## 5. Bộ máy Bảo vệ Quyền riêng tư (`src/utils/privacyMasking.ts`)

Hệ thống hỗ trợ ẩn điểm có kiểm soát để giảm áp lực so sánh hoặc bảo mật trước khi công bố:
- **Ẩn toàn cục (`systemConfig.hideRankingScores`)**: Toàn bộ điểm và thứ hạng trên bảng xếp hạng bị che thành `***` / `?` đối với mọi vai trò ngoài `admin` và `gvcn`.
- **Ẩn theo từng Tuần / Tháng (`hiddenWeeks2_1`, `hiddenMonths2_2`, `hiddenMonths2_3_2`)**: Cấu hình riêng cho từng lớp, tự động lọc bỏ các bản ghi thuộc tuần/tháng bị ẩn khỏi giao diện lẫn dữ liệu đầu vào của Trợ lý AI.

---

## 6. Bộ máy Trợ lý AI & OCR (`src/services/aiAssistant.ts` & `api/index.ts`)

### 6.1. Mổ xẻ ý định & Cắt lát dữ liệu (`dissectQueryIntent` & `buildAuthorizedContext`)
Trước khi gọi API AI, client phân tích câu hỏi tiếng Việt (không dấu/có dấu) để trích xuất chính xác các chiều dữ liệu cần thiết:
- **Thời gian**: Tuần đơn lẻ (`tuần 12`, `t12`), dải tuần (`từ tuần 10 đến 13`), `tuần này` / `tuần trước`, theo tháng (`tháng 11`), học kỳ (`HK1`, `HK2`) hoặc `cả năm`. Kế thừa ngữ cảnh từ câu hỏi trước nếu người dùng hỏi nối tiếp ngắn.
- **Đối tượng**: Lớp (nếu Admin hỏi nhiều lớp hoặc toàn trường), Tổ (`tổ 1..4`), tên học sinh cụ thể, môn học, thứ trong tuần, hoặc chỉ lọc điểm cộng/trừ.
- **Phân tách câu hỏi nội quy**: Nếu chỉ hỏi quy chế/hướng dẫn chung, bộ máy bỏ qua hoàn toàn dữ liệu điểm học sinh để tiết kiệm token.

### 6.2. Cô lập dữ liệu 2 lớp, Multi-Key Failover & Giám sát quá tải thời gian thực
- **Kiểm soát quyền 2 tầng**: Cả client (`buildAuthorizedContext`) và server (`enforceDataIsolation` + `pruneContextForQuery` dựa trên Bearer Token đã xác thực) đều lọc dữ liệu theo đúng vai trò (Khách không thấy điểm; PHHS chỉ thấy duy nhất dữ liệu con mình; Tổ trưởng chỉ thấy tổ mình).
- **Nén dữ liệu (`formatCompactContext`)**: Thay thế JSON cồng kềnh bằng định dạng text cấu trúc mật độ cao để giảm độ trễ phản hồi. Đã gỡ bỏ hoàn toàn giới hạn cứng 16k token/phút.
- **Cụm nhiều API Key & Tự động chuyển key (`getConfiguredGeminiApiKeys`)**: Hỗ trợ nhập nhiều API Key trên nhiều dòng trong biến môi trường (`VITE_GEMINI_API_KEY` / `GEMINI_API_KEY`). Nếu một API Key bị lỗi xác thực (`401/403`), hết hạn mức (`429`) hoặc gián đoạn, server tự động đánh dấu tạm nghỉ cho key đó và chuyển ngay sang API Key tiếp theo.
- **Đo tải & cảnh báo quá tải thời gian thực (`/api/ai-assistant/status`)**: Ghi nhận số người đang sử dụng AI (`activeAiUsers`), người đang trực tuyến (`activeWebUsers`), số yêu cầu đang xử lý đồng thời (`concurrentRequests`), lưu lượng lượt gọi/token 60 giây gần nhất, độ trễ trung bình (`avgLatencyMs`), sức khỏe cụm key (`readyKeys/totalKeys`) và phần trăm mức độ quá tải (`loadPercent`, `overloadLabel`) hiển thị trực tiếp trên giao diện.
- **Streaming & Dự phòng mô hình**: Chat AI hỗ trợ phản hồi luồng SSE (`stream: true`), sử dụng dòng **Gemini 3 Flash Lite** (`gemini-3.1-flash-lite` làm mô hình chính, dự phòng `gemini-3.5-flash-lite`).

### 6.3. OCR Đọc đơn & Chữ viết tay (`Tesseract.js` + `Gemma 4` tại `/api/ocr-document`)
- **Tầng 1 (Trình duyệt - `Tesseract.js`)**: Tách văn bản thô trực tiếp từ ảnh (`vie+eng`) ngay phía client để giảm sai sót ký tự in ấn và cung cấp bản nháp tham khảo.
- **Tầng 2 (Máy chủ - `gemma-4-31b-it` & `gemma-4-26b-a4b-it`)**: Kết hợp hình ảnh gốc (đơn xin phép viết tay, giấy khen, phiếu khám bệnh, thẻ BHYT...) cùng văn bản từ `Tesseract.js` và danh sách học sinh của lớp để hiệu chỉnh dấu tiếng Việt, trả về JSON chuẩn hóa (`detectedStudentName`, `matchedStudentId`, `matchedStudentGroup`, `parentName`, `parentPhone`, `documentType`, `documentDate`, `reasonOrSummary`, `fullText`) tự động điền vào biểu mẫu nộp hồ sơ PHHS.

---

## 7. Các Phân hệ Giao tiếp, Đồng bộ & Xuất bản

- **Hòm thư 3 luồng (`MailboxView`)**:
  1. *Báo cáo sai điểm (`score_reports`)*: Tự động định tuyến thông báo tới 5 nhóm tài khoản (`admin`, `gvcn`, `loptruong`, `loppho`, `toX`).
  2. *Hòm thư góp ý (`feature_suggestions`)*: Riêng tư tuyệt đối — chỉ tài khoản `admin` nhận được thông báo và xem nội dung.
  3. *Đơn xin nhập điểm bổ sung (`supplemental_score_requests`)*.
- **Cổng Nộp Hồ Sơ PHHS (`ParentSubmissionDeskView`)**: Admin/GVCN định nghĩa danh mục hồ sơ (`parent_doc_configs`); Phụ huynh tải ảnh/PDF (có hỗ trợ AI OCR) để GVCN/Admin duyệt (`pending` -> `approved` / `rejected` / `need_supplement`).
- **Tâm tư của em (`StudentConfessionsView`)**: Học sinh gửi ẩn danh hoặc công khai không cần đăng nhập; chế độ `private_teacher` chỉ gửi thông báo duy nhất cho GVCN của lớp đó (không gửi Admin); nút thả tim dùng **Firestore Transaction** (`runTransaction`) để tránh ghi đè khi nhiều người bấm cùng lúc.
- **Đồng bộ Google Sheets (`src/services/googleSheetsSync.ts`)**: Lấy trực tiếp CSV từ Google Sheets công khai của 4 tổ qua URL `/gviz/tq?tqx=out:csv`, parse chuỗi CSV, khớp tên học sinh theo tổ và thay thế dữ liệu tuần bằng `writeBatch`.
- **Trung tâm Xuất bản (`ExportStudioView`, `src/utils/docxExporter.ts`)**: Tạo file Word `.docx` (`docx`), bảng tính Excel `.xlsx` (`xlsx`) và chụp Poster vinh danh khổ A4 dạng ảnh (`html-to-image`).

---

## 8. Cấu trúc thư mục chính

```text
├── api/
│   └── index.ts                 # Express API: Auth, HMAC session, Google link verify, AI Multi-Key Failover, OCR, Live Telemetry
├── server.ts                    # Entry point khởi chạy HTTP server (dev Vite middleware / prod static)
├── firestore.rules              # Luật bảo mật Firestore (Default-Deny, PBKDF2 protection, schema validation)
├── firebase-blueprint.json      # Đặc tả cấu trúc 16 collections Firestore
├── vercel.json                  # Cấu hình Serverless Function & SPA rewrite
└── src/
    ├── App.tsx                  # Điều phối trung tâm: preload streams, routing, auto-lock sweeper, viewport switch
    ├── types.ts                 # Toàn bộ TypeScript interfaces & types của hệ thống
    ├── context/
    │   ├── AuthContext.tsx      # Quản lý phiên đăng nhập, liên kết Google, RBAC helpers
    │   └── ThemeContext.tsx     # Chuyển đổi giao diện Sáng / Tối
    ├── firebase/config.ts       # Khởi tạo Firebase App, Auth, GoogleAuthProvider, Firestore instance
    ├── services/
    │   ├── db.ts                # Lớp CRUD & onSnapshot real-time cho toàn bộ 16 collections
    │   ├── legacySync.ts        # Đồng bộ phản chiếu nền cho DB kế thừa lớp 8A1
    │   ├── aiAssistant.ts       # Query slicing, cô lập dữ liệu phía client & bộ tổng hợp dự phòng
    │   └── googleSheetsSync.ts  # Bộ đọc & đồng bộ CSV từ Google Sheets 4 tổ
    ├── utils/
    │   ├── academicWeeks.ts     # Tính 35 tuần học & 9 tháng thi đua theo ngày Thứ Hai đầu tuần
    │   ├── privacyMasking.ts    # Cơ chế che điểm / ẩn tuần / ẩn tháng theo vai trò
    │   ├── security.ts          # PBKDF2 hashing, tạo salt & constant-time compare phía client
    │   ├── sessionTokenStore.ts # Lưu Bearer Token chỉ trong RAM
    │   ├── docxExporter.ts      # Xuất báo cáo thi đua định dạng Microsoft Word (.docx)
    │   ├── excelStudentImporter.ts # Nhập danh sách học sinh từ Excel
    │   ├── vietnameseSorting.ts # Sắp xếp tên tiếng Việt & STT chuẩn
    │   └── router.ts            # Đồng bộ tab/modal với URL Browser History
    └── components/              # Các giao diện Desktop, Mobile (MobileScoreView) & Modals nghiệp vụ
```
