import { PointRecord, SchoolClass, SchoolSystemConfig, Student, UserAccount } from '../types.ts';

export const MASK_SCORE = '***';
export const MASK_RANK = '?';
export const MASK_STT = '—';
export const MASK_STUDENT_NAME = 'Học sinh';
export const MASK_ROLE = '';

export function isGlobalRankingHidden(
  systemConfig?: SchoolSystemConfig | null,
  isTeacherOrAdmin: boolean = false
): boolean {
  return Boolean(systemConfig?.hideRankingScores && !isTeacherOrAdmin);
}

export function getHiddenWeeksSet(
  selectedClass?: SchoolClass | null,
  isTeacherOrAdmin: boolean = false
): Set<number> {
  if (isTeacherOrAdmin || !selectedClass?.hiddenWeeks2_1?.length) {
    return new Set<number>();
  }
  return new Set<number>(selectedClass.hiddenWeeks2_1);
}

export function isWeekHiddenForUser(
  week: number,
  selectedClass?: SchoolClass | null,
  isTeacherOrAdmin: boolean = false
): boolean {
  if (isTeacherOrAdmin) return false;
  return Boolean(selectedClass?.hiddenWeeks2_1?.includes(week));
}

export function isMonthHidden2_2ForUser(
  month: number,
  selectedClass?: SchoolClass | null,
  isTeacherOrAdmin: boolean = false
): boolean {
  if (isTeacherOrAdmin) return false;
  return Boolean(selectedClass?.hiddenMonths2_2?.includes(month));
}

export function isMonthHidden2_3_2ForUser(
  month: number,
  selectedClass?: SchoolClass | null,
  isTeacherOrAdmin: boolean = false
): boolean {
  if (isTeacherOrAdmin) return false;
  return Boolean(selectedClass?.hiddenMonths2_3_2?.includes(month));
}

export function filterVisibleRecordsForUser(
  records: PointRecord[],
  selectedClass?: SchoolClass | null,
  systemConfig?: SchoolSystemConfig | null,
  isTeacherOrAdmin: boolean = false
): PointRecord[] {
  if (isTeacherOrAdmin) return records;
  if (systemConfig?.hideRankingScores) return [];
  const hiddenWeeks = getHiddenWeeksSet(selectedClass, false);
  if (hiddenWeeks.size === 0) return records;
  return records.filter((r) => !hiddenWeeks.has(r.week));
}

export function isMyChildStudent(
  student?: Pick<Student, 'id' | 'name'> | null,
  currentUser?: Pick<UserAccount, 'role' | 'studentId' | 'studentName'> | null
): boolean {
  if (!currentUser || currentUser.role !== 'phhs' || !student) return false;
  if (currentUser.studentId && student.id === currentUser.studentId) return true;
  if (
    currentUser.studentName &&
    student.name?.trim().toLowerCase() === currentUser.studentName.trim().toLowerCase()
  ) {
    return true;
  }
  return false;
}

export function sanitizeMaskedStudentText(
  text?: string | null,
  studentName?: string | null
): string {
  const raw = text || '';
  const cleanName = (studentName || '').trim();
  if (!raw || !cleanName) return raw;
  const escaped = cleanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu');
  return raw.replace(rx, MASK_STUDENT_NAME);
}

export interface StudentMaskingEntry {
  alias: string;
  realName: string;
  normalizedRealName: string;
}

export interface StudentNameMaskingMap {
  realToAlias: Map<string, string>;
  aliasToReal: Map<string, string>;
  entries: StudentMaskingEntry[];
}

function normalizeForMaskMatch(input: string): string {
  return input
    .normalize('NFC')
    .split('')
    .map((ch) =>
      ch
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'd')
        .toLowerCase()
    )
    .join('');
}

function isWordCharForMask(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[\p{L}\p{N}]/u.test(ch);
}

const IGNORED_MASK_NAMES = new Set([
  '',
  'hoc sinh',
  'con',
  'an danh',
  'khach',
  'nha minh',
  'phu huynh',
  'phu huynh hoc sinh',
]);

export function formatStudentPseudonym(index: number): string {
  const num = index + 1;
  return `HS${num < 10 ? `0${num}` : String(num)}`;
}

/**
 * Tạo bảng ánh xạ hai chiều giữa tên thật học sinh và mã giả ẩn danh (ví dụ: "HS01", "HS02", ...).
 */
