import { detectAcademicMonthFromWeek, detectCurrentAcademicWeek } from '../utils/academicWeeks.ts';
import { TAB_PATHS } from '../utils/router.ts';

export type PresentationSlideId =
  | 'group_1'
  | 'group_2'
  | 'group_3'
  | 'group_4'
  | 'group_ranking'
  | 'monthly_group_ranking'
  | 'best_and_penalty'
  | 'monthly_student_summary';

export type PresentationStageTheme = 'dark' | 'light';
export type PresentationFontScale = 'normal' | 'large' | 'xlarge';
export type MonthlyStudentGroupFilter = 'all' | 1 | 2 | 3 | 4;
export type MonthlyStudentSortMode = 'rank' | 'name' | 'plus' | 'minus';

export interface PresentationState {
  slide: PresentationSlideId;
  classId: string;
  week: number;
  month: number;
  stageTheme: PresentationStageTheme;
  fontScale: PresentationFontScale;
  blackout: boolean;
  blackoutMessage: string;
  podiumRevealStep: number; // 0 = hidden, 1 = rank 4, 2 = ranks 3..4, 3 = ranks 2..4, 4 = all revealed
  monthlyGroupRevealStep: number; // 0 = hidden, 1 = rank 4, 2 = ranks 3..4, 3 = ranks 2..4, 4 = all revealed
  topStudentsCount: 5 | 8 | 10;
  maskPenaltyNames: boolean;
  spotlightStudentId: string | null; // When non-null, displays Student Detail overlay on Stage
  monthlyStudentGroupFilter: MonthlyStudentGroupFilter;
  monthlyStudentSort: MonthlyStudentSortMode;
  monthlyStudentPage: number;
  updatedAt: number;
}

export interface PresentationSlideMeta {
  id: PresentationSlideId;
  order: number;
  title: string;
  shortTitle: string;
  subtitle: string;
}

export const PRESENTATION_SLIDES: PresentationSlideMeta[] = [
  {
    id: 'group_1',
    order: 1,
    title: 'Bảng Điểm Thi Đua Tổ 1',
    shortTitle: 'Tổ 1',
    subtitle: 'Chi tiết điểm tuần của các thành viên Tổ 1',
  },
  {
    id: 'group_2',
    order: 2,
    title: 'Bảng Điểm Thi Đua Tổ 2',
    shortTitle: 'Tổ 2',
    subtitle: 'Chi tiết điểm tuần của các thành viên Tổ 2',
  },
  {
    id: 'group_3',
    order: 3,
    title: 'Bảng Điểm Thi Đua Tổ 3',
    shortTitle: 'Tổ 3',
    subtitle: 'Chi tiết điểm tuần của các thành viên Tổ 3',
  },
  {
    id: 'group_4',
    order: 4,
    title: 'Bảng Điểm Thi Đua Tổ 4',
    shortTitle: 'Tổ 4',
    subtitle: 'Chi tiết điểm tuần của các thành viên Tổ 4',
  },
  {
    id: 'group_ranking',
    order: 5,
    title: 'Thứ Hạng Các Tổ Trong Tuần',
    shortTitle: 'Thứ hạng các tổ',
    subtitle: 'Công bố xếp hạng 4 tổ tuần (hỗ trợ mở dần từng hạng 4 → 1)',
  },
  {
    id: 'monthly_group_ranking',
    order: 6,
    title: 'Thứ Hạng Tháng Các Tổ',
    shortTitle: 'Thứ hạng tháng',
    subtitle: 'Tổng kết xếp hạng thi đua 4 tổ theo tháng học (hỗ trợ mở dần từng hạng 4 → 1)',
  },
  {
    id: 'best_and_penalty',
    order: 7,
    title: 'Học Sinh Tốt Nhất & Cần Chép Phạt',
    shortTitle: 'Tuyên dương & Chép phạt',
    subtitle: 'Vinh danh các học sinh xuất sắc nhất và danh sách cần chép phạt',
  },
  {
    id: 'monthly_student_summary',
    order: 8,
    title: 'Tổng Kết Tháng Từng Học Sinh',
    shortTitle: 'Tổng kết tháng HS',
    subtitle: 'Bảng điểm, thứ hạng và chi tiết từng tuần trong tháng của mỗi học sinh',
  },
];

const CHANNEL_NAME = 'quanlyndd_presentation_extend_v1';
const STORAGE_KEY = 'quanlyndd_presentation_state_v1';
const HEARTBEAT_STORAGE_KEY = 'quanlyndd_presentation_stage_heartbeat_v1';

