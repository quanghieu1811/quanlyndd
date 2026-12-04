import { PointRecord, Student } from '../types.ts';
import {
  AcademicMonthInfo,
  detectAcademicMonthFromWeek,
  getAcademicMonths,
} from './academicWeeks.ts';
import { sortStudentsByABC } from './vietnameseSorting.ts';

export interface MonthlyStudentWeekBreakdown {
  week: number;
  plus: number;
  minus: number;
  net: number;
  hasStarted: boolean;
}

export interface MonthlyStudentStatRow {
  student: Student;
  plus: number;
  minus: number;
  targetBaseScore: number;
  netScore: number;
  classRank: number;
  groupRank: number;
  previousMonthRank?: number;
  rankDelta?: number;
  weeklyBreakdown: MonthlyStudentWeekBreakdown[];
  records: PointRecord[];
}

export interface MonthlyStudentSummaryResult {
  monthInfo: AcademicMonthInfo;
  prevMonthInfo: AcademicMonthInfo | null;
  avgMonthScore: number;
  rows: MonthlyStudentStatRow[];
}

export function computeMonthlyStudentSummaries(
  students: Student[],
  records: PointRecord[],
  month: number,
  referenceWeek: number,
  classBaseScore = 100,
  customStartDateStr?: string
): MonthlyStudentSummaryResult {
  const academicMonths = getAcademicMonths(customStartDateStr);
  const monthIdx = academicMonths.findIndex((m) => m.month === month);
  const monthInfo =
    monthIdx >= 0
      ? academicMonths[monthIdx]
      : detectAcademicMonthFromWeek(referenceWeek, customStartDateStr);
  const resolvedIdx = academicMonths.findIndex((m) => m.month === monthInfo.month);
  const prevMonthInfo = resolvedIdx > 0 ? academicMonths[resolvedIdx - 1] : null;

  const weeksWithRecords = new Set<number>(records.map((r) => r.week));
  const targetWeeks = monthInfo.weeks;

  // Previous month ranking map for progress delta
  const prevRankMap: Record<string, number> = {};
  if (prevMonthInfo && prevMonthInfo.weeks.some((w) => w <= referenceWeek || weeksWithRecords.has(w))) {
    const prevWeeks = prevMonthInfo.weeks;
    const prevScores = sortStudentsByABC(students).map((stu) => {
      const base = stu.baseScore ?? classBaseScore;
      const activePrevWeeks = prevWeeks.filter(
        (w) => (w <= referenceWeek || weeksWithRecords.has(w)) && w >= (stu.startWeek || 1)
      );
      const stuRecs = records.filter(
        (r) =>
          (r.studentId === stu.id || r.studentName === stu.name) &&
          activePrevWeeks.includes(r.week)
      );
      const plus = stuRecs
        .filter((r) => r.type === 'plus')
        .reduce((s, r) => s + r.points, 0);
      const minus = stuRecs
        .filter((r) => r.type === 'minus')
        .reduce((s, r) => s + r.points, 0);
      const net = base * activePrevWeeks.length + plus - minus;
      return { studentId: stu.id, net, plus, minus };
    });

    prevScores.sort((a, b) => b.net - a.net || b.plus - a.plus || a.minus - b.minus);
    prevScores.forEach((item) => {
      prevRankMap[item.studentId] =
        prevScores.findIndex(
          (x) => x.net === item.net && x.plus === item.plus && x.minus === item.minus
        ) + 1;
    });
  }

  // Current month student stats
  const orderedStudents = sortStudentsByABC(students);
  const rawRows = orderedStudents.map((stu) => {
    const base = stu.baseScore ?? classBaseScore;
    const activeWeeks = targetWeeks.filter(
      (w) => (w <= referenceWeek || weeksWithRecords.has(w)) && w >= (stu.startWeek || 1)
    );
    const activeWeekSet = new Set(activeWeeks);

    const stuMonthRecords = records
      .filter(
        (r) =>
          (r.studentId === stu.id || r.studentName === stu.name) &&
          activeWeekSet.has(r.week)
      )
      .sort((a, b) => b.week - a.week || (b.createdAt || '').localeCompare(a.createdAt || ''));

    const plus = stuMonthRecords
      .filter((r) => r.type === 'plus')
      .reduce((s, r) => s + r.points, 0);
    const minus = stuMonthRecords
      .filter((r) => r.type === 'minus')
      .reduce((s, r) => s + r.points, 0);

    const targetBaseScore = base * activeWeeks.length;
    const netScore = targetBaseScore + plus - minus;

    const weeklyBreakdown: MonthlyStudentWeekBreakdown[] = targetWeeks.map((w) => {
      const hasStarted = activeWeekSet.has(w);
      if (!hasStarted) {
        return { week: w, plus: 0, minus: 0, net: 0, hasStarted: false };
      }
      const wRecs = stuMonthRecords.filter((r) => r.week === w);
      const wPlus = wRecs
        .filter((r) => r.type === 'plus')
        .reduce((s, r) => s + r.points, 0);
      const wMinus = wRecs
        .filter((r) => r.type === 'minus')
        .reduce((s, r) => s + r.points, 0);
      return {
        week: w,
        plus: wPlus,
        minus: wMinus,
        net: base + wPlus - wMinus,
        hasStarted: true,
      };
    });

    return {
      student: stu,
      plus,
      minus,
      targetBaseScore,
      netScore,
      weeklyBreakdown,
      records: stuMonthRecords,
    };
  });

  // Sort by netScore desc, plus desc, minus asc
  const rankedSorted = [...rawRows].sort(
    (a, b) => b.netScore - a.netScore || b.plus - a.plus || a.minus - b.minus
  );

  const hasAnyActiveWeeks = rawRows.some((r) => r.weeklyBreakdown.some((w) => w.hasStarted));

  const rows: MonthlyStudentStatRow[] = rankedSorted.map((item) => {
    const classRank =
      rankedSorted.findIndex(
        (x) =>
          x.netScore === item.netScore &&
          x.plus === item.plus &&
          x.minus === item.minus
      ) + 1;

    const sameGroup = rankedSorted.filter((x) => x.student.group === item.student.group);
    const groupRank =
      sameGroup.findIndex(
        (x) =>
          x.netScore === item.netScore &&
          x.plus === item.plus &&
          x.minus === item.minus
      ) + 1;

    const prevRank = hasAnyActiveWeeks ? prevRankMap[item.student.id] : undefined;
    const rankDelta = prevRank !== undefined ? prevRank - classRank : undefined;

    return {
      ...item,
      classRank,
      groupRank,
      previousMonthRank: prevRank,
      rankDelta,
    };
  });

  const avgMonthScore =
    rows.length > 0
      ? Number((rows.reduce((sum, r) => sum + r.netScore, 0) / rows.length).toFixed(1))
      : 0;

  return {
    monthInfo,
    prevMonthInfo,
    avgMonthScore,
    rows,
  };
}