export function createStudentMaskingMap(
  students: Array<Pick<Student, 'id' | 'name' | 'stt'>> = [],
  extraNames: Array<string | null | undefined> = [],
  existingAliases?: Record<string, string>
): StudentNameMaskingMap {
  const realToAlias = new Map<string, string>();
  const aliasToReal = new Map<string, string>();
  const usedAliases = new Set<string>();

  if (existingAliases) {
    for (const [alias, realName] of Object.entries(existingAliases)) {
      const cleanAlias = alias.trim().toUpperCase();
      const cleanReal = realName.trim();
      if (!cleanAlias || !cleanReal) continue;
      realToAlias.set(cleanReal.toLowerCase(), cleanAlias);
      aliasToReal.set(cleanAlias, cleanReal);
      usedAliases.add(cleanAlias);
    }
  }

  // Sắp xếp danh sách học sinh ổn định theo STT rồi theo tên để mã giả nhất quán
  const orderedStudents = [...students].sort((a, b) => {
    const sttA = typeof a.stt === 'number' ? a.stt : Number.MAX_SAFE_INTEGER;
    const sttB = typeof b.stt === 'number' ? b.stt : Number.MAX_SAFE_INTEGER;
    if (sttA !== sttB) return sttA - sttB;
    return (a.name || '').localeCompare(b.name || '', 'vi');
  });

  const orderedNames: string[] = [];
  const seenLower = new Set<string>();

  const pushCandidate = (raw?: string | null) => {
    const clean = (raw || '').trim().replace(/\s+/g, ' ');
    if (!clean) return;
    if (/^HS\d{2,}$/i.test(clean)) return;
    const norm = normalizeForMaskMatch(clean).trim();
    if (IGNORED_MASK_NAMES.has(norm) || clean.length < 2) return;
    const lowerKey = clean.toLowerCase();
    if (!seenLower.has(lowerKey)) {
      seenLower.add(lowerKey);
      orderedNames.push(clean);
    }
  };

  for (const s of orderedStudents) {
    pushCandidate(s?.name);
  }
  for (const extra of extraNames) {
    pushCandidate(extra);
  }

  let nextIdx = 0;
  const allocateNextAlias = (): string => {
    while (true) {
      const candidate = formatStudentPseudonym(nextIdx);
      nextIdx += 1;
      if (!usedAliases.has(candidate)) {
        usedAliases.add(candidate);
        return candidate;
      }
    }
  };

  for (const realName of orderedNames) {
    const lowerKey = realName.toLowerCase();
    if (realToAlias.has(lowerKey)) continue;
    const alias = allocateNextAlias();
    realToAlias.set(lowerKey, alias);
    aliasToReal.set(alias, realName);
  }

  const entries: StudentMaskingEntry[] = Array.from(aliasToReal.entries())
    .map(([alias, realName]) => ({
      alias,
      realName,
      normalizedRealName: normalizeForMaskMatch(realName),
    }))
    // Thay tên dài trước tên ngắn để tránh thay thế lồng nhau
    .sort((a, b) => b.realName.length - a.realName.length);

  return { realToAlias, aliasToReal, entries };
}

/**
 * Thay thế toàn bộ tên thật học sinh trong chuỗi văn bản bằng mã giả (HS01, HS02, ...) trước khi gửi API.
 */
