import React, { useState } from 'react';
import {
  X,
  FileSpreadsheet,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Clock,
  Sparkles,
  ArrowRight,
  Database,
  Check,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import {
  DEFAULT_SHEET_SOURCES,
  executeGoogleSheetsSync,
  previewGoogleSheetsSync,
  SyncWeekSummary,
  SheetSourceConfig,
} from '../services/googleSheetsSync.ts';
import { Student } from '../types.ts';

interface GoogleSheetSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  students: Student[];
  onSyncCompleted?: () => void;
}

export const GoogleSheetSyncModal: React.FC<GoogleSheetSyncModalProps> = ({
  isOpen,
  onClose,
  students,
  onSyncCompleted,
}) => {
  const { currentUser } = useAuth();
  const [selectedWeeks, setSelectedWeeks] = useState<number[]>([1, 2]);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [summaries, setSummaries] = useState<SyncWeekSummary[] | null>(null);
  const [syncSuccess, setSyncSuccess] = useState<boolean | null>(null);

  if (!isOpen) return null;

  const toggleWeek = (weekNum: number) => {
    if (selectedWeeks.includes(weekNum)) {
      if (selectedWeeks.length > 1) {
        setSelectedWeeks(selectedWeeks.filter((w) => w !== weekNum));
      }
    } else {
      setSelectedWeeks([...selectedWeeks, weekNum].sort((a, b) => a - b));
    }
  };

  const handleSync = async () => {
    setLoading(true);
    setStatusMessage('Đang kết nối tới 4 Google Sheet và trích xuất dữ liệu...');
    setSyncSuccess(null);

    try {
      const classId = students[0]?.classId || '8A1';
      const operatorName = currentUser?.displayName || `Ban Quản trị ${classId}`;
      const result = await executeGoogleSheetsSync(
        selectedWeeks,
        operatorName,
        DEFAULT_SHEET_SOURCES,
        students
      );

      setSummaries(result.summaries);
      setSyncSuccess(result.success);

      if (result.success) {
        setStatusMessage(
          `Đồng bộ thành công! Đã cập nhật ${result.totalInserted} mục điểm số vào Firebase Firestore.`
        );
        if (onSyncCompleted) {
          onSyncCompleted();
        }
      } else {
        setStatusMessage(`Lỗi đồng bộ: ${result.error || 'Vui lòng thử lại sau.'}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setSyncSuccess(false);
      setStatusMessage(`Có lỗi xảy ra: ${msg}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-in fade-in duration-200">
      <div className="bg-white dark:bg-[#181113] w-full max-w-2xl rounded-2xl shadow-2xl border border-slate-200 dark:border-[#2f2024] overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-red-900 via-red-700 to-rose-700 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/15 backdrop-blur-md flex items-center justify-center border border-white/20">
              <FileSpreadsheet className="w-6 h-6 text-red-100" />
            </div>
            <div>
              <h2 className="text-lg font-black tracking-tight flex items-center gap-2">
                Đồng bộ dữ liệu từ Google Sheet
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/15 text-red-50 border border-white/20">
                  Firebase Live
                </span>
              </h2>
              <p className="text-xs text-red-100/90">
                Tự động lấy điểm cộng &amp; điểm trừ của cả 4 tổ theo từng tuần
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/20 text-red-100 hover:text-white transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto space-y-5">
          {/* Information box */}
          <div className="bg-red-50/70 dark:bg-red-950/30 border border-red-200/80 dark:border-red-900/50 rounded-xl p-3.5 text-xs text-slate-700 dark:text-slate-300 flex gap-3">
            <Sparkles className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold text-red-900 dark:text-red-200">
                Liên kết chính thức với 4 bảng Google Sheet của các Tổ trưởng:
              </p>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Hệ thống sẽ đọc trực tiếp dữ liệu cột <strong>Nội dung được thưởng</strong>,{' '}
                <strong>Điểm cộng</strong>, <strong>Nội dung bị trừ điểm</strong>,{' '}
                <strong>Điểm trừ</strong>, và tự động liên kết chuẩn với từng học sinh trong Lớp {students[0]?.classId || '8A1'}.
              </p>
            </div>
          </div>

          {/* Source Sheets List */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
              Nguồn dữ liệu Google Sheets (4 Tổ):
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {DEFAULT_SHEET_SOURCES.map((source) => (
                <div
                  key={source.group}
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 dark:border-[#2f2024] hover:border-red-300 dark:hover:border-red-800 bg-slate-50/70 dark:bg-white/5 text-xs transition"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-6 h-6 rounded-lg bg-red-100 dark:bg-red-950 text-red-800 dark:text-red-300 font-bold flex items-center justify-center shrink-0 text-[11px] tabular-nums">
                      T{source.group}
                    </span>
                    <div className="truncate">
                      <div className="font-bold text-slate-800 dark:text-slate-100">{source.name}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{source.creatorName}</div>
                    </div>
                  </div>
                  <a
                    href={source.viewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1.5 text-slate-400 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/50 rounded-lg transition shrink-0"
                    title="Mở Google Sheet trên tab mới"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              ))}
            </div>
          </div>

          {/* Select Weeks */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
              Chọn tuần đồng bộ:
            </label>
            <div className="flex flex-wrap gap-2">
              {[1, 2, 3, 4, 5].map((w) => {
                const isSelected = selectedWeeks.includes(w);
                return (
                  <button
                    key={w}
                    type="button"
                    onClick={() => toggleWeek(w)}
                    disabled={loading}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer tabular-nums ${
                      isSelected
                        ? 'bg-red-700 text-white shadow-xs'
                        : 'bg-slate-100 dark:bg-white/5 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/10'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5" />}
                    Tuần {w}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-500">
              * Gợi ý: Tuần 1 và Tuần 2 đã có đầy đủ bảng điểm thi đua từ các tổ.
            </p>
          </div>

          {/* Sync Results / Status Message */}
          {statusMessage && (
            <div
              className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                syncSuccess === true
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 border-emerald-200 dark:border-emerald-900/50'
                  : syncSuccess === false
                  ? 'bg-rose-50 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200 border-rose-200 dark:border-rose-900/50'
                  : 'bg-red-50 dark:bg-red-950/30 text-red-900 dark:text-red-200 border-red-200 dark:border-red-900/50'
              }`}
            >
              {syncSuccess === true ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : syncSuccess === false ? (
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              ) : (
                <RefreshCw className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0 mt-0.5 animate-spin" />
              )}
              <div className="flex-1 font-medium">{statusMessage}</div>
            </div>
          )}

          {/* Detailed summary breakdown if available */}
          {summaries && summaries.length > 0 && (
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                Kết quả chi tiết từng tuần &amp; tổ:
              </label>
              <div className="border border-slate-200 dark:border-[#2f2024] rounded-xl overflow-hidden text-xs">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-slate-100 dark:bg-white/5 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-[#2f2024]">
                    <tr>
                      <th className="p-2.5">Tổ</th>
                      <th className="p-2.5">Tuần</th>
                      <th className="p-2.5">Số mục</th>
                      <th className="p-2.5 text-emerald-700 dark:text-emerald-400">Điểm +</th>
                      <th className="p-2.5 text-rose-700 dark:text-rose-400">Điểm -</th>
                      <th className="p-2.5 text-right font-black">Tổng điểm</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2f2024]">
                    {summaries.map((s, idx) => (
                      <tr key={idx} className={s.found ? 'hover:bg-slate-50/80 dark:hover:bg-white/5' : 'bg-slate-50/40 dark:bg-white/2 opacity-70'}>
                        <td className="p-2.5 font-bold text-slate-800 dark:text-slate-100">{s.groupName}</td>
                        <td className="p-2.5 text-slate-600 dark:text-slate-300 tabular-nums">Tuần {s.week}</td>
                        <td className="p-2.5 text-slate-600 dark:text-slate-300 tabular-nums">{s.recordsCount} mục</td>
                        <td className="p-2.5 text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums">+{s.totalPlus}</td>
                        <td className="p-2.5 text-rose-600 dark:text-rose-400 font-semibold tabular-nums">-{s.totalMinus}</td>
                        <td className="p-2.5 text-right font-bold tabular-nums">
                          <span
                            className={
                              s.netScore > 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : s.netScore < 0
                                ? 'text-rose-700 dark:text-rose-400'
                                : 'text-slate-700 dark:text-slate-300'
                            }
                          >
                            {s.netScore > 0 ? `+${s.netScore}` : s.netScore}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="px-6 py-3.5 bg-slate-50 dark:bg-[#140d0f] border-t border-slate-200 dark:border-[#2f2024] flex items-center justify-between">
          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-red-700 dark:text-red-400" />
            Đồng bộ an toàn trực tiếp vào Firebase Firestore
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-white/10 rounded-xl transition cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="button"
              onClick={handleSync}
              disabled={loading}
              className="flex items-center gap-2 px-5 py-2 bg-red-700 hover:bg-red-800 text-white text-xs font-bold rounded-xl shadow-md shadow-red-700/20 transition cursor-pointer disabled:opacity-50"
            >
              {loading ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Đang đồng bộ...
                </>
              ) : (
                <>
                  <RefreshCw className="w-4 h-4" />
                  Tiến hành đồng bộ
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
