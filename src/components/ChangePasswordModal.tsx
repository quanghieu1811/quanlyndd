import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../context/AuthContext.tsx';
import { evaluatePasswordStrength, generateStrongPassword } from '../utils/passwordPolicy.ts';
import {
  KeyRound,
  X,
  Check,
  AlertCircle,
  ShieldAlert,
  Users,
  Eye,
  EyeOff,
  LogOut,
  CheckCircle2,
  XCircle,
  Wand2,
} from 'lucide-react';

interface ChangePasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
  forcedMode?: boolean;
}

export const ChangePasswordModal: React.FC<ChangePasswordModalProps> = ({
  isOpen,
  onClose,
  forcedMode = false,
}) => {
  const {
    currentUser,
    isFirebaseAdmin,
    authMethod,
    mustChangePassword,
    weakPasswordReasons,
    changePassword,
    resetUserPasswordAsAdmin,
    accounts,
    logout,
  } = useAuth();

  const isForced = Boolean(forcedMode || mustChangePassword);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOldPassword, setShowOldPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [targetUsername, setTargetUsername] = useState('');
  const [targetNewPassword, setTargetNewPassword] = useState('');
  const [showTargetPassword, setShowTargetPassword] = useState(false);

  const [statusMsg, setStatusMsg] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen || isForced) {
      setStatusMsg(null);
    }
  }, [isOpen, isForced, currentUser?.username]);

  const strength = useMemo(
    () =>
      evaluatePasswordStrength(newPassword, {
        username: currentUser?.username,
        displayName: currentUser?.displayName,
        studentName: currentUser?.studentName,
      }),
    [newPassword, currentUser?.username, currentUser?.displayName, currentUser?.studentName]
  );

  const targetMatchedAcc = useMemo(
    () => accounts.find((a) => a.username.toLowerCase() === targetUsername.trim().toLowerCase()),
    [accounts, targetUsername]
  );

  const targetStrength = useMemo(
    () =>
      evaluatePasswordStrength(targetNewPassword, {
        username: targetMatchedAcc?.username || targetUsername.trim(),
        displayName: targetMatchedAcc?.displayName,
        studentName: targetMatchedAcc?.studentName,
      }),
    [targetNewPassword, targetMatchedAcc, targetUsername]
  );

  if ((!isOpen && !isForced) || !currentUser) return null;

  const isGoogleSession = authMethod === 'google';
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const canSubmitOwn =
    !loading &&
    (isGoogleSession || oldPassword.trim().length > 0) &&
    strength.isValid &&
    passwordsMatch;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);

    if (!isGoogleSession && !oldPassword.trim()) {
      setStatusMsg({ type: 'error', text: 'Vui lòng nhập mật khẩu hiện tại.' });
      return;
    }

    if (!strength.isValid) {
      setStatusMsg({
        type: 'error',
        text: strength.primaryReason || 'Mật khẩu mới chưa đủ mạnh. Vui lòng kiểm tra các yêu cầu bên dưới.',
      });
      return;
    }

    if (newPassword !== confirmPassword) {
      setStatusMsg({ type: 'error', text: 'Mật khẩu xác nhận không khớp.' });
      return;
    }

    setLoading(true);
    try {
      const res = await changePassword(oldPassword, newPassword);
      if (res.success) {
        setStatusMsg({
          type: 'success',
          text: res.message || 'Đổi mật khẩu thành công!',
        });
        setTimeout(() => {
          setOldPassword('');
          setNewPassword('');
          setConfirmPassword('');
          setStatusMsg(null);
          onClose();
        }, 1000);
      } else {
        setStatusMsg({ type: 'error', text: res.message || 'Đổi mật khẩu thất bại.' });
      }
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'Lỗi hệ thống.' });
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateSuggestedPassword = () => {
    const generated = generateStrongPassword(12);
    setNewPassword(generated);
    setConfirmPassword(generated);
    setShowNewPassword(true);
    setStatusMsg(null);
  };

  const handleResetTargetAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    if (!targetUsername.trim()) {
      setStatusMsg({ type: 'error', text: 'Vui lòng chọn hoặc nhập tên tài khoản cần cấp lại mật khẩu.' });
      return;
    }
    if (!targetStrength.isValid) {
      setStatusMsg({
        type: 'error',
        text: targetStrength.primaryReason || 'Mật khẩu cấp lại chưa đạt chuẩn bảo mật.',
      });
      return;
    }
    setLoading(true);
    try {
      const res = await resetUserPasswordAsAdmin(targetUsername.trim(), targetNewPassword.trim());
      if (res.success) {
        setStatusMsg({ type: 'success', text: res.message || 'Cấp lại mật khẩu thành công!' });
        setTargetNewPassword('');
      } else {
        setStatusMsg({ type: 'error', text: res.message || 'Không thể cấp lại mật khẩu.' });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleLogoutInstead = async () => {
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setStatusMsg(null);
    await logout();
    onClose();
  };

  const strengthColorClass =
    strength.score <= 1
      ? 'bg-rose-500'
      : strength.score === 2
        ? 'bg-amber-500'
        : strength.score === 3
          ? 'bg-emerald-500'
          : 'bg-teal-500';

  const strengthTextColor =
    strength.score <= 1
      ? 'text-rose-600 dark:text-rose-400'
      : strength.score === 2
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-emerald-600 dark:text-emerald-400';

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="change-password-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 p-6 shadow-2xl border border-slate-200 dark:border-slate-800 relative my-6">
        {!isForced && (
          <button
            type="button"
            onClick={onClose}
            className="absolute right-4 top-4 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition p-1 cursor-pointer"
            aria-label="Đóng"
          >
            <X className="w-5 h-5" />
          </button>
        )}

        <div className="flex items-center gap-3 mb-4">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
              isForced
                ? 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400'
                : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400'
            }`}
          >
            {isForced ? <ShieldAlert className="w-5 h-5" /> : <KeyRound className="w-5 h-5" />}
          </div>
          <div className="min-w-0">
            <h3
              id="change-password-modal-title"
              className="text-base font-bold text-slate-800 dark:text-slate-100"
            >
              {isForced ? 'Yêu cầu đổi mật khẩu bảo mật' : 'Đổi mật khẩu tài khoản'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Tài khoản:{' '}
              <span className="font-semibold text-blue-600 dark:text-blue-400">
                {currentUser.username}
              </span>{' '}
              ({currentUser.displayName})
            </p>
          </div>
        </div>

        {isForced && (
          <div className="mb-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 p-3.5 text-xs text-amber-950 dark:text-amber-200 space-y-1.5">
            <p className="font-bold flex items-center gap-1.5 text-amber-900 dark:text-amber-100">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>Mật khẩu hiện tại quá đơn giản hoặc quá phổ biến</span>
            </p>
            {weakPasswordReasons.length > 0 ? (
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-900/90 dark:text-amber-200/90">
                {weakPasswordReasons.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
                Hệ thống phát hiện mật khẩu hiện tại dễ bị đoán hoặc đang dùng mật khẩu mặc định. Vui lòng đổi sang mật khẩu mạnh để tiếp tục sử dụng.
              </p>
            )}
          </div>
        )}

        {statusMsg && (
          <div
            className={`mb-4 flex items-center gap-2 rounded-xl p-3 text-xs border ${
              statusMsg.type === 'success'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
            }`}
          >
            {statusMsg.type === 'success' ? (
              <Check className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{statusMsg.text}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {!isGoogleSession ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Mật khẩu hiện tại
              </label>
              <div className="relative">
                <input
                  id="change-old-password"
                  type={showOldPassword ? 'text' : 'password'}
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  placeholder="Nhập mật khẩu hiện tại để xác nhận"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2 pl-3 pr-9 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
                  required
                  autoFocus={isForced}
                />
                <button
                  type="button"
                  onClick={() => setShowOldPassword((v) => !v)}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  aria-label="Hiện/ẩn mật khẩu hiện tại"
                >
                  {showOldPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-800/60 px-3 py-2 text-[11px] text-blue-800 dark:text-blue-200">
              Danh tính đã được xác thực qua phiên Google liên kết. Hãy thiết lập mật khẩu mới an toàn cho tài khoản <b>@{currentUser.username}</b>.
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Mật khẩu mới
              </label>
              <button
                type="button"
                onClick={handleGenerateSuggestedPassword}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <Wand2 className="w-3 h-3" />
                <span>Gợi ý mật khẩu mạnh</span>
              </button>
            </div>
            <div className="relative">
              <input
                id="change-new-password"
                type={showNewPassword ? 'text' : 'password'}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Ít nhất 8 ký tự (chữ hoa, thường, số, ký tự đặc biệt)"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2 pl-3 pr-9 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
                required
                autoFocus={isForced && isGoogleSession}
              />
              <button
                type="button"
                onClick={() => setShowNewPassword((v) => !v)}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Hiện/ẩn mật khẩu mới"
              >
                {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {newPassword.length > 0 && (
              <div className="mt-2 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400">Độ mạnh mật khẩu:</span>
                  <span className={`font-bold ${strengthTextColor}`}>{strength.label}</span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[1, 2, 3, 4].map((seg) => (
                    <div
                      key={seg}
                      className={`h-1.5 rounded-full transition-colors ${
                        strength.score >= seg
                          ? strengthColorClass
                          : 'bg-slate-200 dark:bg-slate-700'
                      }`}
                    />
                  ))}
                </div>
              </div>
            )}

            <div className="mt-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 p-2.5 space-y-1 text-[11px]">
              {[
                {
                  ok: strength.checks.minLength && strength.checks.noWhitespace,
                  text: 'Tối thiểu 8 ký tự, không chứa khoảng trắng',
                },
                {
                  ok: strength.checks.hasDiversity,
                  text: 'Kết hợp ít nhất 3 loại: chữ hoa, chữ thường, số, ký tự đặc biệt',
                },
                {
                  ok: strength.checks.notCommon,
                  text: 'Không dùng mật khẩu phổ biến hoặc mặc định (vd: 12345678, password...)',
                },
                {
                  ok: strength.checks.noSimplePattern,
                  text: 'Không chứa chuỗi lặp hoặc dãy liên tiếp (1234, abcd, qwerty, 1111...)',
                },
                {
                  ok: strength.checks.noPersonalInfo,
                  text: 'Không trùng hoặc chứa tên đăng nhập / họ tên tài khoản',
                },
              ].map((item, idx) => {
                const active = newPassword.length > 0;
                return (
                  <div
                    key={idx}
                    className={`flex items-start gap-1.5 ${
                      !active
                        ? 'text-slate-500 dark:text-slate-400'
                        : item.ok
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {item.ok && active ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-75" />
                    )}
                    <span>{item.text}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
              Xác nhận mật khẩu mới
            </label>
            <input
              id="change-confirm-password"
              type={showNewPassword ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Nhập lại mật khẩu mới"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2 px-3 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none"
              required
            />
            {confirmPassword.length > 0 && !passwordsMatch && (
              <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                Mật khẩu xác nhận chưa khớp.
              </p>
            )}
          </div>

          <div className="pt-2 flex gap-2">
            {isForced ? (
              <button
                type="button"
                onClick={handleLogoutInstead}
                disabled={loading}
                className="inline-flex items-center justify-center gap-1.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 py-2.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Đăng xuất</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-xl border border-slate-200 dark:border-slate-700 py-2.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                Hủy bỏ
              </button>
            )}
            <button
              id="btn-confirm-change-password"
              type="submit"
              disabled={!canSubmitOwn}
              className="flex-1 rounded-xl bg-blue-600 py-2.5 text-xs font-semibold text-white shadow hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {loading
                ? 'Đang lưu...'
                : isForced
                  ? 'Lưu mật khẩu mới & Tiếp tục'
                  : 'Lưu mật khẩu mới'}
            </button>
          </div>
        </form>

        {isFirebaseAdmin && !isForced && (
          <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2 mb-3">
              <Users className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <h4 className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Cấp lại mật khẩu cho Tài khoản Hệ thống / Lớp / PHHS
              </h4>
            </div>
            <form onSubmit={handleResetTargetAccount} className="space-y-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Chọn hoặc nhập tên tài khoản
                </label>
                <input
                  type="text"
                  list="system-accounts-list"
                  value={targetUsername}
                  onChange={(e) => setTargetUsername(e.target.value)}
                  placeholder="Ví dụ: admin, gvcn, loptruong, to1..."
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2 px-3 text-xs focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
                />
                <datalist id="system-accounts-list">
                  {accounts.map((acc) => (
                    <option key={acc.username} value={acc.username}>
                      {acc.displayName}
                    </option>
                  ))}
                </datalist>
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Mật khẩu mới cho tài khoản
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setTargetNewPassword(generateStrongPassword(12));
                      setShowTargetPassword(true);
                    }}
                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    <Wand2 className="w-3 h-3" />
                    <span>Tạo mật khẩu mạnh</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showTargetPassword ? 'text' : 'password'}
                    value={targetNewPassword}
                    onChange={(e) => setTargetNewPassword(e.target.value)}
                    placeholder="Ít nhất 8 ký tự, đủ chữ hoa/thường/số/ký tự đặc biệt"
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 py-2 pl-3 pr-9 text-xs focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowTargetPassword((v) => !v)}
                    className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    aria-label="Hiện/ẩn mật khẩu tài khoản"
                  >
                    {showTargetPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                {targetNewPassword.length > 0 && !targetStrength.isValid && (
                  <p className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">
                    {targetStrength.primaryReason}
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={loading || !targetUsername.trim() || !targetStrength.isValid}
                className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-700 py-2 text-xs font-semibold text-white transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {loading ? 'Đang cập nhật...' : 'Cập nhật mật khẩu tài khoản này'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