export function maskTextWithStudentAliases(
  text: string,
  mapping: StudentNameMaskingMap
): string {
  if (!text || mapping.entries.length === 0) return text;

  const nfcText = text.normalize('NFC');
  let result = nfcText;

  for (const entry of mapping.entries) {
    const targetNorm = entry.normalizedRealName;
    if (!targetNorm) continue;

    // Xây dựng chuỗi đã chuẩn hóa từng ký tự để đối chiếu chỉ số chính xác trên nfcText
    const chars = Array.from(result);
    const normChars = chars.map((ch) => normalizeForMaskMatch(ch));
    const fullNorm = normChars.join('');

    // Chỉ áp dụng fast-path khi độ dài ký tự 1-1 khớp nhau (chuẩn NFC)
    if (fullNorm.length === chars.length) {
      let searchFrom = 0;
      const replacements: Array<{ start: number; end: number }> = [];

      while (searchFrom <= fullNorm.length - targetNorm.length) {
        const idx = fullNorm.indexOf(targetNorm, searchFrom);
        if (idx === -1) break;
        const endIdx = idx + targetNorm.length;
        const prevChar = idx > 0 ? chars[idx - 1] : undefined;
        const nextChar = endIdx < chars.length ? chars[endIdx] : undefined;

        if (!isWordCharForMask(prevChar) && !isWordCharForMask(nextChar)) {
          replacements.push({ start: idx, end: endIdx });
          searchFrom = endIdx;
        } else {
          searchFrom = idx + 1;
        }
      }

      if (replacements.length > 0) {
        let rebuilt = '';
        let cursor = 0;
        for (const rep of replacements) {
          rebuilt += chars.slice(cursor, rep.start).join('') + entry.alias;
          cursor = rep.end;
        }
        rebuilt += chars.slice(cursor).join('');
        result = rebuilt;
      }
    } else {
      // Fallback regex nếu chuỗi có ký tự tổ hợp NFD đặc biệt
      const escaped = entry.realName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu');
      result = result.replace(rx, entry.alias);
    }
  }

  return result;
}

const SKIP_MASK_OBJECT_KEYS = new Set(['id', 'studentId', 'classId', 'role', 'type', 'category']);

/**
 * Ẩn danh đệ quy toàn bộ dữ liệu object/array (tên học sinh -> mã giả HS01, HS02...) trước khi gọi API.
 */
export function maskPayloadWithStudentAliases<T>(
  payload: T,
  mapping: StudentNameMaskingMap
): T {
  if (payload === null || payload === undefined || mapping.entries.length === 0) {
    return payload;
  }

  if (typeof payload === 'string') {
    return maskTextWithStudentAliases(payload, mapping) as unknown as T;
  }

  if (Array.isArray(payload)) {
    return payload.map((item) => maskPayloadWithStudentAliases(item, mapping)) as unknown as T;
  }

  if (typeof payload === 'object') {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(payload as Record<string, any>)) {
      if (SKIP_MASK_OBJECT_KEYS.has(key)) {
        out[key] = value;
      } else if (key === 'username' && typeof value === 'string') {
        // Nếu username chứa tên học sinh dạng PascalCase (PHHS), thay bằng mã ẩn danh an toàn
        const rawRole = (payload as Record<string, any>).role;
        const linkedName = (payload as Record<string, any>).studentName;
        if (rawRole === 'phhs' && typeof linkedName === 'string') {
          const alias = mapping.realToAlias.get(linkedName.trim().toLowerCase());
          out[key] = alias ? `PHHS_${alias}` : value;
        } else {
          out[key] = value;
        }
      } else {
        out[key] = maskPayloadWithStudentAliases(value, mapping);
      }
    }
    return out as T;
  }

  return payload;
}

/**
 * Đổi ngược mã giả (ví dụ "HS01", "HS02") về lại tên thật của học sinh khi API trả kết quả.
 */
export function unmaskTextWithStudentAliases(
  text: string,
  mapping: StudentNameMaskingMap
): string {
  if (!text || mapping.aliasToReal.size === 0) return text;
  return text.replace(/(?<![\p{L}\p{N}])(HS\d{2,})(?![\p{L}\p{N}])/giu, (match) => {
    const realName = mapping.aliasToReal.get(match.toUpperCase());
    return realName || match;
  });
}

/**
 * Hàm tiện ích trọn gói: ẩn danh tên thật thành mã giả trước khi gọi API.
 */
export function maskStudentDataForApi<T>(
  payload: T,
  students: Array<Pick<Student, 'id' | 'name' | 'stt'>> = [],
  extraNames: Array<string | null | undefined> = []
): { maskedPayload: T; mapping: StudentNameMaskingMap } {
  const mapping = createStudentMaskingMap(students, extraNames);
  return {
    maskedPayload: maskPayloadWithStudentAliases(payload, mapping),
    mapping,
  };
}

/**
 * Hàm tiện ích trọn gói: đổi ngược mã giả về tên thật khi nhận kết quả từ API.
 */
export function unmaskStudentDataFromApi(
  responseText: string,
  mapping: StudentNameMaskingMap
): string {
  return unmaskTextWithStudentAliases(responseText, mapping);
}

