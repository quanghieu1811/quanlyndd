import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  PointRecord,
  SchoolClass,
  SchoolSystemConfig,
  Student,
  WeekLockConfig,
} from '../types.ts';
import {
  createPresentationChannel,
  getPresentationHeartbeatKey,
  getPresentationStorageKey,
  getPresenterControlUrl,
  persistPresentationState,
  PRESENTATION_SLIDES,
  PresentationState,
  PresentationSyncMessage,
  readStoredPresentationState,
} from '../services/presentationSync.ts';
import {
  detectAcademicMonthFromWeek,
  getAcademicMonths,
  getAcademicWeekInfo,
} from '../utils/academicWeeks.ts';
import { sortStudentsByABC } from '../utils/vietnameseSorting.ts';
import { computeMonthlyStudentSummaries } from '../utils/monthlyStudentStats.ts';
import { isWeekLocked } from '../services/db.ts';
import {
  AlertTriangle,
  Award,
  CalendarDays,
  CheckCircle2,
  Clock,
  EyeOff,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  Trophy,
  Unlock,
  Users,
} from 'lucide-react';

interface PresentationStageViewProps {
  students: Student[];
  records: PointRecord[];
  systemConfig: SchoolSystemConfig;
  selectedClass?: SchoolClass;
  weekLocks: Record<number, WeekLockConfig>;
  currentWeek: number;
  selectedClassId: string;
  isPreview?: boolean;
  controlledState?: PresentationState;
  onSyncClassAndWeek?: (classId: string, week: number) => void;
}