export type PresentationSyncMessage =
  | { type: 'STATE_UPDATE'; payload: PresentationState; senderId: string }
  | { type: 'STAGE_HELLO'; stageId: string; timestamp: number }
  | { type: 'STAGE_BYE'; stageId: string }
  | { type: 'CONTROL_PING'; senderId: string };

const VALID_SLIDE_IDS = new Set<PresentationSlideId>(
  PRESENTATION_SLIDES.map((s) => s.id)
);

export function createDefaultPresentationState(
  classId = '8A1',
  week?: number,
  customStartDateStr?: string
): PresentationState {
  const resolvedWeek = week ?? detectCurrentAcademicWeek(new Date(), customStartDateStr);
  const month = detectAcademicMonthFromWeek(resolvedWeek, customStartDateStr).month;
  return {
    slide: 'group_1',
    classId,
    week: resolvedWeek,
    month,
    stageTheme: 'dark',
    fontScale: 'large',
    blackout: false,
    blackoutMessage: 'Tạm dừng trình chiếu — Giáo viên đang trao đổi trực tiếp với lớp',
    podiumRevealStep: 4,
    monthlyGroupRevealStep: 4,
    topStudentsCount: 5,
    maskPenaltyNames: false,
    spotlightStudentId: null,
    monthlyStudentGroupFilter: 'all',
    monthlyStudentSort: 'rank',
    monthlyStudentPage: 1,
    updatedAt: Date.now(),
  };
}

export function readStoredPresentationState(
  fallbackClassId = '8A1',
  fallbackWeek?: number,
  customStartDateStr?: string
): PresentationState {
  const defaults = createDefaultPresentationState(
    fallbackClassId,
    fallbackWeek,
    customStartDateStr
  );
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PresentationState>;
    const safeSlide =
      parsed.slide && VALID_SLIDE_IDS.has(parsed.slide) ? parsed.slide : defaults.slide;
    const safeGroupFilter: MonthlyStudentGroupFilter =
      parsed.monthlyStudentGroupFilter === 'all' ||
      parsed.monthlyStudentGroupFilter === 1 ||
      parsed.monthlyStudentGroupFilter === 2 ||
      parsed.monthlyStudentGroupFilter === 3 ||
      parsed.monthlyStudentGroupFilter === 4
        ? parsed.monthlyStudentGroupFilter
        : defaults.monthlyStudentGroupFilter;
    const safeSort: MonthlyStudentSortMode =
      parsed.monthlyStudentSort === 'rank' ||
      parsed.monthlyStudentSort === 'name' ||
      parsed.monthlyStudentSort === 'plus' ||
      parsed.monthlyStudentSort === 'minus'
        ? parsed.monthlyStudentSort
        : defaults.monthlyStudentSort;
    const safePage =
      typeof parsed.monthlyStudentPage === 'number' && parsed.monthlyStudentPage >= 1
        ? Math.floor(parsed.monthlyStudentPage)
        : defaults.monthlyStudentPage;
    const safeMonthlyGroupRevealStep =
      typeof parsed.monthlyGroupRevealStep === 'number' &&
      parsed.monthlyGroupRevealStep >= 0 &&
      parsed.monthlyGroupRevealStep <= 4
        ? Math.floor(parsed.monthlyGroupRevealStep)
        : defaults.monthlyGroupRevealStep;
    return {
      ...defaults,
      ...parsed,
      slide: safeSlide,
      monthlyStudentGroupFilter: safeGroupFilter,
      monthlyStudentSort: safeSort,
      monthlyStudentPage: safePage,
      monthlyGroupRevealStep: safeMonthlyGroupRevealStep,
    };
  } catch {
    return defaults;
  }
}

export function persistPresentationState(state: PresentationState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function createPresentationChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  try {
    return new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return null;
  }
}

export function getPresentationStorageKey(): string {
  return STORAGE_KEY;
}

export function getPresentationHeartbeatKey(): string {
  return HEARTBEAT_STORAGE_KEY;
}

export function getProjectorStageUrl(): string {
  if (typeof window === 'undefined') return TAB_PATHS.presentation_stage;
  return `${window.location.origin}${TAB_PATHS.presentation_stage}`;
}

export function getPresenterControlUrl(): string {
  if (typeof window === 'undefined') return TAB_PATHS.presentation_control;
  return `${window.location.origin}${TAB_PATHS.presentation_control}`;
}
