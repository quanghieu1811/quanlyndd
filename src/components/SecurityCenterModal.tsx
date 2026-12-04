import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Info,
  Lock,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import {
  AuditCategory,
  AuditLogEntry,
  AuditSeverity,
  SchoolSystemConfig,
  SecurityLockoutEntry,
} from '../types.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { fetchSecurityOverview, unlockSecurityTarget } from '../services/audit.ts';
import { updateSystemConfig } from '../services/db.ts';

interface SecurityCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  systemConfig: SchoolSystemConfig;
  selectedClassId?: string;
}

const CATEGORY_LABELS: Record<AuditCategory, string> = {
  auth: 'Đăng nhập',
  lockout: 'Khóa Brute-Force',
  rate_limit: 'Giới hạn tần suất',
  password: 'Mật khẩu',
  score: 'Điểm thi đua',
  governance: 'Quản trị lớp',
  system: 'Hệ thống',
};

const SEVERITY_META: Record<
  AuditSeverity,
  { label: string; textClass: string; icon: React.ReactNode }
> = {
  info: {
    label: 'Thông tin',
    textClass: 'text-slate-600 dark:text-slate-300',
    icon: <Info className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />,
  },
  warning: {
    label: 'Cảnh báo',
    textClass: 'text-amber-700 dark:text-amber-300 font-semibold',
    icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />,
  },
  critical: {
    label: 'Nghiêm trọng',
    textClass: 'text-rose-700 dark:text-rose-300 font-bold',
    icon: <ShieldAlert className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />,
  },
};

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  return `${hh}:${mm}:${ss} · ${dd}/${mo}`;
}

