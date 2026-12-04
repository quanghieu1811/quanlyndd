import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PointRecord,
  RuleItem,
  SchoolClass,
  SchoolSystemConfig,
  Student,
  WeekLockConfig,
} from '../types.ts';
import {
  createPresentationChannel,
  getPresentationHeartbeatKey,
  getProjectorStageUrl,
  MonthlyStudentGroupFilter,
  MonthlyStudentSortMode,
  persistPresentationState,
  PRESENTATION_SLIDES,
  PresentationFontScale,
  PresentationSlideId,
  PresentationStageTheme,
  PresentationState,
  PresentationSyncMessage,
  readStoredPresentationState,
} from '../services/presentationSync.ts';
import { PresentationStageView } from './PresentationStageView.tsx';
import { AddPointModal } from './AddPointModal.tsx';
import {
  detectAcademicMonthFromWeek,
  getAcademicMonths,
  getAcademicWeekInfo,
  getAcademicWeeks,
} from '../utils/academicWeeks.ts';
import { sortStudentsByABC } from '../utils/vietnameseSorting.ts';
import { computeMonthlyStudentSummaries } from '../utils/monthlyStudentStats.ts';
import { isWeekLocked } from '../services/db.ts';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileSearch,
  Monitor,
  MonitorPlay,
  Moon,
  PlusCircle,
  Search,
  Sparkles,
  Sun,
  Trophy,
  Tv,
  Users,
  X,
} from 'lucide-react';

interface PresentationControlViewProps {
  currentWeek: number;
  setCurrentWeek: (week: number) => void;
  selectedClassId: string;
  setSelectedClassId: (classId: string) => void;
  students: Student[];
  records: PointRecord[];
  rules: RuleItem[];
  systemConfig: SchoolSystemConfig;
  selectedClass?: SchoolClass;
  weekLocks: Record<number, WeekLockConfig>;
  onBackToDashboard?: () => void;
}