export const PresentationStageView: React.FC<PresentationStageViewProps> = ({
  students,
  records,
  systemConfig,
  selectedClass,
  weekLocks,
  currentWeek,
  selectedClassId,
  isPreview = false,
  controlledState,
  onSyncClassAndWeek,
}) => {
  const stageIdRef = useRef(`stage_${Math.random().toString(36).slice(2, 9)}`);
  const rootRef = useRef<HTMLDivElement>(null);

  const [standaloneState, setStandaloneState] = useState<PresentationState>(() =>
    readStoredPresentationState(selectedClassId, currentWeek, systemConfig?.startDate)
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
  const hideToolbarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const state = controlledState || standaloneState;

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (isPreview) return;

    const channel = createPresentationChannel();
    const storageKey = getPresentationStorageKey();
    const heartbeatKey = getPresentationHeartbeatKey();

    const announcePresence = () => {
      const ts = Date.now();
      try {
        localStorage.setItem(
          heartbeatKey,
          JSON.stringify({ stageId: stageIdRef.current, timestamp: ts })
        );
      } catch {}
      channel?.postMessage({
        type: 'STAGE_HELLO',
        stageId: stageIdRef.current,
        timestamp: ts,
      } satisfies PresentationSyncMessage);
    };

    const handleChannelMessage = (event: MessageEvent<PresentationSyncMessage>) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'STATE_UPDATE' && msg.payload) {
        setStandaloneState(msg.payload);
      } else if (msg.type === 'CONTROL_PING') {
        announcePresence();
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === storageKey && event.newValue) {
        try {
          const parsed = JSON.parse(event.newValue) as PresentationState;
          setStandaloneState(parsed);
        } catch {}
      }
    };

    if (channel) {
      channel.onmessage = handleChannelMessage;
    }
    window.addEventListener('storage', handleStorage);

    announcePresence();
    const hbInterval = setInterval(announcePresence, 2000);

    const handleBeforeUnload = () => {
      try {
        localStorage.removeItem(heartbeatKey);
      } catch {}
      channel?.postMessage({
        type: 'STAGE_BYE',
        stageId: stageIdRef.current,
      } satisfies PresentationSyncMessage);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      handleBeforeUnload();
      clearInterval(hbInterval);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('storage', handleStorage);
      channel?.close();
    };
  }, [isPreview]);

  useEffect(() => {
    if (isPreview || !onSyncClassAndWeek) return;
    onSyncClassAndWeek(state.classId, state.week);
  }, [isPreview, onSyncClassAndWeek, state.classId, state.week]);

  useEffect(() => {
    if (isPreview || typeof document === 'undefined') return;
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [isPreview]);

  useEffect(() => {
    if (isPreview) return;
    const bumpActivity = () => {
      setControlsVisible(true);
      if (hideToolbarTimerRef.current) clearTimeout(hideToolbarTimerRef.current);
      hideToolbarTimerRef.current = setTimeout(() => setControlsVisible(false), 2600);
    };
    bumpActivity();
    window.addEventListener('mousemove', bumpActivity);
    window.addEventListener('touchstart', bumpActivity);
    return () => {
      window.removeEventListener('mousemove', bumpActivity);
      window.removeEventListener('touchstart', bumpActivity);
      if (hideToolbarTimerRef.current) clearTimeout(hideToolbarTimerRef.current);
    };
  }, [isPreview]);

  useEffect(() => {
    if (isPreview) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        const next: PresentationState = {
          ...state,
          blackout: !state.blackout,
          updatedAt: Date.now(),
        };
        setStandaloneState(next);
        persistPresentationState(next);
        const ch = createPresentationChannel();
        ch?.postMessage({
          type: 'STATE_UPDATE',
          payload: next,
          senderId: stageIdRef.current,
        } satisfies PresentationSyncMessage);
        ch?.close();
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        const idx = PRESENTATION_SLIDES.findIndex((s) => s.id === state.slide);
        const delta = e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : -1;
        const nextIdx = (idx + delta + PRESENTATION_SLIDES.length) % PRESENTATION_SLIDES.length;
        const next: PresentationState = {
          ...state,
          slide: PRESENTATION_SLIDES[nextIdx].id,
          spotlightStudentId: null,
          updatedAt: Date.now(),
        };
        setStandaloneState(next);
        persistPresentationState(next);
        const ch = createPresentationChannel();
        ch?.postMessage({
          type: 'STATE_UPDATE',
          payload: next,
          senderId: stageIdRef.current,
        } satisfies PresentationSyncMessage);
        ch?.close();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPreview, state]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await (rootRef.current || document.documentElement).requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {}
  };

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

  const weekInfo = useMemo(
    () => getAcademicWeekInfo(state.week, systemConfig?.startDate),
    [state.week, systemConfig?.startDate]
  );

  const weekLock = weekLocks[state.week];
  const weekIsLocked = isWeekLocked(weekLock);
  const classBaseScore = activeClass.baseScore ?? 100;
  const penaltyThreshold = systemConfig?.penaltyWarningThreshold || 6;

  const weekRecords = useMemo(
    () => records.filter((r) => r.week === state.week),
    [records, state.week]
  );

  const studentWeeklyRows = useMemo(() => {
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
      const netDelta = plus - minus;
      const total = base + netDelta;
      return {
        student: stu,
        base,
        plus,
        minus,
        netDelta,
        total,
        records: stuRecs,
      };
    });
  }, [students, weekRecords, classBaseScore]);

  const groupWeeklyRankings = useMemo(() => {
    const groups = [1, 2, 3, 4].map((gNum) => {
      const rows = studentWeeklyRows.filter((r) => r.student.group === gNum);
      const count = rows.length || 9;
      const plus = rows.reduce((s, r) => s + r.plus, 0);
      const minus = rows.reduce((s, r) => s + r.minus, 0);
      const total = rows.reduce((s, r) => s + r.total, 0);
      const averageScore = Number((total / count).toFixed(2));
      const leaderKey = `to${gNum}Leader` as keyof SchoolClass;
      const leaderName = (activeClass[leaderKey] as string) || `Tổ trưởng Tổ ${gNum}`;
      return {
        group: gNum,
        count,
        plus,
        minus,
        total,
        averageScore,
        leaderName,
      };
    });

    const sorted = [...groups].sort(
      (a, b) => b.averageScore - a.averageScore || b.total - a.total
    );

    return sorted.map((g) => ({
      ...g,
      rank:
        sorted.findIndex(
          (x) => x.averageScore === g.averageScore && x.total === g.total
        ) + 1,
    }));
  }, [studentWeeklyRows, activeClass]);

  const monthlyGroupRankings = useMemo(() => {
    const academicMonths = getAcademicMonths(systemConfig?.startDate);
    const monthInfo =
      academicMonths.find((m) => m.month === state.month) ||
      detectAcademicMonthFromWeek(state.week, systemConfig?.startDate);
    const targetWeeks = monthInfo.weeks;
    const monthRecs = records.filter((r) => targetWeeks.includes(r.week));

    const stuRows = students.map((stu) => {
      const recs = monthRecs.filter(
        (r) => r.studentId === stu.id || r.studentName === stu.name
      );
      const plus = recs
        .filter((r) => r.type === 'plus')
        .reduce((s, r) => s + r.points, 0);
      const minus = recs
        .filter((r) => r.type === 'minus')
        .reduce((s, r) => s + r.points, 0);
      const total = (stu.baseScore ?? classBaseScore) + plus - minus;
      return { student: stu, plus, minus, total };
    });

    const groups = [1, 2, 3, 4].map((gNum) => {
      const rows = stuRows.filter((r) => r.student.group === gNum);
      const count = rows.length || 9;
      const plus = rows.reduce((s, r) => s + r.plus, 0);
      const minus = rows.reduce((s, r) => s + r.minus, 0);
      const total = rows.reduce((s, r) => s + r.total, 0);
      const averageScore = Number((total / count).toFixed(2));
      const leaderKey = `to${gNum}Leader` as keyof SchoolClass;
      const leaderName = (activeClass[leaderKey] as string) || `Tổ trưởng Tổ ${gNum}`;
      return { group: gNum, count, plus, minus, total, averageScore, leaderName };
    });
    groups.sort((a, b) => b.averageScore - a.averageScore || b.total - a.total);
    const rankedGroups = groups.map((g) => ({
      ...g,
      rank:
        groups.findIndex(
          (x) => x.averageScore === g.averageScore && x.total === g.total
        ) + 1,
    }));

    return { monthInfo, rankedGroups };
  }, [records, students, state.month, state.week, classBaseScore, activeClass, systemConfig?.startDate]);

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

  const monthlyStudentDisplay = useMemo(() => {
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
    const pagedRows = sorted.slice((safePage - 1) * pageSize, safePage * pageSize);

    const mostImproved =
      [...monthlyStudentSummary.rows]
        .filter((r) => r.rankDelta !== undefined && r.rankDelta > 0)
        .sort((a, b) => (b.rankDelta || 0) - (a.rankDelta || 0))[0] || null;

    return {
      sorted,
      pagedRows,
      totalPages,
      safePage,
      mostImproved,
    };
  }, [
    monthlyStudentSummary.rows,
    students,
    state.monthlyStudentGroupFilter,
    state.monthlyStudentSort,
    state.monthlyStudentPage,
  ]);

  const bestStudents = useMemo(() => {
    return [...studentWeeklyRows]
      .sort((a, b) => b.total - a.total || b.plus - a.plus || a.minus - b.minus)
      .slice(0, state.topStudentsCount);
  }, [studentWeeklyRows, state.topStudentsCount]);

  // Học sinh cần chép phạt (> penaltyThreshold điểm trừ trong tuần)
  const penaltyCopyStudents = useMemo(() => {
    return [...studentWeeklyRows]
      .filter((r) => r.minus > penaltyThreshold)
      .sort((a, b) => b.minus - a.minus || a.total - b.total);
  }, [studentWeeklyRows, penaltyThreshold]);

  const spotlightRow = useMemo(() => {
    if (!state.spotlightStudentId) return null;
    return studentWeeklyRows.find((r) => r.student.id === state.spotlightStudentId) || null;
  }, [studentWeeklyRows, state.spotlightStudentId]);

  const monthlySpotlightRow = useMemo(() => {
    if (!state.spotlightStudentId) return null;
    return (
      monthlyStudentSummary.rows.find((r) => r.student.id === state.spotlightStudentId) ||
      null
    );
  }, [monthlyStudentSummary.rows, state.spotlightStudentId]);

  const currentSlideMeta =
    PRESENTATION_SLIDES.find((s) => s.id === state.slide) || PRESENTATION_SLIDES[0];

  const isDarkStage = state.stageTheme === 'dark';
  const palette = isDarkStage
    ? {
        canvas: 'bg-[#0b1120] text-[#f8fafc]',
        surface: 'bg-[#131d33] border-[#263554]',
        surfaceAlt: 'bg-[#192642] border-[#2e4066]',
        muted: 'text-[#94a3b8]',
        accentText: 'text-[#38bdf8]',
        accentBg: 'bg-[#0284c7] text-[#ffffff]',
        emeraldText: 'text-[#34d399]',
        emeraldBg: 'bg-[#064e3b]/60 border-[#10b981]/40 text-[#6ee7b7]',
        roseText: 'text-[#fb7185]',
        roseBg: 'bg-[#4c0519]/60 border-[#f43f5e]/40 text-[#fda4af]',
        amberText: 'text-[#fbbf24]',
        amberBg: 'bg-[#451a03]/60 border-[#f59e0b]/40 text-[#fde68a]',
        divider: 'border-[#1e293b]',
      }
    : {
        canvas: 'bg-[#f8fafc] text-[#0f172a]',
        surface: 'bg-[#ffffff] border-[#e2e8f0]',
        surfaceAlt: 'bg-[#f1f5f9] border-[#cbd5e1]',
        muted: 'text-[#64748b]',
        accentText: 'text-[#1d4ed8]',
        accentBg: 'bg-[#1d4ed8] text-[#ffffff]',
        emeraldText: 'text-[#047857]',
        emeraldBg: 'bg-[#ecfdf5] border-[#a7f3d0] text-[#065f46]',
        roseText: 'text-[#be123c]',
        roseBg: 'bg-[#fff1f2] border-[#fecdd3] text-[#9f1239]',
        amberText: 'text-[#b45309]',
        amberBg: 'bg-[#fffbeb] border-[#fde68a] text-[#92400e]',
        divider: 'border-[#e2e8f0]',
      };

  const scaleConfig = isPreview
    ? {
        pad: 'p-3.5',
        headerTitle: 'text-xs font-bold',
        heroTitle: 'text-lg font-extrabold',
        sectionTitle: 'text-sm font-bold',
        kpiValue: 'text-xl font-extrabold',
        body: 'text-[11px]',
        small: 'text-[9px]',
        gap: 'gap-2.5',
        rowPad: 'py-1 px-2.5',
      }
    : state.fontScale === 'xlarge'
    ? {
        pad: 'px-10 py-6',
        headerTitle: 'text-xl font-bold',
        heroTitle: 'text-4xl font-extrabold',
        sectionTitle: 'text-2xl font-bold',
        kpiValue: 'text-5xl font-extrabold',
        body: 'text-lg',
        small: 'text-sm',
        gap: 'gap-5',
        rowPad: 'py-2.5 px-4',
      }
    : state.fontScale === 'large'
    ? {
        pad: 'px-8 py-5',
        headerTitle: 'text-lg font-bold',
        heroTitle: 'text-3xl font-extrabold',
        sectionTitle: 'text-xl font-bold',
        kpiValue: 'text-4xl font-extrabold',
        body: 'text-base',
        small: 'text-xs',
        gap: 'gap-4',
        rowPad: 'py-2 px-3.5',
      }
    : {
        pad: 'px-6 py-4',
        headerTitle: 'text-base font-bold',
        heroTitle: 'text-2xl font-extrabold',
        sectionTitle: 'text-lg font-bold',
        kpiValue: 'text-3xl font-extrabold',
        body: 'text-sm',
        small: 'text-xs',
        gap: 'gap-3',
        rowPad: 'py-1.5 px-3',
      };

  const liveClockStr = new Date(nowMs).toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const renderGroupSlide = (groupNum: number) => {
    const groupRows = studentWeeklyRows.filter((r) => r.student.group === groupNum);

    return (
      <div className={`flex-1 flex flex-col ${scaleConfig.gap} min-h-0`}>
        {/* Group Header Summary */}
        <div className="flex flex-wrap items-end justify-between gap-4 shrink-0">
          <div>
            <div className={`${scaleConfig.small} font-semibold ${palette.accentText}`}>
              Trang {groupNum}/{PRESENTATION_SLIDES.length} · Sổ Điểm Tổ {groupNum} · Tuần {state.week} ({weekInfo.dateRangeText})
            </div>
            <h1 className={`${scaleConfig.heroTitle} tracking-tight text-balance`}>
              Bảng Điểm Thành Viên Tổ {groupNum} — {activeClass.name}
            </h1>
          </div>
        </div>

        {/* Group Roster Table */}
        <div className={`flex-1 rounded-2xl border overflow-hidden flex flex-col min-h-0 ${palette.surface}`}>
          {groupRows.length === 0 ? (
            <div className={`flex-1 flex items-center justify-center ${palette.muted} ${scaleConfig.body}`}>
              Chưa có danh sách học sinh Tổ {groupNum} cho {activeClass.name}.
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead className={`sticky top-0 z-10 border-b ${palette.divider} ${palette.surfaceAlt}`}>
                  <tr className={`${scaleConfig.small} uppercase tracking-wider ${palette.muted}`}>
                    <th className={`${scaleConfig.rowPad} font-bold w-12`}>STT</th>
                    <th className={`${scaleConfig.rowPad} font-bold`}>Họ và tên</th>
                    <th className={`${scaleConfig.rowPad} font-bold text-right`}>Cộng</th>
                    <th className={`${scaleConfig.rowPad} font-bold text-right`}>Trừ</th>
                    <th className={`${scaleConfig.rowPad} font-bold text-right`}>Tổng tuần</th>
                    <th className={`${scaleConfig.rowPad} font-bold hidden md:table-cell`}>Ghi nhận nổi bật</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${palette.divider}`}>
                  {groupRows.map((row, idx) => {
                    const isPenalty = row.minus > penaltyThreshold;
                    const summaryNotes = row.records
                      .slice(0, 2)
                      .map((r) => `${r.type === 'plus' ? '+' : '-'}${r.points} (${r.reason})`)
                      .join(' · ');

                    return (
                      <tr
                        key={row.student.id}
                        className={isPenalty ? palette.roseBg : ''}
                      >
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} tabular-nums font-semibold ${palette.muted}`}>
                          {row.student.stt ?? idx + 1}
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} font-bold`}>
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="truncate">{row.student.name}</span>
                            {row.student.roleInGroup && row.student.roleInGroup !== 'Thành viên' && (
                              <span className={`${scaleConfig.small} font-medium ${palette.muted} shrink-0`}>
                                · {row.student.roleInGroup}
                              </span>
                            )}
                            {isPenalty && (
                              <span className={`${scaleConfig.small} font-bold ${palette.roseText} shrink-0 flex items-center gap-1`}>
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>Chép phạt</span>
                              </span>
                            )}
                          </div>
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} text-right tabular-nums font-bold ${row.plus > 0 ? palette.emeraldText : palette.muted}`}>
                          {row.plus > 0 ? `+${row.plus}` : '0'}
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} text-right tabular-nums font-bold ${row.minus > 0 ? palette.roseText : palette.muted}`}>
                          {row.minus > 0 ? `-${row.minus}` : '0'}
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} text-right tabular-nums font-extrabold ${palette.accentText}`}>
                          {row.total}
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.small} ${palette.muted} hidden md:table-cell max-w-xs truncate`}>
                          {summaryNotes || 'Không phát sinh cộng/trừ'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderSlideBody = () => {
    if (state.slide === 'group_1') return renderGroupSlide(1);
    if (state.slide === 'group_2') return renderGroupSlide(2);
    if (state.slide === 'group_3') return renderGroupSlide(3);
    if (state.slide === 'group_4') return renderGroupSlide(4);

    if (state.slide === 'group_ranking') {
      const isRankRevealed = (rank: number) => {
        if (state.podiumRevealStep >= 4) return true;
        if (state.podiumRevealStep === 3) return rank >= 2;
        if (state.podiumRevealStep === 2) return rank >= 3;
        if (state.podiumRevealStep === 1) return rank >= 4;
        return false;
      };

      return (
        <div className={`flex-1 flex flex-col ${scaleConfig.gap} min-h-0`}>
          <div className="flex items-end justify-between gap-4 shrink-0">
            <div>
              <div className={`${scaleConfig.small} font-semibold ${palette.amberText}`}>
                Trang 5/{PRESENTATION_SLIDES.length} · Bảng Vàng Thi Đua Tuần {state.week} ({weekInfo.dateRangeText})
              </div>
              <h1 className={`${scaleConfig.heroTitle} tracking-tight text-balance`}>
                Thứ Hạng Các Tổ {activeClass.name}
              </h1>
            </div>
            <div className={`${scaleConfig.small} ${palette.muted} tabular-nums flex items-center gap-1.5`}>
              {weekIsLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              <span>Điểm gốc {classBaseScore}đ</span>
            </div>
          </div>

          <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 ${scaleConfig.gap} flex-1 items-stretch`}>
            {groupWeeklyRankings.map((g) => {
              const revealed = isRankRevealed(g.rank);
              const isFirst = g.rank === 1 && revealed;
              return (
                <div
                  key={g.group}
                  className={`rounded-2xl border p-5 flex flex-col justify-between transition-all duration-300 ${
                    isFirst ? palette.amberBg : palette.surface
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className={`${scaleConfig.small} font-bold uppercase tracking-wider ${isFirst ? '' : palette.muted}`}>
                        Hạng {g.rank}
                      </span>
                      {revealed && g.rank === 1 && <Trophy className="w-6 h-6 shrink-0" />}
                    </div>

                    {revealed ? (
                      <>
                        <div>
                          <div className={`${scaleConfig.heroTitle} tracking-tight`}>
                            Tổ {g.group}
                          </div>
                          <div className={`${scaleConfig.small} opacity-80 mt-0.5 truncate`}>
                            Tổ trưởng: {g.leaderName}
                          </div>
                        </div>

                        <div className={`pt-3 border-t ${palette.divider}`}>
                          <div className={`${scaleConfig.small} opacity-75`}>Điểm trung bình</div>
                          <div className={`${scaleConfig.kpiValue} tabular-nums mt-1`}>
                            {g.averageScore}
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="py-10 text-center space-y-2">
                        <EyeOff className="w-8 h-8 mx-auto opacity-60" />
                        <div className={`${scaleConfig.body} font-bold`}>Đang giữ bí mật</div>
                        <div className={`${scaleConfig.small} opacity-75`}>
                          Chờ công bố Hạng {g.rank}
                        </div>
                      </div>
                    )}
                  </div>

                  {revealed && (
                    <div className={`grid grid-cols-2 gap-2 pt-3 border-t ${palette.divider} ${scaleConfig.small} tabular-nums`}>
                      <div>
                        <span className="opacity-70 block">Điểm cộng</span>
                        <span className={`font-bold ${isFirst ? '' : palette.emeraldText}`}>
                          +{g.plus}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="opacity-70 block">Điểm trừ</span>
                        <span className={`font-bold ${isFirst ? '' : palette.roseText}`}>
                          -{g.minus}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (state.slide === 'monthly_group_ranking') {
      const isMonthlyRankRevealed = (rank: number) => {
        if (state.monthlyGroupRevealStep >= 4) return true;
        if (state.monthlyGroupRevealStep === 3) return rank >= 2;
        if (state.monthlyGroupRevealStep === 2) return rank >= 3;
        if (state.monthlyGroupRevealStep === 1) return rank >= 4;
        return false;
      };

      return (
        <div className={`flex-1 flex flex-col ${scaleConfig.gap} min-h-0`}>
          <div className="flex items-end justify-between gap-4 shrink-0">
            <div>
              <div className={`${scaleConfig.small} font-semibold ${palette.accentText}`}>
                Trang 6/{PRESENTATION_SLIDES.length} · Tổng Kết {monthlyGroupRankings.monthInfo.label} ({monthlyGroupRankings.monthInfo.weekRangeText})
              </div>
              <h1 className={`${scaleConfig.heroTitle} tracking-tight text-balance`}>
                Thứ Hạng Tháng Các Tổ — {activeClass.name}
              </h1>
            </div>
            <div className={`${scaleConfig.small} ${palette.muted} hidden sm:block`}>
              {monthlyGroupRankings.monthInfo.theme}
            </div>
          </div>

          <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 ${scaleConfig.gap} flex-1 items-stretch`}>
            {monthlyGroupRankings.rankedGroups.map((g) => {
              const revealed = isMonthlyRankRevealed(g.rank);
              const isFirst = g.rank === 1 && revealed;
              return (
                <div
                  key={g.group}
                  className={`rounded-2xl border p-5 flex flex-col justify-between transition-all duration-300 ${
                    isFirst ? palette.amberBg : palette.surface
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <span className={`${scaleConfig.small} font-bold uppercase tracking-wider ${isFirst ? '' : palette.muted}`}>
                        Hạng {g.rank} Tháng {monthlyGroupRankings.monthInfo.month}
                      </span>
                      {revealed && g.rank === 1 && <Award className="w-6 h-6 shrink-0" />}
                    </div>

                    {revealed ? (
                      <>
                        <div>
                          <div className={`${scaleConfig.heroTitle} tracking-tight`}>Tổ {g.group}</div>
                          <div className={`${scaleConfig.small} opacity-80 mt-0.5 truncate`}>
                            Tổ trưởng: {g.leaderName}
                          </div>
                        </div>

                        <div className={`pt-3 border-t ${palette.divider}`}>
                          <div className={`${scaleConfig.small} opacity-75`}>Trung bình tháng</div>
                          <div className={`${scaleConfig.kpiValue} tabular-nums mt-1`}>
                            {g.averageScore}
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="py-10 text-center space-y-2">
                        <EyeOff className="w-8 h-8 mx-auto opacity-60" />
                        <div className={`${scaleConfig.body} font-bold`}>Đang giữ bí mật</div>
                        <div className={`${scaleConfig.small} opacity-75`}>
                          Chờ công bố Hạng {g.rank}
                        </div>
                      </div>
                    )}
                  </div>

                  {revealed && (
                    <div className={`grid grid-cols-2 gap-2 pt-3 border-t ${palette.divider} ${scaleConfig.small} tabular-nums`}>
                      <div>
                        <span className="opacity-70 block">Tổng cộng</span>
                        <span className={`font-bold ${isFirst ? '' : palette.emeraldText}`}>
                          +{g.plus}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="opacity-70 block">Tổng trừ</span>
                        <span className={`font-bold ${isFirst ? '' : palette.roseText}`}>
                          -{g.minus}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    if (state.slide === 'best_and_penalty') {
      return (
        <div className={`flex-1 flex flex-col ${scaleConfig.gap} min-h-0`}>
          <div className="flex items-end justify-between gap-4 shrink-0">
            <div>
              <div className={`${scaleConfig.small} font-semibold ${palette.accentText}`}>
                Trang 7/{PRESENTATION_SLIDES.length} · Tổng Kết Cá Nhân Tuần {state.week} ({weekInfo.dateRangeText})
              </div>
            <h1 className={`${scaleConfig.heroTitle} tracking-tight text-balance`}>
              Học Sinh Tốt Nhất &amp; Học Sinh Cần Chép Phạt
            </h1>
          </div>
          <div className={`${scaleConfig.small} ${palette.muted} tabular-nums`}>
            Ngưỡng chép phạt: trừ trên {penaltyThreshold} điểm/tuần
          </div>
        </div>

        <div className={`grid grid-cols-1 lg:grid-cols-2 ${scaleConfig.gap} flex-1 min-h-0`}>
          {/* Left Column: Best Students */}
          <div className={`rounded-2xl border p-4 flex flex-col gap-3 min-h-0 ${palette.surface}`}>
            <div className={`flex items-center justify-between border-b pb-2.5 ${palette.divider} shrink-0`}>
              <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.emeraldText} flex items-center gap-2`}>
                <Trophy className="w-5 h-5 shrink-0" />
                <span>Học Sinh Tốt Nhất (Top {state.topStudentsCount})</span>
              </div>
              <span className={`${scaleConfig.small} ${palette.muted} tabular-nums`}>
                Tuần {state.week}
              </span>
            </div>

            <div className="space-y-2 overflow-y-auto flex-1 pr-1">
              {bestStudents.map((row, idx) => (
                <div
                  key={row.student.id}
                  className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3 ${
                    idx === 0 ? palette.amberBg : palette.surfaceAlt
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className={`${scaleConfig.body} font-extrabold tabular-nums w-7 shrink-0`}>
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className={`${scaleConfig.body} font-bold truncate`}>
                        {row.student.name}
                      </div>
                      <div className={`${scaleConfig.small} opacity-80 truncate`}>
                        Tổ {row.student.group}
                        {row.plus > 0 ? ` · Cộng +${row.plus}đ` : ''}
                      </div>
                    </div>
                  </div>
                  <div className={`${scaleConfig.sectionTitle} font-extrabold tabular-nums shrink-0`}>
                    {row.total}đ
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Right Column: Students Needing Penalty Copy (> threshold minus points) */}
          <div className={`rounded-2xl border p-4 flex flex-col gap-3 min-h-0 ${palette.surface}`}>
            <div className={`flex items-center justify-between border-b pb-2.5 ${palette.divider} shrink-0`}>
              <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.roseText} flex items-center gap-2`}>
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <span>Học Sinh Cần Chép Phạt ({penaltyCopyStudents.length})</span>
              </div>
              <span className={`${scaleConfig.small} ${palette.muted} tabular-nums`}>
                Trừ &gt; {penaltyThreshold}đ
              </span>
            </div>

            {penaltyCopyStudents.length === 0 ? (
              <div className={`flex-1 rounded-xl border p-6 flex flex-col items-center justify-center text-center gap-2 ${palette.emeraldBg}`}>
                <CheckCircle2 className="w-10 h-10" />
                <div className={`${scaleConfig.body} font-bold`}>
                  Không có học sinh nào phải chép phạt trong Tuần {state.week}
                </div>
                <div className={`${scaleConfig.small} opacity-85`}>
                  Toàn lớp giữ gìn kỷ luật và nề nếp rất tốt!
                </div>
              </div>
            ) : (
              <div className="space-y-2 overflow-y-auto flex-1 pr-1">
                {penaltyCopyStudents.map((row, idx) => {
                  const reasons = row.records
                    .filter((r) => r.type === 'minus')
                    .map((r) => `${r.reason} (-${r.points})`)
                    .slice(0, 2)
                    .join(' · ');

                  return (
                    <div
                      key={row.student.id}
                      className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3 ${palette.roseBg}`}
                    >
                      <div className="min-w-0">
                        <div className={`${scaleConfig.body} font-bold truncate`}>
                          {state.maskPenaltyNames
                            ? 'Học sinh'
                            : `${row.student.name} (Tổ ${row.student.group})`}
                        </div>
                        <div className={`${scaleConfig.small} opacity-85 truncate`}>
                          {reasons || 'Nhiều lỗi vi phạm nề nếp'}
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <div className={`${scaleConfig.sectionTitle} font-extrabold`}>
                          -{row.minus}đ
                        </div>
                        <div className={`${scaleConfig.small} opacity-80`}>
                          Tổng {row.total}đ
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
      );
    }

    // Trang 8: monthly_student_summary
    const { monthInfo, avgMonthScore, rows: allMonthlyRows } = monthlyStudentSummary;
    const { pagedRows, totalPages, safePage, mostImproved, sorted } = monthlyStudentDisplay;
    const top1 = allMonthlyRows[0];
    const top2 = allMonthlyRows[1];
    const top3 = allMonthlyRows[2];
    const scopeLabel =
      state.monthlyStudentGroupFilter === 'all'
        ? `Cả lớp (${sorted.length} HS)`
        : `Tổ ${state.monthlyStudentGroupFilter} (${sorted.length} HS)`;

    return (
      <div className={`flex-1 flex flex-col ${scaleConfig.gap} min-h-0`}>
        <div className="flex flex-wrap items-end justify-between gap-3 shrink-0">
          <div>
            <div className={`${scaleConfig.small} font-semibold ${palette.accentText}`}>
              Trang 8/{PRESENTATION_SLIDES.length} · Tổng Kết {monthInfo.label} ({monthInfo.weekRangeText})
            </div>
            <h1 className={`${scaleConfig.heroTitle} tracking-tight text-balance`}>
              Tổng Kết Tháng Từng Học Sinh — {activeClass.name}
            </h1>
          </div>
          <div className={`flex items-center gap-3 ${scaleConfig.small} ${palette.muted} tabular-nums`}>
            <span className="font-semibold">{scopeLabel}</span>
            {totalPages > 1 && (
              <span className={`font-bold ${palette.accentText}`}>
                Trang {safePage}/{totalPages}
              </span>
            )}
            <span>ĐTB tháng: <b className={palette.amberText}>{avgMonthScore}đ</b></span>
          </div>
        </div>

        {/* Compact Top 3 & Most Improved Strip */}
        {allMonthlyRows.length > 0 && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 shrink-0">
            {top1 && (
              <div className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${palette.amberBg}`}>
                <div className="min-w-0">
                  <div className={`${scaleConfig.small} font-bold opacity-85 truncate`}>
                    👑 Quán quân {monthInfo.shortLabel}
                  </div>
                  <div className={`${scaleConfig.body} font-extrabold truncate`}>
                    {top1.student.name}
                  </div>
                </div>
                <div className={`${scaleConfig.sectionTitle} font-extrabold tabular-nums shrink-0`}>
                  {top1.netScore}đ
                </div>
              </div>
            )}
            {top2 && (
              <div className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${palette.surfaceAlt}`}>
                <div className="min-w-0">
                  <div className={`${scaleConfig.small} font-bold ${palette.muted} truncate`}>
                    🥈 Á quân 1 · Tổ {top2.student.group}
                  </div>
                  <div className={`${scaleConfig.body} font-extrabold truncate`}>
                    {top2.student.name}
                  </div>
                </div>
                <div className={`${scaleConfig.sectionTitle} font-extrabold tabular-nums shrink-0 ${palette.accentText}`}>
                  {top2.netScore}đ
                </div>
              </div>
            )}
            {top3 && (
              <div className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${palette.surfaceAlt}`}>
                <div className="min-w-0">
                  <div className={`${scaleConfig.small} font-bold ${palette.muted} truncate`}>
                    🥉 Á quân 2 · Tổ {top3.student.group}
                  </div>
                  <div className={`${scaleConfig.body} font-extrabold truncate`}>
                    {top3.student.name}
                  </div>
                </div>
                <div className={`${scaleConfig.sectionTitle} font-extrabold tabular-nums shrink-0 ${palette.accentText}`}>
                  {top3.netScore}đ
                </div>
              </div>
            )}
            <div className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${palette.emeraldBg}`}>
              <div className="min-w-0">
                <div className={`${scaleConfig.small} font-bold opacity-85 truncate`}>
                  🚀 Tiến bộ nhất
                </div>
                <div className={`${scaleConfig.body} font-extrabold truncate`}>
                  {mostImproved ? mostImproved.student.name : top1 ? top1.student.name : '—'}
                </div>
              </div>
              <div className={`${scaleConfig.body} font-extrabold tabular-nums shrink-0`}>
                {mostImproved?.rankDelta ? `+${mostImproved.rankDelta} bậc` : 'Ổn định'}
              </div>
            </div>
          </div>
        )}

        {/* Per-student Monthly Table */}
        <div className={`flex-1 rounded-2xl border overflow-hidden flex flex-col min-h-0 ${palette.surface}`}>
          {pagedRows.length === 0 ? (
            <div className={`flex-1 flex items-center justify-center ${palette.muted} ${scaleConfig.body}`}>
              Chưa có dữ liệu học sinh cho {activeClass.name}.
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead className={`sticky top-0 z-10 border-b ${palette.divider} ${palette.surfaceAlt}`}>
                  <tr className={`${scaleConfig.small} uppercase tracking-wider ${palette.muted}`}>
                    <th className={`${scaleConfig.rowPad} font-bold w-16 text-center`}>Hạng</th>
                    <th className={`${scaleConfig.rowPad} font-bold`}>Họ và tên</th>
                    {state.monthlyStudentGroupFilter === 'all' && (
                      <th className={`${scaleConfig.rowPad} font-bold text-center w-14`}>Tổ</th>
                    )}
                    {monthInfo.weeks.map((w) => (
                      <th key={w} className={`${scaleConfig.rowPad} font-bold text-right hidden sm:table-cell`}>
                        T{w}
                      </th>
                    ))}
                    <th className={`${scaleConfig.rowPad} font-bold text-right`}>Cộng</th>
                    <th className={`${scaleConfig.rowPad} font-bold text-right`}>Trừ</th>
                    <th className={`${scaleConfig.rowPad} font-bold text-right`}>Tổng tháng</th>
                    <th className={`${scaleConfig.rowPad} font-bold text-center hidden md:table-cell`}>Tiến bộ</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${palette.divider}`}>
                  {pagedRows.map((row) => {
                    const isTop1 = row.classRank === 1;
                    const isTop3 = row.classRank <= 3;
                    return (
                      <tr
                        key={row.student.id}
                        className={isTop1 ? palette.amberBg : ''}
                      >
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} text-center tabular-nums font-extrabold`}>
                          {row.classRank === 1
                            ? '🥇 1'
                            : row.classRank === 2
                            ? '🥈 2'
                            : row.classRank === 3
                            ? '🥉 3'
                            : `#${row.classRank}`}
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} font-bold`}>
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="truncate">{row.student.name}</span>
                            {isTop3 && row.student.roleInGroup && row.student.roleInGroup !== 'Thành viên' && (
                              <span className={`${scaleConfig.small} font-medium opacity-75 shrink-0 hidden lg:inline`}>
                                · {row.student.roleInGroup}
                              </span>
                            )}
                          </div>
                        </td>
                        {state.monthlyStudentGroupFilter === 'all' && (
                          <td className={`${scaleConfig.rowPad} ${scaleConfig.small} text-center font-semibold ${isTop1 ? '' : palette.muted} tabular-nums`}>
                            Tổ {row.student.group}
                          </td>
                        )}
                        {row.weeklyBreakdown.map((wb) => (
                          <td
                            key={wb.week}
                            className={`${scaleConfig.rowPad} ${scaleConfig.body} text-right tabular-nums hidden sm:table-cell ${
                              !wb.hasStarted ? palette.muted : 'font-semibold'
                            }`}
                          >
                            {wb.hasStarted ? wb.net : '—'}
                          </td>
                        ))}
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} text-right tabular-nums font-bold ${row.plus > 0 ? (isTop1 ? '' : palette.emeraldText) : palette.muted}`}>
                          {row.plus > 0 ? `+${row.plus}` : '0'}
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} text-right tabular-nums font-bold ${row.minus > 0 ? (isTop1 ? '' : palette.roseText) : palette.muted}`}>
                          {row.minus > 0 ? `-${row.minus}` : '0'}
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.body} text-right tabular-nums font-extrabold ${isTop1 ? '' : palette.accentText}`}>
                          {row.netScore}đ
                        </td>
                        <td className={`${scaleConfig.rowPad} ${scaleConfig.small} text-center tabular-nums font-bold hidden md:table-cell`}>
                          {row.rankDelta === undefined ? (
                            <span className={palette.muted}>—</span>
                          ) : row.rankDelta > 0 ? (
                            <span className={`inline-flex items-center gap-0.5 ${isTop1 ? '' : palette.emeraldText}`}>
                              <TrendingUp className="w-3.5 h-3.5" />
                              +{row.rankDelta}
                            </span>
                          ) : row.rankDelta < 0 ? (
                            <span className={`inline-flex items-center gap-0.5 ${isTop1 ? '' : palette.roseText}`}>
                              <TrendingDown className="w-3.5 h-3.5" />
                              {row.rankDelta}
                            </span>
                          ) : (
                            <span className={palette.muted}>0</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  };

  // Spotlight Detail Overlay ("Mở chi tiết điểm ai đó")
  const renderSpotlightOverlay = () => {
    const isMonthlyContext =
      state.slide === 'monthly_student_summary' || state.slide === 'monthly_group_ranking';

    if (isMonthlyContext && monthlySpotlightRow) {
      const mInfo = monthlyStudentSummary.monthInfo;
      return (
        <div className={`absolute inset-0 z-30 flex flex-col ${palette.canvas} ${scaleConfig.pad}`}>
          <div className={`flex flex-wrap items-center justify-between gap-4 pb-3 mb-3 border-b ${palette.divider} shrink-0`}>
            <div className="min-w-0">
              <div className={`${scaleConfig.small} font-semibold ${palette.accentText}`}>
                Tổng Kết {mInfo.label} Cá Nhân · {activeClass.name} ({mInfo.weekRangeText})
              </div>
              <h2 className={`${scaleConfig.heroTitle} tracking-tight truncate`}>
                {monthlySpotlightRow.student.name} — Tổ {monthlySpotlightRow.student.group}
                {monthlySpotlightRow.student.roleInGroup ? ` · ${monthlySpotlightRow.student.roleInGroup}` : ''}
              </h2>
            </div>

            <div className="flex items-center gap-4 tabular-nums shrink-0">
              <div className="text-center">
                <div className={`${scaleConfig.small} ${palette.muted}`}>Hạng lớp</div>
                <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.amberText}`}>
                  #{monthlySpotlightRow.classRank}/{monthlyStudentSummary.rows.length}
                </div>
              </div>
              <div className="text-center">
                <div className={`${scaleConfig.small} ${palette.muted}`}>Cộng tháng</div>
                <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.emeraldText}`}>
                  +{monthlySpotlightRow.plus}
                </div>
              </div>
              <div className="text-center">
                <div className={`${scaleConfig.small} ${palette.muted}`}>Trừ tháng</div>
                <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.roseText}`}>
                  -{monthlySpotlightRow.minus}
                </div>
              </div>
              <div className={`rounded-xl border px-4 py-1.5 text-center ${palette.surfaceAlt}`}>
                <div className={`${scaleConfig.small} ${palette.muted}`}>Tổng {mInfo.shortLabel}</div>
                <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.accentText}`}>
                  {monthlySpotlightRow.netScore}đ
                </div>
              </div>
            </div>
          </div>

          {/* Weekly Breakdown Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2 mb-3 shrink-0">
            {monthlySpotlightRow.weeklyBreakdown.map((wb) => (
              <div
                key={wb.week}
                className={`rounded-xl border px-3 py-2 ${palette.surfaceAlt}`}
              >
                <div className={`${scaleConfig.small} font-bold ${palette.muted}`}>
                  Tuần {wb.week}
                </div>
                {wb.hasStarted ? (
                  <div className="flex items-baseline justify-between gap-2 mt-0.5 tabular-nums">
                    <span className={`${scaleConfig.sectionTitle} font-extrabold ${palette.accentText}`}>
                      {wb.net}đ
                    </span>
                    <span className={`${scaleConfig.small} font-bold`}>
                      <span className={palette.emeraldText}>+{wb.plus}</span>
                      {' / '}
                      <span className={palette.roseText}>-{wb.minus}</span>
                    </span>
                  </div>
                ) : (
                  <div className={`${scaleConfig.small} ${palette.muted} mt-1`}>
                    Chưa diễn ra
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className={`flex-1 rounded-2xl border p-4 overflow-y-auto ${palette.surface}`}>
            {monthlySpotlightRow.records.length === 0 ? (
              <div className={`h-full flex items-center justify-center ${palette.muted} ${scaleConfig.body}`}>
                Không có lượt cộng hoặc trừ điểm phát sinh trong {mInfo.label}.
              </div>
            ) : (
              <div className="space-y-2">
                {monthlySpotlightRow.records.map((rec) => (
                  <div
                    key={rec.id}
                    className={`rounded-xl border px-4 py-2.5 flex items-center justify-between gap-4 ${palette.surfaceAlt}`}
                  >
                    <div className="min-w-0">
                      <div className={`${scaleConfig.body} font-bold truncate`}>
                        <span className={`${palette.accentText} mr-2`}>[Tuần {rec.week}]</span>
                        {rec.reason}
                      </div>
                      <div className={`${scaleConfig.small} ${palette.muted} truncate`}>
                        {rec.subject ? `${rec.subject} · ` : ''}
                        {rec.dayOfWeek ? `${rec.dayOfWeek} · ` : ''}
                        {rec.ruleTitle ? `${rec.ruleTitle} · ` : ''}
                        Ghi nhận: {rec.creatorName || rec.creatorUsername}
                      </div>
                    </div>
                    <div
                      className={`${scaleConfig.sectionTitle} font-extrabold tabular-nums shrink-0 ${
                        rec.type === 'plus' ? palette.emeraldText : palette.roseText
                      }`}
                    >
                      {rec.type === 'plus' ? '+' : '-'}{rec.points}đ
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }

    if (!spotlightRow) return null;
    const sortedRecs = [...spotlightRow.records].sort((a, b) =>
      (b.createdAt || '').localeCompare(a.createdAt || '')
    );

    return (
      <div className={`absolute inset-0 z-30 flex flex-col ${palette.canvas} ${scaleConfig.pad}`}>
        <div className={`flex items-center justify-between gap-4 pb-3 mb-4 border-b ${palette.divider} shrink-0`}>
          <div className="min-w-0">
            <div className={`${scaleConfig.small} font-semibold ${palette.accentText}`}>
              Chi Tiết Điểm Cá Nhân · {activeClass.name} · Tuần {state.week} ({weekInfo.dateRangeText})
            </div>
            <h2 className={`${scaleConfig.heroTitle} tracking-tight truncate`}>
              {spotlightRow.student.name} — Tổ {spotlightRow.student.group}
              {spotlightRow.student.roleInGroup ? ` · ${spotlightRow.student.roleInGroup}` : ''}
            </h2>
          </div>

          <div className="flex items-center gap-5 tabular-nums shrink-0">
            <div className="text-center">
              <div className={`${scaleConfig.small} ${palette.muted}`}>Điểm cộng</div>
              <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.emeraldText}`}>
                +{spotlightRow.plus}
              </div>
            </div>
            <div className="text-center">
              <div className={`${scaleConfig.small} ${palette.muted}`}>Điểm trừ</div>
              <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.roseText}`}>
                -{spotlightRow.minus}
              </div>
            </div>
            <div className={`rounded-xl border px-4 py-1.5 text-center ${palette.surfaceAlt}`}>
              <div className={`${scaleConfig.small} ${palette.muted}`}>Tổng tuần</div>
              <div className={`${scaleConfig.sectionTitle} font-extrabold ${palette.accentText}`}>
                {spotlightRow.total}đ
              </div>
            </div>
          </div>
        </div>

        <div className={`flex-1 rounded-2xl border p-4 overflow-y-auto ${palette.surface}`}>
          {sortedRecs.length === 0 ? (
            <div className={`h-full flex items-center justify-center ${palette.muted} ${scaleConfig.body}`}>
              Chưa có lượt cộng hoặc trừ điểm nào được ghi nhận trong Tuần {state.week}.
            </div>
          ) : (
            <div className="space-y-2.5">
              {sortedRecs.map((rec) => (
                <div
                  key={rec.id}
                  className={`rounded-xl border px-4 py-3 flex items-center justify-between gap-4 ${palette.surfaceAlt}`}
                >
                  <div className="min-w-0">
                    <div className={`${scaleConfig.body} font-bold truncate`}>
                      {rec.reason}
                    </div>
                    <div className={`${scaleConfig.small} ${palette.muted} truncate`}>
                      {rec.subject ? `${rec.subject} · ` : ''}
                      {rec.dayOfWeek ? `${rec.dayOfWeek} · ` : ''}
                      {rec.ruleTitle ? `${rec.ruleTitle} · ` : ''}
                      Ghi nhận: {rec.creatorName || rec.creatorUsername}
                    </div>
                  </div>
                  <div
                    className={`${scaleConfig.sectionTitle} font-extrabold tabular-nums shrink-0 ${
                      rec.type === 'plus' ? palette.emeraldText : palette.roseText
                    }`}
                  >
                    {rec.type === 'plus' ? '+' : '-'}{rec.points}đ
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  const containerClass = isPreview
    ? `relative w-full h-full flex flex-col overflow-hidden select-none ${palette.canvas} ${scaleConfig.pad}`
    : `fixed inset-0 z-50 w-screen h-screen flex flex-col overflow-hidden select-none ${palette.canvas} ${scaleConfig.pad}`;

  return (
    <div ref={rootRef} className={containerClass}>
      {/* Clean Single-Row Projector Header */}
      <header className={`flex items-center justify-between gap-6 pb-3 mb-3 border-b ${palette.divider} shrink-0`}>
        <div className="flex items-center gap-3 min-w-0">
          <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${palette.accentBg}`}>
            {state.slide.startsWith('group_') && state.slide !== 'group_ranking' ? (
              <Users className="w-4 h-4" />
            ) : (
              <CalendarDays className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0 truncate">
            <div className={`${scaleConfig.headerTitle} truncate`}>
              {systemConfig.schoolShortName || 'THCS NGUYỄN ĐĂNG ĐẠO'} · {activeClass.name}
            </div>
            <div className={`${scaleConfig.small} ${palette.muted} truncate`}>
              {state.slide === 'monthly_group_ranking' || state.slide === 'monthly_student_summary'
                ? `${monthlyStudentSummary.monthInfo.label} (${monthlyStudentSummary.monthInfo.weekRangeText})`
                : `Tuần ${state.week} (${weekInfo.dateRangeText})`} · {currentSlideMeta.title}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4 shrink-0 tabular-nums">
          <span className={`${scaleConfig.small} ${palette.muted}`}>
            Trang {currentSlideMeta.order}/{PRESENTATION_SLIDES.length}
          </span>
          <div className={`${scaleConfig.headerTitle} font-mono flex items-center gap-1.5`}>
            <Clock className="w-4 h-4 shrink-0 opacity-75" />
            <span>{liveClockStr}</span>
          </div>
        </div>
      </header>

      {/* Main Slide Body */}
      {renderSlideBody()}

      {/* Student Detail Spotlight Overlay */}
      {renderSpotlightOverlay()}

      {/* Blackout / Curtain Overlay */}
      {state.blackout && (
        <div className="absolute inset-0 z-40 bg-[#050811] text-[#f8fafc] flex flex-col items-center justify-center text-center p-8">
          <Monitor className="w-14 h-14 text-[#38bdf8] mb-4 opacity-85" />
          <div className="text-sm font-semibold text-[#94a3b8] mb-2">
            {systemConfig.schoolName} · {activeClass.name}
          </div>
          <h2 className={`${isPreview ? 'text-lg' : 'text-3xl'} font-bold text-balance max-w-2xl`}>
            {state.blackoutMessage || 'Tạm dừng trình chiếu — Đang trao đổi trực tiếp'}
          </h2>
        </div>
      )}

      {/* Auto-hiding Projector Floating Controls (Full Window Mode only) */}
      {!isPreview && (
        <div
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-2xl border px-3 py-2 shadow-2xl transition-opacity duration-200 ${
            palette.surface
          } ${controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        >
          <button
            type="button"
            onClick={toggleFullscreen}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition whitespace-nowrap shrink-0 ${palette.accentBg}`}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{isFullscreen ? 'Thu nhỏ' : 'Toàn màn hình (F)'}</span>
          </button>

          <a
            href={getPresenterControlUrl()}
            target="_blank"
            rel="noopener noreferrer"
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer transition whitespace-nowrap shrink-0 ${palette.surfaceAlt}`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Mở cửa sổ Điều khiển</span>
          </a>
        </div>
      )}
    </div>
  );
};
