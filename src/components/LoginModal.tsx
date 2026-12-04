import React, { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { UserAccount } from '../types.ts';
import firebaseConfigData from '../../firebase-applet-config.json';
import {
  Lock,
  User,
  AlertCircle,
  Shield,
  KeyRound,
  X,
  Eye,
  CheckCircle2,
  Mail,
  Search,
  Link2,
  ArrowLeft,
  Copy,
  Check,
  ExternalLink,
  Globe,
  Clock,
} from 'lucide-react';

interface LoginModalProps {
  isOpen: boolean;
  onClose?: () => void;
  promptMessage?: string | null;
  selectedClassId?: string;
}

const ROLE_LABELS: Record<string, string> = {
  admin: 'Quản trị viên (Admin)',
  gvcn: 'GVCN',
  loptruong: 'Lớp trưởng',
  loppho: 'Lớp phó',
  to1: 'Tổ trưởng Tổ 1',
  to2: 'Tổ trưởng Tổ 2',
  to3: 'Tổ trưởng Tổ 3',
  to4: 'Tổ trưởng Tổ 4',
  phhs: 'Phụ huynh HS',
};

export const LoginModal: React.FC<LoginModalProps> = ({
  isOpen,
  onClose,
  promptMessage,
  selectedClassId,
}) => {
  const {
    accounts,
    pendingGoogleUser,
    idleLogoutNotice,
    clearIdleLogoutNotice,
    login,
    loginWithGoogle,
    linkGoogleToAccount,
    cancelGoogleLinking,
  } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [unauthorizedDomain, setUnauthorizedDomain] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  const firebaseProjectId = firebaseConfigData.projectId || 'sharp-xenops-k8chg';

  // First-time Gmail linking state
  const [classFilter, setClassFilter] = useState<string>(selectedClassId || 'ALL');
  const [accountSearch, setAccountSearch] = useState('');
  const [selectedLinkUsername, setSelectedLinkUsername] = useState('');
  const [linkPassword, setLinkPassword] = useState('');

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockoutSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutSeconds > 0]);

  useEffect(() => {
    if (isOpen) {
      setError(null);
      setUnauthorizedDomain(null);
      setCopiedDomain(false);
      if (selectedClassId) {
        setClassFilter(selectedClassId);
      }
    }
  }, [isOpen, selectedClassId]);

  // Reset link selection, password & errors when pendingGoogleUser changes
  useEffect(() => {
    if (pendingGoogleUser) {
      setError(null);
      setLinkPassword('');
      setSelectedLinkUsername('');
      setAccountSearch('');
    }
  }, [pendingGoogleUser?.uid]);

  const linkableAccounts = useMemo(() => {
    const list: UserAccount[] = [
      {
        username: 'admin',
        displayName: 'Nguyễn Quang Hiếu (Phụ trách CNTT & Admin)',
        role: 'admin',
      },
      ...(accounts || []).filter((acc) => acc && acc.username.toLowerCase() !== 'admin'),
    ];
    const seen = new Set<string>();
    return list.filter((a) => {
      const lower = a.username.toLowerCase();
      if (seen.has(lower)) return false;
      seen.add(lower);
      return true;
    });
  }, [accounts]);

  const availableClasses = useMemo(() => {
    const set = new Set<string>();
    linkableAccounts.forEach((acc) => {
      if (acc.classId) {
        set.add(acc.classId);
      }
    });
    if (set.size === 0) {
      set.add('8A1');
    }
    return Array.from(set).sort();
  }, [linkableAccounts]);

  const filteredLinkAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    const rolePriority = (role: string) => {
      if (role === 'admin') return 0;
      if (role === 'gvcn') return 1;
      if (role === 'loptruong') return 2;
      if (role === 'loppho') return 3;
      if (role.startsWith('to')) return 4;
      return 5;
    };

    return linkableAccounts
      .filter((acc) => {
        const cls = acc.classId || '8A1';
        // Admin accounts are system-wide, so keep Admin visible across any class filter
        if (acc.role !== 'admin' && classFilter !== 'ALL' && cls !== classFilter) return false;
        if (!q) return true;
        return (
          acc.username.toLowerCase().includes(q) ||
          (acc.displayName || '').toLowerCase().includes(q) ||
          (acc.studentName || '').toLowerCase().includes(q) ||
          (ROLE_LABELS[acc.role] || acc.role).toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const pDiff = rolePriority(a.role) - rolePriority(b.role);
        if (pDiff !== 0) return pDiff;
        return (a.displayName || a.username).localeCompare(b.displayName || b.username, 'vi');
      });
  }, [linkableAccounts, classFilter, accountSearch]);

  const selectedAccountObj: UserAccount | undefined = useMemo(
    () => linkableAccounts.find((a) => a.username === selectedLinkUsername),
    [linkableAccounts, selectedLinkUsername]
  );

  if (!isOpen) return null;

  const handleCloseModal = async () => {
    if (pendingGoogleUser) {
      await cancelGoogleLinking();
    }
    clearIdleLogoutNotice();
    if (onClose) onClose();
  };

  const formatCountdownMMSS = (totalSec: number): string => {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockoutSeconds > 0) return;
    setError(null);

    setLoading(true);
    try {
      const res = await login(username.trim(), password);
      if (!res.success) {
        if (res.locked && typeof res.retryAfterSeconds === 'number' && res.retryAfterSeconds > 0) {
          setLockoutSeconds(res.retryAfterSeconds);
        }
        setError(res.message || 'Đăng nhập thất bại.');
      } else {
        setLockoutSeconds(0);
        if (onClose) onClose();
      }
    } catch (err: any) {
      setError(err.message || 'Đã có lỗi xảy ra.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setUnauthorizedDomain(null);
    setGoogleLoading(true);
    try {
      const res = await loginWithGoogle();
      if (res.success) {
        if (onClose) onClose();
      } else if (res.isUnauthorizedDomain) {
        setUnauthorizedDomain(
          res.unauthorizedDomain || (typeof window !== 'undefined' ? window.location.hostname : '')
        );
        setError(res.message || 'Tên miền chưa được thêm vào Authorized Domains.');
      } else if (!res.needsLinking) {
        setError(res.message || 'Đăng nhập Google thất bại.');
      }
    } catch (err: any) {
      if (
        err?.code === 'auth/unauthorized-domain' ||
        String(err?.message || '').includes('auth/unauthorized-domain')
      ) {
        const dom = typeof window !== 'undefined' ? window.location.hostname : '';
        setUnauthorizedDomain(dom);
        setError(`Tên miền hiện tại (${dom}) chưa được thêm vào Authorized Domains của Firebase Authentication.`);
      } else {
        setError(err.message || 'Lỗi khi xác thực Google.');
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleConfirmLinkGoogle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lockoutSeconds > 0) return;
    setError(null);

    if (!selectedLinkUsername) {
      setError('Vui lòng chọn 1 tài khoản trên hệ thống để liên kết.');
      return;
    }
    if (!linkPassword.trim()) {
      setError('Vui lòng nhập mật khẩu của tài khoản được chọn để xác nhận.');
      return;
    }

    setLoading(true);
    try {
      const res = await linkGoogleToAccount(selectedLinkUsername, linkPassword);
      if (!res.success) {
        if (res.locked && typeof res.retryAfterSeconds === 'number' && res.retryAfterSeconds > 0) {
          setLockoutSeconds(res.retryAfterSeconds);
        }
        setError(res.message || 'Không thể liên kết tài khoản Google.');
      } else {
        setLockoutSeconds(0);
        if (onClose) onClose();
      }
    } catch (err: any) {
      setError(err.message || 'Đã có lỗi xảy ra khi liên kết.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs overflow-y-auto">
      <div className="relative w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 p-6 shadow-2xl border border-slate-100 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-150 my-6">
        {onClose && (
          <button
            type="button"
            onClick={handleCloseModal}
            className="absolute right-4 top-4 p-1.5 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
            title="Đóng (Tiếp tục xem ở Chế độ Khách)"
          >
            <X className="w-5 h-5" />
          </button>
        )}

        <div className="text-center mb-5">
          <div className="mx-auto w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-2.5 shadow-xs">
            {pendingGoogleUser ? <Link2 className="w-6 h-6" /> : <Lock className="w-6 h-6" />}
          </div>
          <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100">
            {pendingGoogleUser ? 'Liên kết Gmail với Tài khoản' : 'Đăng nhập Hệ thống Quản lý'}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Trường THCS Nguyễn Đăng Đạo
          </p>
        </div>

        {idleLogoutNotice && !pendingGoogleUser && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800">
            <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold block">Phiên đã tự động đăng xuất</span>
              <p className="text-amber-800 dark:text-amber-300 text-[11px] mt-0.5">{idleLogoutNotice}</p>
            </div>
          </div>
        )}

        {promptMessage && !pendingGoogleUser && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 p-3 text-xs text-blue-900 dark:text-blue-200 border border-blue-200 dark:border-blue-800">
            <Shield className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold block">Yêu cầu quyền chỉnh sửa:</span>
              <p className="text-blue-800 dark:text-blue-300 text-[11px] mt-0.5">{promptMessage}</p>
            </div>
          </div>
        )}

        {unauthorizedDomain ? (
          <div className="mb-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 p-3.5 text-xs text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800 space-y-2.5">
            <div className="flex items-start gap-2">
              <Globe className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold block text-amber-900 dark:text-amber-100">
                  Cần thêm tên miền vào Firebase Authentication
                </span>
                <p className="text-[11px] text-amber-800 dark:text-amber-300 mt-0.5 leading-relaxed">
                  Để đảm bảo an toàn, Google yêu cầu tên miền ứng dụng phải được cấp phép trong danh sách <b>Authorized domains</b> của dự án Firebase (<b>{firebaseProjectId}</b>).
                </p>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900/80 rounded-xl p-2 border border-amber-200/80 dark:border-amber-800/80 flex items-center justify-between gap-2">
              <code className="text-[11px] font-mono font-bold text-slate-800 dark:text-slate-100 truncate">
                {unauthorizedDomain}
              </code>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(unauthorizedDomain);
                    setCopiedDomain(true);
                    setTimeout(() => setCopiedDomain(false), 2000);
                  } catch {}
                }}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-900/60 hover:bg-amber-200 dark:hover:bg-amber-800/60 text-amber-900 dark:text-amber-200 text-[10px] font-bold transition cursor-pointer"
              >
                {copiedDomain ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                    <span>Đã chép!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Sao chép</span>
                  </>
                )}
              </button>
            </div>

            <div className="text-[11px] text-amber-800 dark:text-amber-300 space-y-1">
              <p className="font-semibold text-amber-900 dark:text-amber-100">Cách xử lý nhanh (khoảng 30 giây):</p>
              <ol className="list-decimal pl-4 space-y-0.5 text-[10.5px]">
                <li>
                  Mở trang{' '}
                  <a
                    href={`https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold underline text-blue-600 dark:text-blue-400 inline-flex items-center gap-0.5"
                  >
                    <span>Cài đặt Firebase Authentication</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </li>
                <li>
                  Kéo xuống mục <b>Miền được ủy quyền (Authorized domains)</b> &rarr; bấm <b>Thêm miền (Add domain)</b>.
                </li>
                <li>
                  Dán tên miền ở khung trên vào và bấm <b>Lưu (Save)</b>.
                </li>
                <li>
                  Quay lại đây bấm <b>Đăng nhập bằng Google (Gmail)</b> là vào được ngay!
                </li>
              </ol>
            </div>
          </div>
        ) : lockoutSeconds > 0 ? (
          <div className="mb-4 flex items-start justify-between gap-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-800 dark:text-rose-200 border border-rose-200 dark:border-rose-800">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <div>
                <span className="font-bold block">Tạm khóa đăng nhập để bảo vệ tài khoản</span>
                <span className="text-[11px] opacity-90 block mt-0.5">
                  {error || 'Bạn đã nhập sai mật khẩu quá số lần cho phép.'}
                </span>
              </div>
            </div>
            <span className="font-mono tabular-nums font-bold text-sm px-2 py-1 rounded-lg bg-rose-100 dark:bg-rose-900/60 text-rose-900 dark:text-rose-100 shrink-0">
              {formatCountdownMMSS(lockoutSeconds)}
            </span>
          </div>
        ) : error ? (
          <div className="mb-4 flex items-center gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {pendingGoogleUser ? (
          <form onSubmit={handleConfirmLinkGoogle} className="space-y-3.5">
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-3 text-xs">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold">
                <Mail className="w-4 h-4 shrink-0" />
                <span className="truncate">{pendingGoogleUser.email}</span>
              </div>
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 mt-1 leading-relaxed">
                {pendingGoogleUser.staleMessage ||
                  'Đây là lần đầu Gmail này đăng nhập. Hãy chọn 1 tài khoản hệ thống bên dưới và xác nhận mật khẩu để liên kết — những lần sau bạn có thể vào thẳng bằng Google.'}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-1">
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Lớp
                </label>
                <select
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2 px-2 text-xs font-semibold outline-none focus:border-blue-500"
                >
                  <option value="ALL">Tất cả lớp</option>
                  {availableClasses.map((cls) => (
                    <option key={cls} value={cls}>
                      Lớp {cls}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2">
                <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Tìm tài khoản (tên, chức vụ, tên HS)
                </label>
                <div className="relative">
                  <Search className="absolute left-2.5 top-2.5 w-3.5 h-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={accountSearch}
                    onChange={(e) => setAccountSearch(e.target.value)}
                    placeholder="VD: gvcn, tổ 1, Minh Anh..."
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2 pl-8 pr-2.5 text-xs outline-none focus:border-blue-500"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Chọn 1 tài khoản để liên kết ({filteredLinkAccounts.length})
              </label>
              <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/50 dark:bg-slate-800/40">
                {filteredLinkAccounts.length === 0 ? (
                  <div className="p-3 text-center text-xs text-slate-400">
                    Không tìm thấy tài khoản phù hợp.
                  </div>
                ) : (
                  filteredLinkAccounts.map((acc) => {
                    const isSelected = selectedLinkUsername === acc.username;
                    return (
                      <button
                        key={acc.username}
                        type="button"
                        onClick={() => setSelectedLinkUsername(acc.username)}
                        className={`w-full flex items-center justify-between px-3 py-2 text-left transition cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-800 dark:text-blue-200'
                            : 'hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        <div className="min-w-0 pr-2">
                          <div className="text-xs font-bold truncate">{acc.displayName}</div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                            <span>@{acc.username}</span>
                            <span>•</span>
                            <span>{ROLE_LABELS[acc.role] || acc.role}</span>
                            {acc.classId && (
                              <>
                                <span>•</span>
                                <span>{acc.classId}</span>
                              </>
                            )}
                          </div>
                        </div>
                        {isSelected && <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {selectedAccountObj && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Mật khẩu hiện tại của <span className="text-blue-600">@{selectedAccountObj.username}</span>
                </label>
                <div className="relative">
                  <KeyRound className="absolute left-3 top-3 w-4 h-4 text-slate-400" />
                  <input
                    id="link-account-password-input"
                    type="password"
                    value={linkPassword}
                    onChange={(e) => setLinkPassword(e.target.value)}
                    placeholder="Nhập mật khẩu để xác nhận quyền sở hữu"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2.5 pl-9 pr-3 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
                    required
                    autoFocus
                  />
                </div>
              </div>
            )}

            <div className="space-y-2 pt-1">
              <button
                id="btn-confirm-link-google"
                type="submit"
                disabled={loading || !selectedLinkUsername || lockoutSeconds > 0}
                className="w-full rounded-xl py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 shadow-md shadow-blue-600/20 transition disabled:opacity-50 cursor-pointer active:scale-95"
              >
                {lockoutSeconds > 0
                  ? `Tạm khóa (${formatCountdownMMSS(lockoutSeconds)})`
                  : loading
                  ? 'Đang xác nhận liên kết...'
                  : 'Xác nhận liên kết & Đăng nhập'}
              </button>

              <button
                type="button"
                onClick={async () => {
                  setError(null);
                  setSelectedLinkUsername('');
                  setLinkPassword('');
                  await cancelGoogleLinking();
                }}
                disabled={loading}
                className="w-full flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Chọn tài khoản Google khác / Quay lại</span>
              </button>
            </div>
          </form>
        ) : (
          <>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Tên đăng nhập
                </label>
                <div className="relative">
                  <User className="absolute left-3 top-3 w-4 h-4 text-slate-400" />
                  <input
                    id="login-username-input"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Nhập tên đăng nhập..."
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2.5 pl-9 pr-3 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
                    required
                    autoFocus
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Mật khẩu
                </label>
                <div className="relative">
                  <KeyRound className="absolute left-3 top-3 w-4 h-4 text-slate-400" />
                  <input
                    id="login-password-input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Nhập mật khẩu"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2.5 pl-9 pr-3 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
                    required
                  />
                </div>
              </div>

              <button
                id="btn-submit-login"
                type="submit"
                disabled={loading || googleLoading || lockoutSeconds > 0}
                className="w-full rounded-xl py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 shadow-md shadow-blue-600/20 transition disabled:opacity-50 cursor-pointer active:scale-95"
              >
                {lockoutSeconds > 0
                  ? `Tạm khóa (${formatCountdownMMSS(lockoutSeconds)})`
                  : loading
                  ? 'Đang xác thực...'
                  : 'Đăng nhập'}
              </button>
            </form>

            <div className="relative my-4">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-slate-200 dark:border-slate-800" />
              </div>
              <div className="relative flex justify-center text-[11px]">
                <span className="bg-white dark:bg-slate-900 px-2.5 text-slate-400 font-medium">
                  Hoặc đăng nhập nhanh qua Gmail
                </span>
              </div>
            </div>

            <button
              id="btn-google-login"
              type="button"
              onClick={handleGoogleLogin}
              disabled={loading || googleLoading}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-750 py-2.5 px-3 text-xs font-bold text-slate-700 dark:text-slate-200 transition cursor-pointer disabled:opacity-50"
            >
              <Mail className="w-4 h-4 text-rose-500" />
              <span>{googleLoading ? 'Đang kết nối Google...' : 'Đăng nhập bằng Google (Gmail)'}</span>
            </button>
            <p className="mt-1.5 text-center text-[10px] text-slate-400">
              Gmail lần đầu đăng nhập sẽ được chọn 1 tài khoản để liên kết cho các lần sau.
            </p>
          </>
        )}

        {onClose && (
          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-center">
            <button
              type="button"
              onClick={handleCloseModal}
              className="text-xs text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              Tiếp tục xem ở Chế độ Khách (Bảng điểm Tổ &amp; Lớp)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