export const PresentationControlView: React.FC<PresentationControlViewProps> = ({
  currentWeek,
  setCurrentWeek,
  selectedClassId,
  setSelectedClassId,
  students,
  records,
  rules,
  systemConfig,
  selectedClass,
  weekLocks,
  onBackToDashboard,
}) => {
  const controlIdRef = useRef(`ctrl_${Math.random().toString(36).slice(2, 9)}`);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const academicWeeks = useMemo(
    () => getAcademicWeeks(systemConfig?.startDate),
    [systemConfig?.startDate]
  );
  const academicMonths = useMemo(
    () => getAcademicMonths(systemConfig?.startDate),
    [systemConfig?.startDate]
  );

  const [state, setState] = useState<PresentationState>(() => {
    const initial = readStoredPresentationState(
      selectedClassId,
      currentWeek,
      systemConfig?.startDate
    );
    return {
      ...initial,
      classId: selectedClassId,
      week: currentWeek,
      month: detectAcademicMonthFromWeek(currentWeek, systemConfig?.startDate).month,
    };
  });

  const [stageConnected, setStageConnected] = useState<boolean>(false);
  const lastStageSeenRef = useRef<number>(0);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [studentSearch, setStudentSearch] = useState<string>('');
  const [groupFilter, setGroupFilter] = useState<number | 'all'>('all');
  const [addPointTarget, setAddPointTarget] = useState<Student | null>(null);

  const stageUrl = useMemo(() => getProjectorStageUrl(), []);

  const commitState = (
    updater: PresentationState | ((prev: PresentationState) => PresentationState)
  ) => {
    setState((prev) => {
      const nextRaw = typeof updater === 'function' ? updater(prev) : updater;
      const next: PresentationState = {
        ...nextRaw,
        updatedAt: Date.now(),
      };
      persistPresentationState(next);
      channelRef.current?.postMessage({
        type: 'STATE_UPDATE',
        payload: next,
        senderId: controlIdRef.current,
      } satisfies PresentationSyncMessage);
      return next;
    });
  };

  // Sync when top Navbar class or week changes
  useEffect(() => {
    commitState((prev) => {
      const nextMonth = detectAcademicMonthFromWeek(currentWeek, systemConfig?.startDate).month;
      if (prev.classId === selectedClassId && prev.week === currentWeek && prev.month === nextMonth) {
        return prev;
      }
      return {
        ...prev,
        classId: selectedClassId,
        week: currentWeek,
        month: nextMonth,
        spotlightStudentId:
          prev.classId !== selectedClassId ? null : prev.spotlightStudentId,
      };
    });
  }, [selectedClassId, currentWeek, systemConfig?.startDate]);

  // Setup BroadcastChannel + Stage connection heartbeat detection
  useEffect(() => {
    const ch = createPresentationChannel();
    channelRef.current = ch;
    const heartbeatKey = getPresentationHeartbeatKey();

    if (ch) {
      ch.onmessage = (event: MessageEvent<PresentationSyncMessage>) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'STAGE_HELLO') {
          lastStageSeenRef.current = Date.now();
          setStageConnected(true);
          setState((curr) => {
            ch.postMessage({
              type: 'STATE_UPDATE',
              payload: curr,
              senderId: controlIdRef.current,
            } satisfies PresentationSyncMessage);
            return curr;
          });
        } else if (msg.type === 'STAGE_BYE') {
          lastStageSeenRef.current = 0;
          setStageConnected(false);
        } else if (msg.type === 'STATE_UPDATE' && msg.senderId !== controlIdRef.current) {
          setState(msg.payload);
        }
      };

      ch.postMessage({
        type: 'CONTROL_PING',
        senderId: controlIdRef.current,
      } satisfies PresentationSyncMessage);
    }

    const checkInterval = setInterval(() => {
      let alive = Date.now() - lastStageSeenRef.current < 4500;
      if (!alive) {
        try {
          const rawHb = localStorage.getItem(heartbeatKey);
          if (rawHb) {
            const parsed = JSON.parse(rawHb) as { timestamp?: number };
            if (parsed.timestamp && Date.now() - parsed.timestamp < 4500) {
              alive = true;
            }
          }
        } catch {}
      }
      setStageConnected(alive);
    }, 1000);

    return () => {
      clearInterval(checkInterval);
      ch?.close();
      channelRef.current = null;
    };
  }, []);

  // Keyboard shortcuts for fast slide switching (when not typing in inputs or modal open)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (addPointTarget) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'Escape' && state.spotlightStudentId) {
        e.preventDefault();
        commitState((prev) => ({ ...prev, spotlightStudentId: null }));
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const idx = PRESENTATION_SLIDES.findIndex((s) => s.id === state.slide);
        const delta = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx = (idx + delta + PRESENTATION_SLIDES.length) % PRESENTATION_SLIDES.length;
        commitState((prev) => ({
          ...prev,
          slide: PRESENTATION_SLIDES[nextIdx].id,
          spotlightStudentId: null,
        }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.slide, state.spotlightStudentId, addPointTarget]);

  const classList = useMemo(
    () => (systemConfig.classes && systemConfig.classes.length > 0 ? systemConfig.classes : []),
    [systemConfig.classes]
  );

  const activeClass = useMemo(() => {
    return (
      systemConfig.classes?.find((c) => c.id === state.classId) ||
      selectedClass || {
        id: state.classId,
        name: `Lớp ${state.classId}`,
        grade: 8,
        gvcn: '',
        totalStudents: students.length || 36,
        baseScore: 100,
      }
    );
  }, [systemConfig.classes, state.classId, selectedClass, students.length]);

  const classBaseScore = activeClass.baseScore ?? 100;
  const penaltyThreshold = systemConfig?.penaltyWarningThreshold || 6;

  const weekRecords = useMemo(
    () => records.filter((r) => r.week === state.week),
    [records, state.week]
  );

  const studentWeeklyStats = useMemo(() => {
    return sortStudentsByABC(students).map((stu) => {
      const stuRecs = weekRecords.filter(
        (r) => r.studentId === stu.id || r.studentName === stu.name
      );
      const plus = stuRecs
        .filter((r) => r.type === 'plus')
        .reduce((sum, r) => sum + r.points, 0);
      const minus = stuRecs
        .filter((r) => r.type === 'minus')
        .reduce((sum, r) => sum + r.points, 0);
      const base = stu.baseScore ?? classBaseScore;
      const total = base + plus - minus;
      return {
        student: stu,
        plus,
        minus,
        total,
        recordCount: stuRecs.length,
      };
    });
  }, [students, weekRecords, classBaseScore]);

  const activeGroupNumber = useMemo(() => {
    if (state.slide === 'group_1') return 1;
    if (state.slide === 'group_2') return 2;
    if (state.slide === 'group_3') return 3;
    if (state.slide === 'group_4') return 4;
    return null;
  }, [state.slide]);

  const activeGroupRows = useMemo(() => {
    if (!activeGroupNumber) return [];
    return studentWeeklyStats.filter((r) => r.student.group === activeGroupNumber);
  }, [studentWeeklyStats, activeGroupNumber]);

  const bestStudents = useMemo(() => {
    return [...studentWeeklyStats]
      .sort((a, b) => b.total - a.total || b.plus - a.plus || a.minus - b.minus)
      .slice(0, state.topStudentsCount);
  }, [studentWeeklyStats, state.topStudentsCount]);

  const penaltyCopyStudents = useMemo(() => {
    return [...studentWeeklyStats]
      .filter((r) => r.minus > penaltyThreshold)
      .sort((a, b) => b.minus - a.minus || a.total - b.total);
  }, [studentWeeklyStats, penaltyThreshold]);

  const filteredAllStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    return studentWeeklyStats.filter((row) => {
      if (groupFilter !== 'all' && row.student.group !== groupFilter) return false;
      if (q && !row.student.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [studentWeeklyStats, groupFilter, studentSearch]);

  const monthlyStudentSummary = useMemo(
    () =>
      computeMonthlyStudentSummaries(
        students,
        records,
        state.month,
        state.week,
        classBaseScore,
        systemConfig?.startDate
      ),
    [students, records, state.month, state.week, classBaseScore, systemConfig?.startDate]
  );

  const monthlyControlList = useMemo(() => {
    const groupFiltered =
      state.monthlyStudentGroupFilter === 'all'
        ? monthlyStudentSummary.rows
        : monthlyStudentSummary.rows.filter(
            (r) => r.student.group === state.monthlyStudentGroupFilter
          );

    const abcOrderMap = new Map<string, number>();
    sortStudentsByABC(students).forEach((s, idx) => abcOrderMap.set(s.id, idx));

    const sorted = [...groupFiltered].sort((a, b) => {
      if (state.monthlyStudentSort === 'name') {
        return (abcOrderMap.get(a.student.id) ?? 0) - (abcOrderMap.get(b.student.id) ?? 0);
      }
      if (state.monthlyStudentSort === 'plus') {
        return b.plus - a.plus || a.classRank - b.classRank;
      }
      if (state.monthlyStudentSort === 'minus') {
        return b.minus - a.minus || a.classRank - b.classRank;
      }
      return a.classRank - b.classRank;
    });

    const pageSize = state.monthlyStudentGroupFilter === 'all' ? 10 : 12;
    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    const safePage = Math.min(Math.max(1, state.monthlyStudentPage || 1), totalPages);

    return { sorted, totalPages, safePage };
  }, [
    monthlyStudentSummary.rows,
    students,
    state.monthlyStudentGroupFilter,
    state.monthlyStudentSort,
    state.monthlyStudentPage,
  ]);

  const spotlightStudentRow = useMemo(() => {
    if (!state.spotlightStudentId) return null;
    return studentWeeklyStats.find((r) => r.student.id === state.spotlightStudentId) || null;
  }, [studentWeeklyStats, state.spotlightStudentId]);

  const spotlightMonthlyRow = useMemo(() => {
    if (!state.spotlightStudentId) return null;
    return (
      monthlyStudentSummary.rows.find((r) => r.student.id === state.spotlightStudentId) ||
      null
    );
  }, [monthlyStudentSummary.rows, state.spotlightStudentId]);

  const currentSlideIndex = PRESENTATION_SLIDES.findIndex((s) => s.id === state.slide);
  const currentSlideMeta = PRESENTATION_SLIDES[currentSlideIndex] || PRESENTATION_SLIDES[0];
  const weekInfo = getAcademicWeekInfo(state.week, systemConfig?.startDate);

  const handleCopyStageUrl = async () => {
    try {
      await navigator.clipboard.writeText(stageUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {}
  };

  const handleClassChange = (newClassId: string) => {
    setSelectedClassId(newClassId);
    commitState((prev) => ({
      ...prev,
      classId: newClassId,
      spotlightStudentId: null,
    }));
  };

  const handleWeekChange = (newWeek: number) => {
    setCurrentWeek(newWeek);
    commitState((prev) => ({
      ...prev,
      week: newWeek,
      month: detectAcademicMonthFromWeek(newWeek, systemConfig?.startDate).month,
    }));
  };

  const handleToggleSpotlight = (studentId: string) => {
    commitState((prev) => ({
      ...prev,
      spotlightStudentId: prev.spotlightStudentId === studentId ? null : studentId,
    }));
  };

  const handleGoSlide = (slideId: PresentationSlideId) => {
    commitState((prev) => ({
      ...prev,
      slide: slideId,
      spotlightStudentId: null,
    }));
  };

  return (
    <div className="space-y-4">
      {/* Top Control Console Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
              <MonitorPlay className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Điều Khiển Trình Chiếu Điểm (Chế Độ Extend)</span>
            </h1>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              {stageConnected
                ? '● Màn hình Máy chiếu đang kết nối'
                : '○ Chưa mở Cửa sổ Máy chiếu'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Dành riêng cho Admin &amp; GVCN · Điều khiển {PRESENTATION_SLIDES.length} trang trình chiếu, mở chi tiết điểm và bổ sung điểm trực tiếp
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onBackToDashboard && (
            <button
              type="button"
              onClick={onBackToDashboard}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0"
              title="Quay lại Bảng điều khiển"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Bảng điều khiển</span>
            </button>
          )}

          <a
            href={stageUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs transition whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-4 h-4" />
            <span>Mở Cửa Sổ Máy Chiếu (Extend)</span>
          </a>

          <button
            type="button"
            onClick={handleCopyStageUrl}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0"
            title="Sao chép đường dẫn cửa sổ Máy chiếu"
          >
            {copiedUrl ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedUrl ? 'Đã sao chép' : 'Sao chép link'}</span>
          </button>

          <button
            type="button"
            onClick={() => commitState((prev) => ({ ...prev, blackout: !prev.blackout }))}
            className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-bold transition cursor-pointer whitespace-nowrap shrink-0 ${
              state.blackout
                ? 'bg-amber-600 text-white border-amber-600'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
            }`}
          >
            {state.blackout ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>{state.blackout ? 'Mở lại màn hình' : 'Tạm che màn hình'}</span>
          </button>
        </div>
      </div>

      {/* Active Spotlight Banner (When a student detail is open on Projector Stage) */}
      {spotlightStudentRow && (
        <div className="bg-blue-600 text-white rounded-2xl p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <FileSearch className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-blue-100 uppercase tracking-wider">
                {(state.slide === 'monthly_student_summary' || state.slide === 'monthly_group_ranking')
                  ? `Đang chiếu tổng kết ${monthlyStudentSummary.monthInfo.shortLabel} trên Máy chiếu`
                  : 'Đang chiếu chi tiết điểm trên Máy chiếu'}
              </div>
              <div className="text-sm font-extrabold truncate">
                {(state.slide === 'monthly_student_summary' || state.slide === 'monthly_group_ranking') && spotlightMonthlyRow
                  ? `${spotlightMonthlyRow.student.name} (Tổ ${spotlightMonthlyRow.student.group}) · Hạng #${spotlightMonthlyRow.classRank} · Tổng ${monthlyStudentSummary.monthInfo.shortLabel}: ${spotlightMonthlyRow.netScore}đ (+${spotlightMonthlyRow.plus} / -${spotlightMonthlyRow.minus})`
                  : `${spotlightStudentRow.student.name} (Tổ ${spotlightStudentRow.student.group}) · Tổng: ${spotlightStudentRow.total}đ (+${spotlightStudentRow.plus} / -${spotlightStudentRow.minus})`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setAddPointTarget(spotlightStudentRow.student)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white text-blue-700 hover:bg-blue-50 text-xs font-extrabold cursor-pointer transition"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              <span>Bổ sung điểm</span>
            </button>
            <button
              type="button"
              onClick={() => commitState((prev) => ({ ...prev, spotlightStudentId: null }))}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-800 hover:bg-blue-900 text-white text-xs font-bold cursor-pointer transition"
            >
              <X className="w-3.5 h-3.5" />
              <span>Đóng chi tiết</span>
            </button>
          </div>
        </div>
      )}

      {/* Main 2-Column Extend Console */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (7 cols): Selectors, 7-Slide Switcher, Live Student Operations */}
        <div className="lg:col-span-7 space-y-4">
          {/* Context Selectors */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                Lớp trình chiếu
              </label>
              <select
                value={state.classId}
                onChange={(e) => handleClassChange(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold text-slate-800 dark:text-white outline-none cursor-pointer"
              >
                {classList.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                Tuần sinh hoạt
              </label>
              <select
                value={state.week}
                onChange={(e) => handleWeekChange(parseInt(e.target.value, 10))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold text-slate-800 dark:text-white outline-none cursor-pointer"
              >
                {academicWeeks.map((w) => (
                  <option key={w.week} value={w.week}>
                    Tuần {w.week} ({w.dateRangeText})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                Nền Máy chiếu
              </label>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                {(['dark', 'light'] as PresentationStageTheme[]).map((themeVal) => (
                  <button
                    key={themeVal}
                    type="button"
                    onClick={() => commitState((prev) => ({ ...prev, stageTheme: themeVal }))}
                    className={`py-1.5 rounded-lg font-bold flex items-center justify-center gap-1 transition cursor-pointer ${
                      state.stageTheme === themeVal
                        ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {themeVal === 'dark' ? (
                      <Moon className="w-3.5 h-3.5" />
                    ) : (
                      <Sun className="w-3.5 h-3.5" />
                    )}
                    <span>{themeVal === 'dark' ? 'Tối' : 'Sáng'}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                Cỡ chữ Máy chiếu
              </label>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                {(
                  [
                    { id: 'normal', label: 'Vừa' },
                    { id: 'large', label: 'Lớn' },
                    { id: 'xlarge', label: 'Cực đại' },
                  ] as { id: PresentationFontScale; label: string }[]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => commitState((prev) => ({ ...prev, fontScale: item.id }))}
                    className={`py-1.5 rounded-lg font-bold transition cursor-pointer ${
                      state.fontScale === item.id
                        ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 7-Slide Deck Selector */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  {PRESENTATION_SLIDES.length} Trang Trình Chiếu ({currentSlideMeta.order}/{PRESENTATION_SLIDES.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {currentSlideMeta.subtitle} ·{' '}
                  {state.slide === 'monthly_group_ranking' || state.slide === 'monthly_student_summary'
                    ? `${monthlyStudentSummary.monthInfo.label} (${monthlyStudentSummary.monthInfo.weekRangeText})`
                    : `Tuần ${state.week} (${weekInfo.dateRangeText})`}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const prevIdx =
                      (currentSlideIndex - 1 + PRESENTATION_SLIDES.length) %
                      PRESENTATION_SLIDES.length;
                    handleGoSlide(PRESENTATION_SLIDES[prevIdx].id);
                  }}
                  className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer transition"
                  title="Trang trước (Mũi tên trái)"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextIdx = (currentSlideIndex + 1) % PRESENTATION_SLIDES.length;
                    handleGoSlide(PRESENTATION_SLIDES[nextIdx].id);
                  }}
                  className="flex items-center gap-1 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer transition whitespace-nowrap"
                  title="Trang tiếp theo (Mũi tên phải)"
                >
                  <span>Trang kế</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PRESENTATION_SLIDES.map((slideItem) => {
                const isActive = state.slide === slideItem.id;
                return (
                  <button
                    key={slideItem.id}
                    type="button"
                    onClick={() => handleGoSlide(slideItem.id)}
                    className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                      isActive
                        ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="text-[10px] font-bold opacity-80 tabular-nums">
                      Trang {slideItem.order}
                    </div>
                    <div className="text-xs font-extrabold mt-0.5 truncate">
                      {slideItem.shortTitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Slide-Specific Controls */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Thao Tác Trang {currentSlideMeta.order}: {currentSlideMeta.shortTitle}</span>
              </div>
              {activeGroupNumber && (
                <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                  {activeGroupRows.length} thành viên
                </span>
              )}
            </div>

            {/* Trang 1..4: Group Roster with "Chiếu chi tiết" & "Bổ sung điểm" */}
            {activeGroupNumber && (
              <div className="space-y-2">
                <p className="text-slate-500 dark:text-slate-400">
                  Bấm <b>Chiếu chi tiết</b> để phóng to lịch sử cộng/trừ điểm của học sinh đó lên Máy chiếu, hoặc <b>Bổ sung điểm</b> để nhập điểm trực tiếp ngay trong giờ sinh hoạt.
                </p>

                <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl max-h-80 overflow-y-auto">
                  {activeGroupRows.map((row, idx) => {
                    const isSpotlight = state.spotlightStudentId === row.student.id;
                    const isPenalty = row.minus > penaltyThreshold;
                    return (
                      <div
                        key={row.student.id}
                        className={`px-3 py-2 flex items-center justify-between gap-3 ${
                          isSpotlight
                            ? 'bg-blue-50 dark:bg-blue-950/40'
                            : isPenalty
                            ? 'bg-rose-50/60 dark:bg-rose-950/20'
                            : ''
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-bold text-slate-400 tabular-nums w-5 shrink-0">
                              {row.student.stt ?? idx + 1}
                            </span>
                            <span className="font-bold text-slate-800 dark:text-white truncate">
                              {row.student.name}
                            </span>
                            {isPenalty && (
                              <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400 shrink-0">
                                · Chép phạt
                              </span>
                            )}
                          </div>
                          <div className="pl-7 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            Tổng <b className="text-slate-800 dark:text-slate-200">{row.total}đ</b>{' '}
                            (<span className="text-emerald-600 dark:text-emerald-400">+{row.plus}</span>
                            {' / '}
                            <span className="text-rose-600 dark:text-rose-400">-{row.minus}</span>)
                            {row.recordCount > 0 ? ` · ${row.recordCount} lượt` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleSpotlight(row.student.id)}
                            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-bold border transition cursor-pointer ${
                              isSpotlight
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <FileSearch className="w-3.5 h-3.5" />
                            <span>{isSpotlight ? 'Đang chiếu' : 'Chiếu chi tiết'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setAddPointTarget(row.student)}
                            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition cursor-pointer"
                          >
                            <PlusCircle className="w-3.5 h-3.5" />
                            <span>Bổ sung điểm</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Trang 5: Thứ hạng các tổ */}
            {state.slide === 'group_ranking' && (
              <div className="space-y-3">
                <p className="text-slate-600 dark:text-slate-300">
                  Mở dần kết quả từ Hạng 4 lên Hạng Nhất để công bố trong giờ sinh hoạt lớp:
                </p>
                <div className="flex flex-wrap gap-2">
                  {[
                    { step: 0, label: 'Ẩn tất cả' },
                    { step: 1, label: 'Mở Hạng 4' },
                    { step: 2, label: 'Mở Hạng 3' },
                    { step: 3, label: 'Mở Hạng 2' },
                    { step: 4, label: 'Mở Hạng 1 (Tất cả)' },
                  ].map((btn) => (
                    <button
                      key={btn.step}
                      type="button"
                      onClick={() =>
                        commitState((prev) => ({ ...prev, podiumRevealStep: btn.step }))
                      }
                      className={`px-3.5 py-2 rounded-xl font-bold border transition cursor-pointer ${
                        state.podiumRevealStep === btn.step
                          ? 'bg-amber-500 text-amber-950 border-amber-500'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {btn.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Trang 6: Thứ hạng tháng các tổ */}
            {state.slide === 'monthly_group_ranking' && (
              <div className="space-y-4">
                <div className="space-y-2.5">
                  <label className="block font-bold text-slate-700 dark:text-slate-300">
                    Chọn tháng học cần trình chiếu xếp hạng 4 tổ:
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {academicMonths.map((m) => (
                      <button
                        key={m.month}
                        type="button"
                        onClick={() => commitState((prev) => ({ ...prev, month: m.month }))}
                        className={`px-3 py-1.5 rounded-xl font-bold border transition cursor-pointer ${
                          state.month === m.month
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {m.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-slate-600 dark:text-slate-300">
                    Mở dần kết quả từ Hạng 4 lên Hạng Nhất để công bố xếp hạng tháng của 4 tổ:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {[
                      { step: 0, label: 'Ẩn tất cả' },
                      { step: 1, label: 'Mở Hạng 4' },
                      { step: 2, label: 'Mở Hạng 3' },
                      { step: 3, label: 'Mở Hạng 2' },
                      { step: 4, label: 'Mở Hạng 1 (Tất cả)' },
                    ].map((btn) => (
                      <button
                        key={btn.step}
                        type="button"
                        onClick={() =>
                          commitState((prev) => ({ ...prev, monthlyGroupRevealStep: btn.step }))
                        }
                        className={`px-3.5 py-2 rounded-xl font-bold border transition cursor-pointer ${
                          state.monthlyGroupRevealStep === btn.step
                            ? 'bg-amber-500 text-amber-950 border-amber-500'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Trang 7: Học sinh tốt nhất & Học sinh cần chép phạt */}
            {state.slide === 'best_and_penalty' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                    {([5, 8, 10] as const).map((cnt) => (
                      <button
                        key={cnt}
                        type="button"
                        onClick={() =>
                          commitState((prev) => ({ ...prev, topStudentsCount: cnt }))
                        }
                        className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                          state.topStudentsCount === cnt
                            ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Top {cnt} Tốt nhất
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      commitState((prev) => ({
                        ...prev,
                        maskPenaltyNames: !prev.maskPenaltyNames,
                      }))
                    }
                    className={`px-3.5 py-2 rounded-xl font-bold border transition cursor-pointer ${
                      state.maskPenaltyNames
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {state.maskPenaltyNames
                      ? 'Đang ẩn tên HS chép phạt'
                      : 'Đang hiện tên HS chép phạt'}
                  </button>
                </div>

                {/* Quick actions on Best & Penalty rows */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 space-y-1.5">
                    <div className="font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                      <Trophy className="w-3.5 h-3.5" />
                      <span>Học sinh tốt nhất (Top {state.topStudentsCount})</span>
                    </div>
                    <div className="space-y-1 max-h-48 overflow-y-auto">
                      {bestStudents.map((row, idx) => (
                        <div
                          key={row.student.id}
                          className="flex items-center justify-between gap-2 py-1 border-b last:border-b-0 border-slate-100 dark:border-slate-800"
                        >
                          <div className="min-w-0 truncate">
                            <span className="font-bold text-slate-500 mr-1.5">#{idx + 1}</span>
                            <span className="font-bold text-slate-800 dark:text-white">
                              {row.student.name}
                            </span>{' '}
                            <span className="text-emerald-600 font-bold">({row.total}đ)</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleSpotlight(row.student.id)}
                              className="px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white font-bold cursor-pointer"
                              title="Chiếu chi tiết"
                            >
                              Chi tiết
                            </button>
                            <button
                              type="button"
                              onClick={() => setAddPointTarget(row.student)}
                              className="px-2 py-1 rounded-md bg-emerald-600 text-white font-bold cursor-pointer"
                              title="Bổ sung điểm"
                            >
                              +/-
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 space-y-1.5">
                    <div className="font-bold text-rose-700 dark:text-rose-400 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Cần chép phạt ({penaltyCopyStudents.length})</span>
                    </div>
                    {penaltyCopyStudents.length === 0 ? (
                      <div className="text-slate-500 py-4 text-center">
                        Không có học sinh nào bị trừ trên {penaltyThreshold} điểm.
                      </div>
                    ) : (
                      <div className="space-y-1 max-h-48 overflow-y-auto">
                        {penaltyCopyStudents.map((row) => (
                          <div
                            key={row.student.id}
                            className="flex items-center justify-between gap-2 py-1 border-b last:border-b-0 border-slate-100 dark:border-slate-800"
                          >
                            <div className="min-w-0 truncate">
                              <span className="font-bold text-slate-800 dark:text-white">
                                {row.student.name}
                              </span>{' '}
                              <span className="text-rose-600 font-bold">(-{row.minus}đ)</span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleSpotlight(row.student.id)}
                                className="px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-blue-600 hover:text-white font-bold cursor-pointer"
                                title="Chiếu chi tiết"
                              >
                                Chi tiết
                              </button>
                              <button
                                type="button"
                                onClick={() => setAddPointTarget(row.student)}
                                className="px-2 py-1 rounded-md bg-emerald-600 text-white font-bold cursor-pointer"
                                title="Bổ sung điểm"
                              >
                                +/-
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Trang 8: Tổng kết tháng từng học sinh */}
            {state.slide === 'monthly_student_summary' && (
              <div className="space-y-3">
                {/* Month selector */}
                <div className="space-y-1.5">
                  <label className="block font-bold text-slate-700 dark:text-slate-300">
                    Chọn tháng tổng kết:
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {academicMonths.map((m) => (
                      <button
                        key={m.month}
                        type="button"
                        onClick={() =>
                          commitState((prev) => ({
                            ...prev,
                            month: m.month,
                            monthlyStudentPage: 1,
                          }))
                        }
                        className={`px-3 py-1.5 rounded-xl font-bold border transition cursor-pointer ${
                          state.month === m.month
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {m.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Scope & Sort Controls */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Phạm vi hiển thị trên Máy chiếu
                    </label>
                    <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                      {(['all', 1, 2, 3, 4] as MonthlyStudentGroupFilter[]).map((g) => (
                        <button
                          key={g}
                          type="button"
                          onClick={() =>
                            commitState((prev) => ({
                              ...prev,
                              monthlyStudentGroupFilter: g,
                              monthlyStudentPage: 1,
                            }))
                          }
                          className={`flex-1 py-1.5 px-2 rounded-lg font-bold transition cursor-pointer ${
                            state.monthlyStudentGroupFilter === g
                              ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {g === 'all' ? 'Cả lớp' : `Tổ ${g}`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Sắp xếp danh sách
                    </label>
                    <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800">
                      {(
                        [
                          { id: 'rank', label: 'Hạng' },
                          { id: 'name', label: 'Tên A-Z' },
                          { id: 'plus', label: 'Cộng +' },
                          { id: 'minus', label: 'Trừ -' },
                        ] as { id: MonthlyStudentSortMode; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            commitState((prev) => ({
                              ...prev,
                              monthlyStudentSort: opt.id,
                              monthlyStudentPage: 1,
                            }))
                          }
                          className={`flex-1 py-1.5 px-2 rounded-lg font-bold transition cursor-pointer ${
                            state.monthlyStudentSort === opt.id
                              ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                              : 'text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Projector Table Pagination Controls */}
                {monthlyControlList.totalPages > 1 && (
                  <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                    <span className="font-bold text-slate-600 dark:text-slate-300">
                      Lật trang bảng trên Máy chiếu ({monthlyControlList.safePage}/{monthlyControlList.totalPages}):
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        disabled={monthlyControlList.safePage <= 1}
                        onClick={() =>
                          commitState((prev) => ({
                            ...prev,
                            monthlyStudentPage: Math.max(1, monthlyControlList.safePage - 1),
                          }))
                        }
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold disabled:opacity-40 cursor-pointer"
                      >
                        Trước
                      </button>
                      {Array.from({ length: monthlyControlList.totalPages }, (_, i) => i + 1).map(
                        (pageNum) => (
                          <button
                            key={pageNum}
                            type="button"
                            onClick={() =>
                              commitState((prev) => ({
                                ...prev,
                                monthlyStudentPage: pageNum,
                              }))
                            }
                            className={`w-7 h-7 rounded-lg font-bold cursor-pointer ${
                              monthlyControlList.safePage === pageNum
                                ? 'bg-blue-600 text-white'
                                : 'bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {pageNum}
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        disabled={monthlyControlList.safePage >= monthlyControlList.totalPages}
                        onClick={() =>
                          commitState((prev) => ({
                            ...prev,
                            monthlyStudentPage: Math.min(
                              monthlyControlList.totalPages,
                              monthlyControlList.safePage + 1
                            ),
                          }))
                        }
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold disabled:opacity-40 cursor-pointer"
                      >
                        Sau
                      </button>
                    </div>
                  </div>
                )}

                {/* Per-student Monthly Action List */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                    <span>
                      Bấm <b>Chiếu chi tiết</b> để phóng to tổng kết {monthlyStudentSummary.monthInfo.shortLabel} từng tuần của học sinh lên Máy chiếu:
                    </span>
                    <span className="font-bold tabular-nums">
                      ĐTB: {monthlyStudentSummary.avgMonthScore}đ
                    </span>
                  </div>

                  <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl max-h-72 overflow-y-auto">
                    {monthlyControlList.sorted.map((row) => {
                      const isSpotlight = state.spotlightStudentId === row.student.id;
                      return (
                        <div
                          key={row.student.id}
                          className={`px-3 py-2 flex items-center justify-between gap-3 ${
                            isSpotlight ? 'bg-blue-50 dark:bg-blue-950/40' : ''
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] font-extrabold text-amber-600 dark:text-amber-400 tabular-nums w-7 shrink-0">
                                #{row.classRank}
                              </span>
                              <span className="font-bold text-slate-800 dark:text-white truncate">
                                {row.student.name}
                              </span>
                              <span className="text-[11px] text-slate-400 font-semibold shrink-0">
                                Tổ {row.student.group}
                              </span>
                            </div>
                            <div className="pl-9 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {monthlyStudentSummary.monthInfo.shortLabel}:{' '}
                              <b className="text-slate-800 dark:text-slate-200">{row.netScore}đ</b>{' '}
                              (<span className="text-emerald-600 dark:text-emerald-400">+{row.plus}</span>
                              {' / '}
                              <span className="text-rose-600 dark:text-rose-400">-{row.minus}</span>)
                              {row.rankDelta !== undefined && row.rankDelta !== 0 && (
                                <span
                                  className={`ml-1.5 font-bold ${
                                    row.rankDelta > 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-rose-600 dark:text-rose-400'
                                  }`}
                                >
                                  · {row.rankDelta > 0 ? `▲+${row.rankDelta}` : `▼${row.rankDelta}`} bậc
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleSpotlight(row.student.id)}
                              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-bold border transition cursor-pointer ${
                                isSpotlight
                                  ? 'bg-blue-600 text-white border-blue-600'
                                  : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              <FileSearch className="w-3.5 h-3.5" />
                              <span>{isSpotlight ? 'Đang chiếu' : 'Chiếu chi tiết'}</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setAddPointTarget(row.student)}
                              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold transition cursor-pointer"
                            >
                              <PlusCircle className="w-3.5 h-3.5" />
                              <span>Bổ sung điểm</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Global Quick Student Finder (Always available on every slide) */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-2">
                <Users className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <span>Tìm Nhanh Học Sinh (Mở Chi Tiết Điểm / Bổ Sung Điểm)</span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Truy cập bất kỳ học sinh nào ở mọi trang
              </span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={studentSearch}
                  onChange={(e) => setStudentSearch(e.target.value)}
                  placeholder="Nhập tên học sinh để mở chi tiết hoặc bổ sung điểm..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-white outline-none"
                />
              </div>
              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 shrink-0">
                {(['all', 1, 2, 3, 4] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGroupFilter(g)}
                    className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                      groupFilter === g
                        ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-white shadow-2xs'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {g === 'all' ? 'Cả lớp' : `Tổ ${g}`}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl max-h-56 overflow-y-auto">
              {filteredAllStudents.map((row) => {
                const isSpotlight = state.spotlightStudentId === row.student.id;
                return (
                  <div
                    key={row.student.id}
                    className="px-3 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-800 dark:text-white truncate">
                        {row.student.name}{' '}
                        <span className="text-slate-400 font-semibold">
                          (Tổ {row.student.group})
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        Tuần {state.week}: <b>{row.total}đ</b> (+{row.plus} / -{row.minus})
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleSpotlight(row.student.id)}
                        className={`px-2.5 py-1 rounded-lg font-bold border cursor-pointer ${
                          isSpotlight
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {isSpotlight ? 'Đóng chi tiết' : 'Chiếu chi tiết'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setAddPointTarget(row.student)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                      >
                        Bổ sung điểm
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (5 cols): Live 16:9 Projector Preview + Extend Instructions */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-extrabold text-slate-900 dark:text-white">
                <Tv className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Xem Trước Màn Hình Máy Chiếu (16:9)</span>
              </div>
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Đồng bộ trực tiếp
              </span>
            </div>

            <div className="w-full aspect-video rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 shadow-inner bg-[#0b1120]">
              <PresentationStageView
                students={students}
                records={records}
                systemConfig={systemConfig}
                selectedClass={selectedClass}
                weekLocks={weekLocks}
                currentWeek={state.week}
                selectedClassId={state.classId}
                isPreview
                controlledState={state}
              />
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5 text-xs">
            <div className="font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <Monitor className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Hướng Dẫn Chiếu Chế Độ Extend (2 Màn Hình)</span>
            </div>
            <ol className="space-y-1.5 text-slate-600 dark:text-slate-300 list-decimal list-inside leading-relaxed">
              <li>
                Trên Windows/macOS, bật chế độ hiển thị <b>Extend (Mở rộng màn hình)</b> giữa máy tính và máy chiếu.
              </li>
              <li>
                Bấm nút <b>Mở Cửa Sổ Máy Chiếu (Extend)</b> để mở tab trình chiếu sạch (không thanh công cụ).
              </li>
              <li>
                Kéo tab Máy chiếu sang màn hình thứ 2 rồi bấm <b>Toàn màn hình (F)</b>. Mọi thay đổi điểm hay mở chi tiết đều cập nhật tức thì lên máy chiếu.
              </li>
            </ol>
          </div>
        </div>
      </div>

      {/* Live Supplemental Point Entry Modal */}
      {addPointTarget && (
        <AddPointModal
          key={addPointTarget.id}
          isOpen={true}
          onClose={() => setAddPointTarget(null)}
          targetStudent={addPointTarget}
          studentsInGroup={students.filter((s) => s.group === addPointTarget.group)}
          currentWeek={state.week}
          currentGroup={addPointTarget.group}
          classId={state.classId}
          isLocked={isWeekLocked(weekLocks[state.week])}
          weekLockConfig={weekLocks[state.week]}
          rules={rules}
          availableSubjects={systemConfig?.subjects}
          defaultSubject={systemConfig?.defaultSubject || 'Toán'}
          schoolPenaltyMultiplier={systemConfig?.schoolPenaltyMultiplier || 2}
        />
      )}
    </div>
  );
};
