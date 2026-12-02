import React, { useState } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { Student, PointRecord, NotificationItem, WeekLockConfig, SchoolSystemConfig, SchoolClass } from '../types.ts';
import { getAcademicWeekInfo } from '../utils/academicWeeks.ts';
import {
  isGlobalRankingHidden,
  isWeekHiddenForUser,
  isMyChildStudent,
  MASK_SCORE,
  MASK_STUDENT_NAME,
} from '../utils/privacyMasking.ts';
import {
  School,
  Sparkles,
  Users,
  Trophy,
  BarChart3,
  Share2,
  Calendar,
  Lock,
  Unlock,
  Bell,
  BookOpen,
  ArrowRight,
  User,
  ChevronRight,
  Mail,
} from 'lucide-react';

interface WelcomeViewProps {
  currentWeek: number;
  setCurrentWeek: (w: number) => void;
  students: Student[];
  records: PointRecord[];
  notifications: NotificationItem[];
  weekLocks: Record<number, WeekLockConfig>;
  onNavigateTab: (tab: string) => void;
  onOpenRules: () => void;
  onOpenNotifications: () => void;
  onOpenLogin: () => void;
  systemConfig?: SchoolSystemConfig;
  selectedClassId?: string;
  selectedClass?: SchoolClass;
}