export const SecurityCenterModal: React.FC<SecurityCenterModalProps> = ({
  isOpen,
  onClose,
  systemConfig,
  selectedClassId = '8A1',
}) => {
  const { currentUser, isTeacherOrAdmin } = useAuth();
  const isAdmin = currentUser?.role === 'admin';

  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [lockouts, setLockouts] = useState<SecurityLockoutEntry[]>([]);
  const [rateLimit24hCount, setRateLimit24hCount] = useState<number>(0);
  const [retentionMax, setRetentionMax] = useState<number>(500);

  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [unlockingKey, setUnlockingKey] = useState<string | null>(null);
  const [savingTimeout, setSavingTimeout] = useState<boolean>(false);

  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [severityFilter, setSeverityFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const loadOverview = async () => {
    if (!isOpen || !isTeacherOrAdmin) return;
    setLoading(true);
    setErrorMsg(null);
    const res = await fetchSecurityOverview({
      category: categoryFilter,
      severity: severityFilter,
      limit: 200,
    });
    setLoading(false);
    if (!res.success) {
      setErrorMsg(res.message || 'Không thể tải dữ liệu bảo mật.');
      return;
    }
    setLogs(res.logs);
    setLockouts(res.lockouts);
    setRateLimit24hCount(res.rateLimitStats?.last24hCount ?? 0);
    if (res.retentionMaxEntries) setRetentionMax(res.retentionMaxEntries);
  };

  useEffect(() => {
    if (isOpen && isTeacherOrAdmin) {
      void loadOverview();
    }
  }, [isOpen, isTeacherOrAdmin, categoryFilter, severityFilter]);

  // Live 1s countdown ticker for active lockout rows
  useEffect(() => {
    if (!isOpen || lockouts.length === 0) return;
    const timer = window.setInterval(() => {
      setLockouts((prev) =>
        prev
          .map((item) => ({
            ...item,
            remainingSeconds: Math.max(
              0,
              Math.ceil((new Date(item.lockedUntil).getTime() - Date.now()) / 1000)
            ),
          }))
          .filter((item) => item.remainingSeconds > 0)
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, lockouts.length]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter((item) => {
      const hay = [
        item.actorUsername,
        item.actorDisplayName,
        item.actorRole,
        item.action,
        item.summary,
        item.target,
        item.classId,
        item.ipMasked,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [logs, searchQuery]);

  const warningOrCriticalCount = useMemo(
    () => logs.filter((l) => l.severity === 'warning' || l.severity === 'critical').length,
    [logs]
  );

  if (!isOpen || !isTeacherOrAdmin) return null;

  const scopeLabel = isAdmin
    ? 'Toàn hệ thống'
    : `Lớp ${currentUser?.classId || selectedClassId || '8A1'} & Hệ thống`;

  const currentIdleMinutes = systemConfig.idleTimeoutMinutes ?? 20;

  const handleUnlock = async (key: string) => {
    if (!isAdmin) return;
    setUnlockingKey(key);
    setActionMsg(null);
    const res = await unlockSecurityTarget(key);
    setUnlockingKey(null);
    if (!res.success) {
      setActionMsg({ type: 'err', text: res.message || 'Mở khóa thất bại.' });
      return;
    }
    setActionMsg({
      type: 'ok',
      text: res.message || 'Đã mở khóa thành công.',
    });
    await loadOverview();
  };

  const handleIdleTimeoutQuickChange = async (minutes: number) => {
    if (!isAdmin) return;
    setSavingTimeout(true);
    setActionMsg(null);
    try {
      await updateSystemConfig({ idleTimeoutMinutes: minutes });
      setActionMsg({
        type: 'ok',
        text:
          minutes === 0
            ? 'Đã tắt tự động đăng xuất khi không thao tác.'
            : `Đã cập nhật thời gian tự động đăng xuất thành ${minutes} phút.`,
      });
    } catch {
      setActionMsg({
        type: 'err',
        text: 'Không thể lưu cấu hình thời gian chờ. Vui lòng thử lại.',
      });
    } finally {
      setSavingTimeout(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      'Thời gian',
      'Tài khoản',
      'Vai trò',
      'Phân loại',
      'Mức độ',
      'Hành động',
      'Mô tả',
      'Đối tượng',
      'Lớp',
      'IP (ẩn)',
    ];
    const escapeCell = (v: unknown) => {
      const s = String(v ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };
    const rows = filteredLogs.map((l) =>
      [
        l.timestamp,
        l.actorUsername,
        l.actorRole,
        CATEGORY_LABELS[l.category] || l.category,
        SEVERITY_META[l.severity]?.label || l.severity,
        l.action,
        l.summary,
        l.target || '',
        l.classId || '',
        l.ipMasked || '',
      ]
        .map(escapeCell)
        .join(',')
    );
    const csvContent = `\uFEFF${header.map(escapeCell).join(',')}\n${rows.join('\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="security-center-title"
      className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-900/60 p-3 sm:p-5 backdrop-blur-xs"
    >
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/60">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="security-center-title"
                className="text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate"
              >
                Trung tâm Bảo mật &amp; Nhật ký Kiểm toán
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Phạm vi: {scopeLabel} · Lưu trữ tối đa {retentionMax} bản ghi gần nhất
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredLogs.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Xuất CSV</span>
            </button>
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Làm mới</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng trung tâm bảo mật"
              className="p-2 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-5">
          {actionMsg && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 ${
                actionMsg.type === 'ok'
                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                  : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200'
              }`}
            >
              <span className="flex items-center gap-2 font-medium">
                {actionMsg.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                {actionMsg.text}
              </span>
              <button
                type="button"
                onClick={() => setActionMsg(null)}
                className="text-current opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Sự kiện kiểm toán
              </div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {logs.length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Cảnh báo &amp; Nghiêm trọng
              </div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-300">
                {warningOrCriticalCount}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Đang bị khóa Brute-Force
              </div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums text-rose-700 dark:text-rose-300">
                {lockouts.length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Chặn Spam API / AI (24h)
              </div>
              <div className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {rateLimit24hCount}
              </div>
            </div>
          </div>

          {/* Idle Timeout & Brute-force Controls */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Idle Timeout Card */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                <Clock className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Tự động đăng xuất (Idle Timeout)</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Tài khoản không thao tác sẽ nhận cảnh báo 60 giây trước khi tự đăng xuất. Tự tạm dừng khi trình chiếu.
              </p>
              {isAdmin ? (
                <select
                  value={currentIdleMinutes}
                  disabled={savingTimeout}
                  onChange={(e) => void handleIdleTimeoutQuickChange(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value={5}>5 phút</option>
                  <option value={10}>10 phút</option>
                  <option value={15}>15 phút</option>
                  <option value={20}>20 phút (Mặc định)</option>
                  <option value={30}>30 phút</option>
                  <option value={45}>45 phút</option>
                  <option value={60}>60 phút</option>
                  <option value={0}>Tắt tự động đăng xuất</option>
                </select>
              ) : (
                <div className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {currentIdleMinutes === 0
                    ? 'Đang tắt (Quản trị viên cấu hình)'
                    : `Đang bật: ${currentIdleMinutes} phút`}
                </div>
              )}
            </div>

            {/* Active Lockouts Section */}
            <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                  <Lock className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                  <span>Khóa tạm thời chống dò mật khẩu ({lockouts.length})</span>
                </div>
                {isAdmin && lockouts.length > 0 && (
                  <button
                    type="button"
                    disabled={unlockingKey === 'ALL'}
                    onClick={() => void handleUnlock('ALL')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold disabled:opacity-50 transition cursor-pointer"
                  >
                    <Unlock className="w-3 h-3" />
                    <span>{unlockingKey === 'ALL' ? 'Đang mở...' : 'Mở khóa tất cả'}</span>
                  </button>
                )}
              </div>

              {lockouts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 px-3.5 py-4 text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <Shield className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>Không có tài khoản hoặc địa chỉ IP nào đang bị khóa tạm thời.</span>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  {lockouts.map((item) => (
                    <div
                      key={item.key}
                      className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {item.type === 'account_ip'
                            ? `Tài khoản @${item.username || 'unknown'}`
                            : 'Chặn theo địa chỉ IP'}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                          IP: {item.ipMasked} · Sai {item.failedCount} lần
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono tabular-nums text-xs font-bold text-rose-700 dark:text-rose-300">
                          {formatCountdown(item.remainingSeconds)}
                        </span>
                        {isAdmin && (
                          <button
                            type="button"
                            disabled={unlockingKey === item.key}
                            onClick={() => void handleUnlock(item.key)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-50 transition cursor-pointer"
                          >
                            <Unlock className="w-3 h-3" />
                            <span>{unlockingKey === item.key ? 'Đang mở...' : 'Mở khóa'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Audit Log Explorer */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2.5 bg-slate-50/60 dark:bg-slate-950/40">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm theo tài khoản, hành động, đối tượng hoặc IP..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                aria-label="Lọc theo phân loại"
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 outline-none"
              >
                <option value="all">Tất cả phân loại</option>
                {(Object.keys(CATEGORY_LABELS) as AuditCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>

              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value)}
                aria-label="Lọc theo mức độ"
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 outline-none"
              >
                <option value="all">Tất cả mức độ</option>
                <option value="info">Thông tin</option>
                <option value="warning">Cảnh báo</option>
                <option value="critical">Nghiêm trọng</option>
              </select>
            </div>

            {errorMsg ? (
              <div className="p-6 text-center text-xs text-rose-600 dark:text-rose-400 font-medium">
                {errorMsg}
              </div>
            ) : loading && filteredLogs.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Đang tải nhật ký kiểm toán...
              </div>
            ) : filteredLogs.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Chưa có bản ghi kiểm toán nào khớp với bộ lọc hiện tại.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-3 whitespace-nowrap">Thời gian</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Mức độ</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Phân loại</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Người thực hiện</th>
                      <th className="py-2.5 px-3">Nội dung sự kiện</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">IP</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredLogs.map((entry) => {
                      const sev = SEVERITY_META[entry.severity] || SEVERITY_META.info;
                      return (
                        <tr
                          key={entry.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors align-top"
                        >
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatTimestamp(entry.timestamp)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1.5 text-[11px] ${sev.textClass}`}>
                              {sev.icon}
                              <span>{sev.label}</span>
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap font-semibold text-slate-700 dark:text-slate-200">
                            {CATEGORY_LABELS[entry.category] || entry.category}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                              @{entry.actorUsername}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {entry.actorRole}
                              {entry.classId ? ` · Lớp ${entry.classId}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 min-w-[240px]">
                            <div className="font-semibold text-slate-800 dark:text-slate-100">
                              {entry.summary}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                              {entry.action}
                              {entry.target ? ` · ${entry.target}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {entry.ipMasked || '—'}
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
      </div>
    </div>
  );
};
