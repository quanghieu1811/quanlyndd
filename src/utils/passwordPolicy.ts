/**
 * Shared Password Strength & Commonality Policy
 * Used identically on both Frontend UI and Backend API to detect
 * overly simple, predictable, or common/default passwords.
 */

export interface PasswordPolicyContext {
  username?: string;
  displayName?: string;
  studentName?: string;
}

export interface PasswordChecks {
  minLength: boolean;
  maxLength: boolean;
  noWhitespace: boolean;
  hasDiversity: boolean;
  notCommon: boolean;
  noSimplePattern: boolean;
  noPersonalInfo: boolean;
}

export interface PasswordStrengthResult {
  isValid: boolean;
  isTooSimpleOrCommon: boolean;
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  reasons: string[];
  primaryReason: string;
  checks: PasswordChecks;
}

export const SYSTEM_LEGACY_DEFAULT_PASSWORDS = [
  '12345678',
  'H9#kQ2!p',
  'M8@vT4$b',
  'B7!xR9#w',
  'K3$yN6*d',
  'H5*zP1!e',
  'L2#mF8@s',
  'T6&aW3#c',
  'N4!jV7$u',
];

const COMMON_EXACT_PASSWORDS = new Set<string>([
  ...SYSTEM_LEGACY_DEFAULT_PASSWORDS.map((p) => p.toLowerCase()),
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '01234567',
  '012345678',
  '0123456789',
  '987654321',
  '87654321',
  '76543210',
  '000000',
  '00000000',
  '111111',
  '11111111',
  '22222222',
  '33333333',
  '44444444',
  '55555555',
  '66666666',
  '77777777',
  '88888888',
  '99999999',
  '123123',
  '123123123',
  '11223344',
  '12121212',
  '12341234',
  '66668888',
  '88886666',
  '135792468',
  '246813579',
  'password',
  'password1',
  'password123',
  'password@123',
  'pass1234',
  'pass@123',
  'p@ssword',
  'p@ssw0rd',
  'qwerty',
  'qwerty123',
  'qwertyui',
  'qwertyuiop',
  'asdfgh',
  'asdfghjk',
  'asdfghjkl',
  'zxcvbn',
  'zxcvbnm',
  '1q2w3e4r',
  '1q2w3e4r5t',
  '1qaz2wsx',
  'qazwsxedc',
  'abc123',
  'abc12345',
  'abcd1234',
  'abcdef',
  'abcdefgh',
  'abcdef123',
  'iloveyou',
  'welcome',
  'welcome1',
  'welcome123',
  'monkey',
  'dragon',
  'sunshine',
  'princess',
  'football',
  'letmein',
  'master',
  'shadow',
  'superman',
  'trustno1',
  'changeme',
  'default',
  'admin',
  'admin123',
  'admin1234',
  'admin@123',
  'administrator',
  'root',
  'root1234',
  'guest',
  'guest123',
  'test',
  'test1234',
  'user',
  'user1234',
  'login',
  'matkhau',
  'matkhau1',
  'matkhau123',
  'matkhau@123',
  'khongco',
  'khongbiet',
  'khongnho',
  'anhyeuem',
  'emyeuanh',
  'yeuem123',
  'vietnam',
  'vietnam123',
  'hanoi123',
  'bacninh',
  'bacninh123',
  'nguyendangdao',
  'thcsnguyendangdao',
  'hocsinh',
  'hocsinh123',
  'phuhuynh',
  'phuhuynh123',
  'phhs1234',
  'giaovien',
  'giaovien123',
  'gvcn1234',
  'gvcn@123',
  'loptruong',
  'loptruong123',
  'loppho',
  'loppho123',
  'totruong',
  'totruong123',
  '8a1',
  '8a112345',
  'lop8a1',
  '123456a',
  '123456a@',
  'a1234567',
  'a12345678',
  'aa123456',
  'ab123456',
  'qwer1234',
  'asdf1234',
  'zxcv1234',
]);

const COMMON_ROOT_WORDS = [
  '123456',
  '12345678',
  '123456789',
  'password',
  'qwerty',
  'asdfgh',
  'zxcvbn',
  'admin',
  'matkhau',
  'nguyendangdao',
  'hocsinh',
  'phuhuynh',
  'giaovien',
  'loptruong',
  'loppho',
  'totruong',
  'vietnam',
  'bacninh',
  'welcome',
  'changeme',
  'iloveyou',
  'abcd1234',
  'abc12345',
];

const KEYBOARD_ROWS = [
  '1234567890',
  '0987654321',
  'qwertyuiop',
  'poiuytrewq',
  'asdfghjkl',
  'lkjhgfdsa',
  'zxcvbnm',
  'mnbvcxz',
  'abcdefghijklmnopqrstuvwxyz',
  'zyxwvutsrqponmlkjihgfedcba',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p',
  'qazwsxedcrfvtgbyhnujmikolp',
];