export const WelcomeView: React.FC<WelcomeViewProps> = ({
  currentWeek,
  students,
  records,
  notifications,
  weekLocks,
  onNavigateTab,
  onOpenRules,
  onOpenNotifications,
  onOpenLogin,
  systemConfig,
  selectedClassId = '8A1',
  selectedClass,
}) => {
  const { currentUser, isTeacherOrAdmin } = useAuth();
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const resolvedSchoolClass =
    selectedClass || systemConfig?.classes?.find((c) => c.id === selectedClassId);
  const currentClass =
    resolvedSchoolClass || {
      id: selectedClassId,
      name: `Lớp ${selectedClassId}`,
    };
  const isPhhs = currentUser?.role === 'phhs';
  const isGlobalHidden = isGlobalRankingHidden(systemConfig, isTeacherOrAdmin);
  const isWeekHidden = isWeekHiddenForUser(currentWeek, resolvedSchoolClass, isTeacherOrAdmin);
  const shouldHideScores = isGlobalHidden || isWeekHidden;
  const weekInfo = getAcademicWeekInfo(currentWeek, systemConfig?.startDate);
  const weekLock = weekLocks[currentWeek];
  const isLocked = weekLock?.isLocked || false;

  const hour = new Date().getHours();
  const timeGreeting =
    hour < 12 ? 'Chào buổi sáng' : hour < 18 ? 'Chào buổi chiều' : 'Chào buổi tối';

  const groupSummaries = [1, 2, 3, 4].map((g) => {
    const gStudents = students.filter((s) => s.group === g);
    const studentCount = gStudents.length || 9;
    const gIds = gStudents.map((s) => s.id);
    const gRecords = records.filter(
      (r) => r.week === currentWeek && (gIds.includes(r.studentId) || gStudents.some((s) => s.name === r.studentName))
    );
    const plus = gRecords.filter((r) => r.type === 'plus').reduce((s, r) => s + r.points, 0);
    const minus = gRecords.filter((r) => r.type === 'minus').reduce((s, r) => s + r.points, 0);
    const net = plus - minus;
    const avg = Number((net / studentCount).toFixed(2));
    return {
      groupNumber: g,
      studentCount,
      plus,
      minus,
      net,
      avg,
    };
  });

  const sortedGroups = [...groupSummaries].sort((a, b) => b.avg - a.avg || b.net - a.net);
  const leadingGroup = sortedGroups[0];

  const studentWeeklyScores = students.map((stu) => {
    const stuRecs = records.filter((r) => (r.studentId === stu.id || r.studentName === stu.name) && r.week === currentWeek);
    const plus = stuRecs.filter((r) => r.type === 'plus').reduce((s, r) => s + r.points, 0);
    const minus = stuRecs.filter((r) => r.type === 'minus').reduce((s, r) => s + r.points, 0);
    return {
      student: stu,
      plus,
      minus,
      net: plus - minus,
    };
  });
  studentWeeklyScores.sort((a, b) => b.net - a.net || b.plus - a.plus);
  const top3Students = studentWeeklyScores.slice(0, 3);

  const latestNotif = notifications.length > 0 ? notifications[0] : null;

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* ========================================================================= */}
      {/* 1. CRIMSON ACADEMIC HERO BANNER                                           */}
      {/* ========================================================================= */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-red-950 via-red-900 to-red-800 text-white p-6 sm:p-8 md:p-10 shadow-xl border border-red-800/40">
        {!heroImgFailed && (
          <img
            src="/src/assets/images/crimson_academic_hero_1796204161251.jpg"
            alt="Khuôn viên trường học kiến trúc đỏ son và đá ấm"
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="absolute inset-0 w-full h-full object-cover object-center opacity-35 mix-blend-luminosity pointer-events-none select-none"
          />
        )}
        {/* Measured scrim ensuring WCAG AAA text contrast */}
        <div className="absolute inset-0 bg-gradient-to-r from-red-950/95 via-red-900/90 to-red-950/65 pointer-events-none" />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-3 max-w-2xl">
            <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
              <School className="w-4 h-4 text-amber-300 shrink-0" />
              <span>
                {systemConfig?.schoolName?.toUpperCase() || 'TRƯỜNG THCS NGUYỄN ĐĂNG ĐẠO'}
              </span>
              <span aria-hidden="true" className="text-red-300/60">·</span>
              <span className="text-white">{currentClass.name}</span>
            </div>

            <h1 className="text-2xl sm:text-3xl md:text-4xl font-black tracking-tight text-white leading-tight">
              {timeGreeting},{' '}
              {currentUser ? (
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-amber-300 via-amber-100 to-white">
                  {currentUser.displayName}
                </span>
              ) : (
                <span>Thầy Cô &amp; Các Bạn Học Sinh!</span>
              )}
            </h1>

            <p className="text-xs sm:text-sm text-red-100/90 leading-relaxed font-medium">
              Chào mừng bạn đến với Cổng Quản Lý Điểm Số, Thi Đua &amp; Bảng Vàng Vinh Danh {currentClass.name}. Dữ liệu được tính toán tự động và đồng bộ thời gian thực.
            </p>

            {/* Clean inline academic status metadata */}
            <div className="flex items-center gap-3 pt-1 flex-wrap text-xs font-semibold text-red-100">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-amber-300" />
                <span>{weekInfo?.fullLabel || `Tuần ${currentWeek}`}</span>
              </span>
              <span aria-hidden="true" className="text-red-300/50">·</span>
              <span className="inline-flex items-center gap-1.5">
                {isLocked ? (
                  <>
                    <Lock className="w-3.5 h-3.5 text-rose-300" />
                    <span className="text-rose-200">Sổ điểm: Đã khóa tuần {currentWeek}</span>
                  </>
                ) : (
                  <>
                    <Unlock className="w-3.5 h-3.5 text-emerald-300" />
                    <span className="text-emerald-200">Sổ điểm: Đang mở chấm điểm</span>
                  </>
                )}
              </span>
              <span aria-hidden="true" className="text-red-300/50">·</span>
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Users className="w-3.5 h-3.5 text-amber-300" />
                <span>{students.length || 36} Học sinh · 4 Tổ</span>
              </span>
            </div>
          </div>

          {/* Primary CTA cluster */}
          <div className="flex flex-col sm:flex-row lg:flex-col gap-2.5 shrink-0">
            {currentUser?.assignedGroup ? (
              <button
                onClick={() => onNavigateTab(`group_${currentUser.assignedGroup}`)}
                className="px-5 py-3 rounded-2xl bg-amber-400 hover:bg-amber-300 text-amber-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-black/25 transition cursor-pointer active:scale-95 whitespace-nowrap"
              >
                <Users className="w-4 h-4" />
                <span>
                  {isPhhs
                    ? `Xem Sổ Điểm Tổ ${currentUser.assignedGroup} (Con của bạn)`
                    : `Vào Sổ Điểm Tổ ${currentUser.assignedGroup} Ngay`}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : currentUser ? (
              <button
                onClick={() => onNavigateTab('dashboard')}
                className="px-5 py-3 rounded-2xl bg-amber-400 hover:bg-amber-300 text-amber-950 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-black/25 transition cursor-pointer active:scale-95 whitespace-nowrap"
              >
                <BarChart3 className="w-4 h-4" />
                <span>Vào Bảng Điều Khiển Quản Lý</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                onClick={onOpenLogin}
                className="px-5 py-3 rounded-2xl bg-white hover:bg-red-50 text-red-900 font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-black/25 transition cursor-pointer active:scale-95 whitespace-nowrap"
              >
                <User className="w-4 h-4 text-red-700" />
                <span>Đăng Nhập Cán Sự / GVCN</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}

            <button
              onClick={onOpenRules}
              className="px-4 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-white font-bold text-xs flex items-center justify-center gap-2 backdrop-blur-md border border-white/25 transition cursor-pointer whitespace-nowrap"
            >
              <BookOpen className="w-4 h-4 text-amber-200" />
              <span>Tra Cứu Khung Điểm PDF</span>
            </button>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. FIVE MAIN GATEWAY BLOCKS (UNIFIED CRIMSON & GOLD ARCHITECTURE)         */}
      {/* ========================================================================= */}
      <div>
        <div className="flex items-center justify-between mb-3 px-1">
          <h2 className="text-base font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-red-600" />
            Các Khối Chức Năng Chính
          </h2>
          <span className="text-xs text-stone-500">Chọn mục bạn muốn làm việc</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {/* KHỐI 1: SỔ ĐIỂM 4 TỔ */}
          <div className="bg-white dark:bg-[#181113] rounded-3xl p-5 border border-stone-200/90 dark:border-red-900/35 shadow-xs hover:shadow-md hover:border-red-300 dark:hover:border-red-700 transition flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-2xl bg-red-50 dark:bg-red-950/80 text-red-700 dark:text-red-400 flex items-center justify-center font-black mb-3 border border-red-100 dark:border-red-900/40">
                <Users className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">
                1. Quản Lý Điểm Tổ
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 mb-3">
                {currentUser
                  ? 'Sổ theo dõi cộng/trừ điểm trực tiếp theo từng học sinh trong 4 tổ.'
                  : 'Theo dõi điểm số và thứ hạng 4 tổ (tên học sinh được ẩn danh ở chế độ Khách).'}
              </p>

              <div className="grid grid-cols-2 gap-1.5 mb-2">
                {[1, 2, 3, 4].map((g) => (
                  <button
                    key={g}
                    onClick={() => onNavigateTab(`group_${g}`)}
                    className="p-2 rounded-xl bg-stone-50 dark:bg-[#23181b] hover:bg-red-50 dark:hover:bg-red-950 text-stone-700 dark:text-stone-200 hover:text-red-800 dark:hover:text-red-300 text-xs font-bold transition flex items-center justify-between cursor-pointer border border-stone-200/70 dark:border-red-900/30"
                  >
                    <span>1.{g}. Tổ {g}</span>
                    <ChevronRight className="w-3 h-3 opacity-60" />
                  </button>
                ))}
              </div>
            </div>

            <button
              onClick={() => onNavigateTab('group_1')}
              className="w-full mt-2 py-2.5 px-4 rounded-xl bg-red-700 hover:bg-red-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <span>Vào Sổ Điểm Tổ 1</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* KHỐI 2: THI ĐUA & BẢNG VÀNG LỚP */}
          <div className="bg-white dark:bg-[#181113] rounded-3xl p-5 border border-stone-200/90 dark:border-red-900/35 shadow-xs hover:shadow-md hover:border-amber-400 dark:hover:border-amber-700 transition flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/80 text-amber-700 dark:text-amber-400 flex items-center justify-center font-black mb-3 border border-amber-200/80 dark:border-amber-900/40">
                <Trophy className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">
                2. Quản Lý Thi Đua Lớp
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 mb-3">
                Xếp loại 4 tổ theo tuần, bảng vàng tháng và bảng điểm 36 học sinh.
              </p>

              <div className="space-y-1.5 mb-2">
                <button
                  onClick={() => onNavigateTab('class_ranking')}
                  className="w-full p-2 rounded-xl bg-stone-50 dark:bg-[#23181b] hover:bg-red-50 dark:hover:bg-red-950 text-stone-700 dark:text-stone-200 hover:text-red-800 text-xs font-bold transition flex items-center justify-between cursor-pointer border border-stone-200/70 dark:border-red-900/30"
                >
                  <span>2.1. Xếp loại 4 Tổ (Tuần)</span>
                  <ChevronRight className="w-3 h-3 opacity-60" />
                </button>
                <button
                  onClick={() => onNavigateTab('monthly_ranking')}
                  className="w-full p-2 rounded-xl bg-stone-50 dark:bg-[#23181b] hover:bg-red-50 dark:hover:bg-red-950 text-stone-700 dark:text-stone-200 hover:text-red-800 text-xs font-bold transition flex items-center justify-between cursor-pointer border border-stone-200/70 dark:border-red-900/30"
                >
                  <span>2.2. Bảng Vàng Tháng</span>
                  <ChevronRight className="w-3 h-3 opacity-60" />
                </button>
                <button
                  onClick={() => onNavigateTab('student_progress')}
                  className="w-full p-2 rounded-xl bg-stone-50 dark:bg-[#23181b] hover:bg-red-50 dark:hover:bg-red-950 text-stone-700 dark:text-stone-200 hover:text-red-800 text-xs font-bold transition flex items-center justify-between cursor-pointer border border-stone-200/70 dark:border-red-900/30"
                >
                  <span>2.3. Ma Trận &amp; Điểm 36 Bạn</span>
                  <ChevronRight className="w-3 h-3 opacity-60" />
                </button>
              </div>
            </div>

            <button
              onClick={() => onNavigateTab('class_ranking')}
              className="w-full mt-2 py-2.5 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-amber-950 font-black text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <span>Xem Bảng Xếp Loại Lớp</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* KHỐI 3: BẢNG ĐIỀU KHIỂN (ADMIN DASHBOARD) */}
          <div className="bg-white dark:bg-[#181113] rounded-3xl p-5 border border-stone-200/90 dark:border-red-900/35 shadow-xs hover:shadow-md hover:border-red-300 dark:hover:border-red-700 transition flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-2xl bg-red-50 dark:bg-red-950/80 text-red-800 dark:text-red-400 flex items-center justify-center font-black mb-3 border border-red-100 dark:border-red-900/40">
                <BarChart3 className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">
                3. Bảng Điều Khiển Admin
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 mb-3">
                Thống kê trực quan, phân tích biểu đồ, phát thông báo &amp; lịch khóa sổ.
              </p>

              <div className="p-3 rounded-2xl bg-red-50/60 dark:bg-red-950/30 border border-red-100 dark:border-red-900/40 text-xs text-stone-600 dark:text-stone-400 space-y-1 mb-2">
                <div className="flex items-center justify-between font-bold text-red-950 dark:text-red-200 tabular-nums">
                  <span>Tổng sự vụ ghi nhận:</span>
                  <span className="font-black">{records.length} sự vụ</span>
                </div>
                <div className="flex items-center justify-between">
                  <span>Khóa sổ tự động:</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">Đã kích hoạt</span>
                </div>
              </div>
            </div>

            <button
              onClick={() => onNavigateTab('dashboard')}
              className="w-full mt-2 py-2.5 px-4 rounded-xl bg-red-800 hover:bg-red-900 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              <span>Mở Bảng Điều Khiển</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* KHỐI 4: XUẤT KẾT QUẢ & ẢNH MXH */}
          <div className="bg-white dark:bg-[#181113] rounded-3xl p-5 border border-stone-200/90 dark:border-red-900/35 shadow-xs hover:shadow-md hover:border-red-300 dark:hover:border-red-700 transition flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/80 text-rose-700 dark:text-rose-400 flex items-center justify-center font-black mb-3 border border-rose-100 dark:border-rose-900/40">
                <Share2 className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">
                4. Xuất Kết Quả &amp; MXH
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 mb-3">
                Bộ 5 poster vuông 1:1 siêu nét 4K cho Zalo/FB &amp; xuất file Excel (.xlsx).
              </p>

              <div className="space-y-1.5 mb-2 text-xs text-stone-700 dark:text-stone-200">
                <div className="p-2 rounded-xl bg-stone-50 dark:bg-[#23181b] border border-stone-200/70 dark:border-red-900/30 font-bold">
                  Poster Tháng · Cá nhân, Tiến bộ &amp; 4 Tổ
                </div>
                <div className="p-2 rounded-xl bg-stone-50 dark:bg-[#23181b] border border-stone-200/70 dark:border-red-900/30 font-bold">
                  Poster Tuần · Cá nhân &amp; 4 Tổ
                </div>
              </div>
            </div>

            <button
              onClick={() => onNavigateTab('export_results')}
              className="w-full mt-2 py-2.5 px-4 rounded-xl bg-gradient-to-r from-red-700 to-rose-700 hover:from-red-800 hover:to-rose-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-xs"
            >
              <span>Vào Studio Xuất Ảnh &amp; Excel</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* KHỐI 5: HÒM THƯ BÁO CÁO & GÓP Ý */}
          <div className="bg-white dark:bg-[#181113] rounded-3xl p-5 border border-stone-200/90 dark:border-red-900/35 shadow-xs hover:shadow-md hover:border-rose-300 dark:hover:border-rose-700 transition flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/80 text-rose-700 dark:text-rose-400 flex items-center justify-center font-black mb-3 border border-rose-100 dark:border-rose-900/40">
                <Mail className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">
                5. Hòm Thư &amp; Góp Ý
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 mb-3">
                Báo cáo sai sót điểm thi đua &amp; đóng góp tính năng mới để phát triển.
              </p>

              <div className="space-y-1.5 mb-2">
                <div className="p-2 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-100 dark:border-rose-900/40 text-[11px] flex items-center justify-between text-rose-900 dark:text-rose-200">
                  <span className="font-bold">Báo cáo sai điểm:</span>
                  <span className="font-black text-[10px]">Tới 5 đầu mối</span>
                </div>
                <div className="p-2 rounded-xl bg-red-50/70 dark:bg-red-950/30 border border-red-100 dark:border-red-900/40 text-[11px] flex items-center justify-between text-red-900 dark:text-red-200">
                  <span className="font-bold">Góp ý tính năng:</span>
                  <span className="font-black text-[10px]">Phát triển mới</span>
                </div>
              </div>
            </div>

            <button
              onClick={() => onNavigateTab('mailbox')}
              className="w-full mt-2 py-2.5 px-4 rounded-xl bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer shadow-xs"
            >
              <span>Vào Hòm Thư Báo Cáo</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 3. LIVE CLASS SNAPSHOT (ĐIỂM TIN THI ĐUA NÓNG)                             */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white dark:bg-[#181113] rounded-3xl p-5 sm:p-6 border border-stone-200/90 dark:border-red-900/35 shadow-xs">
          <div className="flex items-center justify-between mb-4 border-b border-stone-100 dark:border-red-900/30 pb-3">
            <div className="flex items-center gap-2">
              <Trophy className="w-5 h-5 text-red-600" />
              <h3 className="text-sm font-black text-stone-900 dark:text-stone-100">
                Điểm Tin Thi Đua Tuần {currentWeek}
              </h3>
            </div>
            <button
              onClick={() => onNavigateTab('class_ranking')}
              className="text-xs font-bold text-red-700 dark:text-red-400 hover:underline flex items-center gap-1 cursor-pointer"
            >
              <span>Xem toàn bộ</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {shouldHideScores ? (
              <div className="p-4 rounded-2xl bg-stone-50 dark:bg-[#23181b] border border-stone-200 dark:border-red-900/35 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-2 text-xs text-stone-500">
                    <span className="inline-flex items-center gap-1 font-bold text-stone-700 dark:text-stone-300">
                      <Lock className="w-3.5 h-3.5" />
                      Xếp hạng đang tạm ẩn
                    </span>
                    <span className="font-bold">Tuần {currentWeek}</span>
                  </div>
                  <h4 className="text-xl font-black text-stone-700 dark:text-stone-200 mt-1">
                    Tổ ???
                  </h4>
                  <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
                    Bảng xếp hạng và điểm chi tiết đang được Giáo viên / Quản trị viên tạm ẩn để bảo mật kết quả.
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-stone-200 dark:border-red-900/30 flex items-center justify-between tabular-nums">
                  <div>
                    <span className="text-xs font-bold text-stone-400 block">Điểm trung bình (ĐTB):</span>
                    <span className="text-[10px] text-stone-400">Tổng: {MASK_SCORE}</span>
                  </div>
                  <span className="text-xl font-black text-stone-400">
                    {MASK_SCORE}
                  </span>
                </div>
              </div>
            ) : leadingGroup && (
              <div className="p-4 rounded-2xl bg-gradient-to-br from-red-50 via-amber-50/70 to-amber-100/50 dark:from-red-950/50 dark:to-[#181113] border border-red-200/80 dark:border-red-800/50 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-2 text-xs">
                    <span className="font-black text-red-800 dark:text-amber-300">
                      Cờ Thi Đua Nhất Tuần
                    </span>
                    <span className="font-black text-amber-800 dark:text-amber-300">
                      Hạng 1 · Tuần {currentWeek}
                    </span>
                  </div>
                  <h4 className="text-xl font-black text-red-950 dark:text-amber-200 mt-1">
                    TỔ {leadingGroup.groupNumber}
                  </h4>
                  <p className="text-xs text-stone-600 dark:text-stone-400 mt-1 tabular-nums">
                    {leadingGroup.studentCount} HS · Thưởng: +{leadingGroup.plus}đ · Trừ: -{leadingGroup.minus}đ
                  </p>
                </div>

                <div className="mt-4 pt-3 border-t border-red-200/60 dark:border-red-800/40 flex items-center justify-between tabular-nums">
                  <div>
                    <span className="text-xs font-bold text-stone-500 dark:text-stone-400 block">Điểm trung bình (ĐTB):</span>
                    <span className="text-[10px] text-stone-400">Tổng: {leadingGroup.net > 0 ? `+${leadingGroup.net}đ` : `${leadingGroup.net}đ`}</span>
                  </div>
                  <span className="text-xl font-black text-red-700 dark:text-amber-400">
                    {leadingGroup.avg > 0 ? `+${leadingGroup.avg} đ` : `${leadingGroup.avg} đ`}
                  </span>
                </div>
              </div>
            )}

            {/* Top 3 Students This Week */}
            <div className="p-4 rounded-2xl bg-stone-50 dark:bg-[#23181b] border border-stone-200/80 dark:border-red-900/30 flex flex-col justify-between">
              <div>
                <span className="text-xs font-black text-stone-800 dark:text-stone-200 block mb-2.5">
                  Top Học Sinh Xuất Sắc Tuần Này
                </span>
                {shouldHideScores ? (
                  <div className="py-6 px-3 rounded-xl bg-white dark:bg-[#181113] border border-stone-200/60 dark:border-red-900/30 text-center space-y-2">
                    <Lock className="w-6 h-6 text-stone-400 mx-auto" />
                    <p className="text-xs font-bold text-stone-600 dark:text-stone-300">
                      Bảng vinh danh Top 3 đang được tạm ẩn
                    </p>
                    <p className="text-[11px] text-stone-400">
                      Chỉ Admin và GVCN mới có thể xem kết quả Tuần {currentWeek}.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {top3Students.map((stuItem, idx) => {
                      const isChild = Boolean(currentUser) && isMyChildStudent(stuItem.student, currentUser);
                      const maskStudentName = !currentUser || (isPhhs && !isChild);
                      return (
                        <div
                          key={stuItem.student.id}
                          className="flex items-center justify-between p-2 rounded-xl bg-white dark:bg-[#181113] border border-stone-200/70 dark:border-red-900/30 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-5 h-5 rounded-md font-black text-[10px] flex items-center justify-center tabular-nums ${
                                idx === 0
                                  ? 'bg-amber-400 text-amber-950'
                                  : idx === 1
                                  ? 'bg-stone-300 text-stone-900'
                                  : 'bg-red-700 text-white'
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <div>
                              <span className={`font-bold block ${maskStudentName ? 'text-stone-500 dark:text-stone-400 italic' : 'text-stone-800 dark:text-stone-200'}`}>
                                {maskStudentName ? MASK_STUDENT_NAME : stuItem.student.name}
                              </span>
                              <span className="text-[10px] text-stone-400">
                                Tổ {stuItem.student.group}
                              </span>
                            </div>
                          </div>
                          <span className="font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {`${stuItem.net > 0 ? `+${stuItem.net}` : stuItem.net}đ`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <button
                onClick={() => onNavigateTab('student_progress')}
                className="mt-3 text-[11px] font-bold text-red-700 dark:text-red-400 hover:underline text-center block cursor-pointer"
              >
                Xem bảng điểm 36 học sinh →
              </button>
            </div>
          </div>
        </div>

        {/* Latest Announcement & Quick Links */}
        <div className="lg:col-span-4 space-y-4">
          <div className="bg-white dark:bg-[#181113] rounded-3xl p-5 border border-stone-200/90 dark:border-red-900/35 shadow-xs">
            <div className="flex items-center justify-between mb-3 border-b border-stone-100 dark:border-red-900/30 pb-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-red-600" />
                <h3 className="text-xs font-black text-stone-900 dark:text-stone-100 uppercase tracking-wider">
                  Thông Báo Lớp Mới Nhất
                </h3>
              </div>
              <button
                onClick={onOpenNotifications}
                className="text-[11px] font-bold text-red-700 dark:text-red-400 hover:underline cursor-pointer"
              >
                Tất cả
              </button>
            </div>

            {latestNotif ? (
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-stone-800 dark:text-stone-100 leading-snug">
                  {latestNotif.title}
                </h4>
                <p className="text-[11px] text-stone-500 dark:text-stone-400 line-clamp-3 leading-relaxed">
                  {latestNotif.message}
                </p>
                <div className="flex items-center justify-between text-[10px] text-stone-400 pt-1">
                  <span>Người gửi: {latestNotif.creatorName || 'GVCN'}</span>
                  <span className="tabular-nums">{new Date(latestNotif.createdAt).toLocaleDateString('vi-VN')}</span>
                </div>
              </div>
            ) : (
              <div className="text-center py-4 text-stone-400 text-xs">
                Chưa có thông báo mới nào
              </div>
            )}
          </div>

          <div className="bg-gradient-to-br from-red-950 via-[#2a0b0e] to-stone-950 text-white rounded-3xl p-5 border border-red-900/50 shadow-xs space-y-2">
            <div className="flex items-center gap-2 text-amber-300 text-xs font-black uppercase tracking-wider">
              <BookOpen className="w-4 h-4" />
              <span>Sổ Tay Quy Chế Thi Đua</span>
            </div>
            <p className="text-xs text-red-100/80 leading-relaxed">
              Khung điểm chuẩn học kỳ 2026-2027 quy định chi tiết mức cộng/trừ các lỗi chuyên cần, học tập, nề nếp.
            </p>
            <button
              onClick={onOpenRules}
              className="mt-2 w-full py-2.5 px-4 rounded-xl bg-white/15 hover:bg-white/25 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer border border-white/20"
            >
              <span>Mở Khung Điểm PDF Tra Cứu</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