const IGNORED_NAME_TOKENS = new Set([
  'phhs',
  'lop',
  'hoc',
  'sinh',
  'giao',
  'vien',
  'phu',
  'huynh',
  'thcs',
  'admin',
  'gvcn',
  'truong',
  'pho',
  'pho',
  'nhiem',
  'chu',
  'cntt',
  'quan',
  'tri',
]);

export function normalizeTextForPolicy(input: string): string {
  return String(input || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function normalizeLeetspeak(input: string): string {
  return input
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[0]/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/[3]/g, 'e')
    .replace(/[$5]/g, 's')
    .replace(/[7]/g, 't')
    .replace(/[^a-z0-9]/g, '');
}

function hasSequentialOrKeyboardRun(password: string, minRunLength = 4): boolean {
  const lower = password.toLowerCase();
  for (const row of KEYBOARD_ROWS) {
    for (let i = 0; i <= row.length - minRunLength; i++) {
      const seq = row.slice(i, i + minRunLength);
      if (lower.includes(seq)) {
        return true;
      }
    }
  }
  return false;
}

function hasRepeatedCharacterPattern(password: string): boolean {
  if (!password) return true;
  const uniqueChars = new Set(password.split(''));
  if (uniqueChars.size <= 2) return true;
  if (password.length >= 8 && uniqueChars.size <= 3 && /^(.)\1+|(.{1,3})\2{2,}$/.test(password)) {
    return true;
  }
  // 4 identical characters in a row (e.g. aaaa, 1111)
  if (/(.)\1{3,}/.test(password)) return true;
  // Repeating short chunk covering entire password (e.g. abab12abab12, 123123123)
  if (/^(.{1,4})\1+$/.test(password)) return true;
  return false;
}

function matchesCommonPassword(password: string): boolean {
  const lower = password.toLowerCase();
  if (COMMON_EXACT_PASSWORDS.has(lower)) return true;

  // Strip punctuation / trailing digits/symbols e.g., "Password123!", "Admin@2026", "12345678!"
  const alphaNumOnly = lower.replace(/[^a-z0-9]/g, '');
  if (COMMON_EXACT_PASSWORDS.has(alphaNumOnly)) return true;

  const strippedRoot = alphaNumOnly.replace(/(?:1234?5?6?7?8?9?0?|202[0-9]|201[0-9]|[!@#$%^&*]+)$/g, '');
  if (strippedRoot.length >= 4 && COMMON_ROOT_WORDS.includes(strippedRoot)) return true;

  for (const root of COMMON_ROOT_WORDS) {
    if (alphaNumOnly === root) return true;
    if (
      root.length >= 5 &&
      alphaNumOnly.startsWith(root) &&
      alphaNumOnly.length - root.length <= 4 &&
      /^[0-9]*$/.test(alphaNumOnly.slice(root.length))
    ) {
      return true;
    }
  }

  // Check leetspeak equivalents like "P@ssw0rd!", "Adm1n@123"
  const leetNormalized = normalizeLeetspeak(password).replace(/[0-9]+$/g, '');
  if (
    leetNormalized.length >= 5 &&
    ['password', 'admin', 'qwerty', 'matkhau', 'welcome', 'nguyendangdao', 'hocsinh'].includes(
      leetNormalized
    )
  ) {
    return true;
  }

  return false;
}

function containsPersonalOrAccountInfo(password: string, context?: PasswordPolicyContext): boolean {
  if (!context) return false;
  const normalizedPass = normalizeTextForPolicy(password).replace(/[^a-z0-9]/g, '');
  if (!normalizedPass) return false;

  const username = normalizeTextForPolicy(context.username || '').replace(/[^a-z0-9]/g, '');
  if (username.length >= 3 && normalizedPass.includes(username)) {
    return true;
  }

  const nameSources = [context.studentName || '', context.displayName || ''];
  for (const src of nameSources) {
    const clean = normalizeTextForPolicy(src);
    if (!clean) continue;
    const compact = clean.replace(/[^a-z0-9]/g, '');
    if (compact.length >= 5 && normalizedPass.includes(compact)) {
      return true;
    }
    const tokens = clean
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4 && !IGNORED_NAME_TOKENS.has(t));
    // Reject if password contains >= 2 personal name tokens together or 1 long token >= 5 chars + mostly digits
    for (const token of tokens) {
      if (token.length >= 5 && normalizedPass.includes(token)) {
        const remainder = normalizedPass.replace(token, '');
        if (remainder.length <= 4 || /^[0-9]+$/.test(remainder)) {
          return true;
        }
      }
    }
  }

  return false;
}

export function evaluatePasswordStrength(
  rawPassword: string,
  context?: PasswordPolicyContext
): PasswordStrengthResult {
  const password = typeof rawPassword === 'string' ? rawPassword : '';
  const trimmed = password.trim();

  const minLength = trimmed.length >= 8;
  const maxLength = password.length <= 128;
  const noWhitespace = trimmed.length > 0 && !/\s/.test(password);

  const hasLower = /[a-z]/.test(trimmed);
  const hasUpper = /[A-Z]/.test(trimmed);
  const hasDigit = /[0-9]/.test(trimmed);
  const hasSpecial = /[^a-zA-Z0-9\s]/.test(trimmed);
  const classCount = [hasLower, hasUpper, hasDigit, hasSpecial].filter(Boolean).length;

  // Require at least 3 character classes for 8-11 chars, or at least 2 classes for >= 12 chars
  const hasDiversity = classCount >= 3 || (trimmed.length >= 12 && classCount >= 2);
  const notCommon = !matchesCommonPassword(trimmed);
  const noSimplePattern =
    trimmed.length >= 4 &&
    !hasRepeatedCharacterPattern(trimmed) &&
    !hasSequentialOrKeyboardRun(trimmed, 4);
  const noPersonalInfo = !containsPersonalOrAccountInfo(trimmed, context);

  const checks: PasswordChecks = {
    minLength,
    maxLength,
    noWhitespace,
    hasDiversity,
    notCommon,
    noSimplePattern,
    noPersonalInfo,
  };

  const reasons: string[] = [];
  if (!noWhitespace) {
    reasons.push('Mật khẩu không được để trống hoặc chứa khoảng trắng.');
  }
  if (!minLength) {
    reasons.push('Mật khẩu phải có ít nhất 8 ký tự.');
  }
  if (!maxLength) {
    reasons.push('Mật khẩu không được vượt quá 128 ký tự.');
  }
  if (!notCommon) {
    reasons.push('Mật khẩu quá phổ biến hoặc trùng với mật khẩu mặc định dễ bị đoán.');
  }
  if (!noSimplePattern && minLength) {
    reasons.push('Mật khẩu chứa chuỗi ký tự lặp lại hoặc dãy liên tiếp quá đơn giản (ví dụ: 1234, abcd, qwerty, 1111...).');
  }
  if (!noPersonalInfo) {
    reasons.push('Mật khẩu không được trùng hoặc chứa tên đăng nhập / tên tài khoản.');
  }
  if (!hasDiversity) {
    reasons.push('Mật khẩu cần kết hợp ít nhất 3 loại ký tự: chữ hoa, chữ thường, chữ số và ký tự đặc biệt.');
  }

  const isValid =
    minLength &&
    maxLength &&
    noWhitespace &&
    hasDiversity &&
    notCommon &&
    noSimplePattern &&
    noPersonalInfo;

  let score: 0 | 1 | 2 | 3 | 4 = 0;
  if (!minLength || !notCommon || !noWhitespace || !maxLength) {
    score = 0;
  } else if (!isValid) {
    score = 1;
  } else if (trimmed.length >= 12 && classCount >= 4) {
    score = 4;
  } else if ((trimmed.length >= 10 && classCount >= 3) || classCount >= 4) {
    score = 3;
  } else {
    score = 2;
  }

  const labels: Record<0 | 1 | 2 | 3 | 4, string> = {
    0: 'Rất yếu',
    1: 'Yếu (Chưa đạt chuẩn)',
    2: 'Đạt chuẩn bảo mật',
    3: 'Mạnh',
    4: 'Rất mạnh',
  };

  return {
    isValid,
    isTooSimpleOrCommon: !isValid,
    score,
    label: labels[score],
    reasons,
    primaryReason: reasons[0] || '',
    checks,
  };
}

export function generateStrongPassword(length = 12): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '@#$%&*!?';
  const all = upper + lower + digits + special;

  const getRand = (max: number): number => {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] % max;
    }
    return Math.floor(Math.random() * max);
  };

  for (let attempt = 0; attempt < 10; attempt++) {
    const chars = [
      upper[getRand(upper.length)],
      lower[getRand(lower.length)],
      digits[getRand(digits.length)],
      special[getRand(special.length)],
    ];
    for (let i = chars.length; i < Math.max(10, length); i++) {
      chars.push(all[getRand(all.length)]);
    }
    // Fisher-Yates shuffle
    for (let i = chars.length - 1; i > 0; i--) {
      const j = getRand(i + 1);
      const tmp = chars[i];
      chars[i] = chars[j];
      chars[j] = tmp;
    }
    const candidate = chars.join('');
    if (evaluatePasswordStrength(candidate).isValid) {
      return candidate;
    }
  }
  return 'Ndd@2026#Km9x';
}
