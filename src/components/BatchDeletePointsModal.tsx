import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  PointRecord,
  Student,
  WeekLockConfig,
  SupplementalScoreRequest,
} from '../types.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  batchDeletePointRecords,
  getGroupLeaderEntryStatus,
} from '../services/db.ts';
import {
  X,
  Trash2,
  Plus,
  Minus,
  Search,
  AlertTriangle,
  Lock,
  Clock,
  User,
  ShieldAlert,
  CheckCircle2,
  Users,
} from 'lucide-react';

interface BatchDeletePointsModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedStudents: Student[];
  records: PointRecord[];
  currentWeek: number;
  currentGroup: number;
  classId?: string;
  isLocked?: boolean;
  weekLockConfig?: WeekLockConfig;
  activeSupplementalGrant?: SupplementalScoreRequest | null;
  onSuccess?: (deletedCount: number) => void;
}

export const BatchDeletePointsModal: React.FC<BatchDeletePointsModalProps> = ({
  isOpen,
  onClose,
  selectedStudents,
  records,
  currentWeek,
  currentGroup,
  classId = '8A1',
  isLocked = false,
  weekLockConfig,
  activeSupplementalGrant = null,
  onSuccess,
}) => {
  const {
    currentUser,
    canManageGroup,
    isTeacherOrAdmin,
    isAllPermitted,
    canManageClass,
  } = useAuth();
  const isPhhs = currentUser?.role === 'phhs';
  const leaderEntryStatus = getGroupLeaderEntryStatus(weekLockConfig, currentWeek);
  const hasSupplementalGrant = Boolean(
    activeSupplementalGrant &&
      activeSupplementalGrant.status === 'approved' &&
      !activeSupplementalGrant.revokedAt &&
      (!activeSupplementalGrant.expiresAt ||
        new Date(activeSupplementalGrant.expiresAt).getTime() > Date.now())
  );
  const canEdit = Boolean(
    currentUser &&
      !isPhhs &&
      (isTeacherOrAdmin ||
        (canManageGroup(currentGroup, classId) &&
          (leaderEntryStatus.canEnter || hasSupplementalGrant)))
  );

  const [filterType, setFilterType] = useState<'all' | 'plus' | 'minus'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedRecordIds, setSelectedRecordIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const selectedStudentIdSet = useMemo(
    () => new Set(selectedStudents.map((s) => s.id)),
    [selectedStudents]
  );
  const selectedStudentNameSet = useMemo(
    () => new Set(selectedStudents.map((s) => s.name.trim().toLowerCase())),
    [selectedStudents]
  );

  const matchingRecords = useMemo(() => {
    return records
      .filter((r) => {
        if (r.week !== currentWeek) return false;
        if (selectedStudentIdSet.has(r.studentId)) return true;
        if (r.studentName && selectedStudentNameSet.has(r.studentName.trim().toLowerCase())) {
          return true;
        }
        return false;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [records, currentWeek, selectedStudentIdSet, selectedStudentNameSet]);

  const filteredRecords = useMemo(() => {
    let list = matchingRecords;
    if (filterType !== 'all') {
      list = list.filter((r) => r.type === filterType);
    }
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter(
        (r) =>
          (r.studentName || '').toLowerCase().includes(q) ||
          (r.ruleTitle || '').toLowerCase().includes(q) ||
          (r.faultOrReward || '').toLowerCase().includes(q) ||
          (r.subject || '').toLowerCase().includes(q) ||
          (r.dayOfWeek || '').toLowerCase().includes(q) ||
          (r.reason || '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [matchingRecords, filterType, searchTerm]);

  useEffect(() => {
    if (isOpen) {
      setSelectedRecordIds(matchingRecords.map((r) => r.id));
      setFilterType('all');
      setSearchTerm('');
      setConfirming(false);
      setError(null);
    }
  }, [isOpen, currentWeek, currentGroup, classId, selectedStudents]);

  const visibleSelectedCount = useMemo(
    () => filteredRecords.filter((r) => selectedRecordIds.includes(r.id)).length,
    [filteredRecords, selectedRecordIds]
  );

  const allVisibleSelected =
    filteredRecords.length > 0 && visibleSelectedCount === filteredRecords.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < filteredRecords.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const selectedRecordsToDelete = useMemo(
    () => matchingRecords.filter((r) => selectedRecordIds.includes(r.id)),
    [matchingRecords, selectedRecordIds]
  );

  const impactSummary = useMemo(() => {
    const plusRemoved = selectedRecordsToDelete
      .filter((r) => r.type === 'plus')
      .reduce((sum, r) => sum + r.points, 0);
    const minusRemoved = selectedRecordsToDelete
      .filter((r) => r.type === 'minus')
      .reduce((sum, r) => sum + r.points, 0);
    const affectedStudentsCount = new Set(
      selectedRecordsToDelete.map((r) => r.studentId || r.studentName)
    ).size;
    return { plusRemoved, minusRemoved, affectedStudentsCount };
  }, [selectedRecordsToDelete]);

  if (!isOpen) return null;

  if (!canEdit) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 p-6 shadow-2xl border border-slate-200 dark:border-slate-800 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-900 dark:text-white">
            Không Có Quyền Xóa Điểm Hàng Loạt
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            {leaderEntryStatus.message ||
              `Bạn không có quyền xóa điểm của Tổ ${currentGroup} Lớp ${classId} trong Tuần ${currentWeek}.`}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    );
  }

  const toggleSelectAllVisible = () => {
    const visibleIds = filteredRecords.map((r) => r.id);
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedRecordIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedRecordIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
    setConfirming(false);
  };

  const toggleRecord = (id: string) => {
    setSelectedRecordIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
    setConfirming(false);
  };

  const handleBatchDelete = async () => {
    setError(null);
    if (!canManageClass(classId)) {
      setError(`Bạn không có quyền xóa điểm của lớp ${classId}.`);
      return;
    }
    if (isLocked && !isAllPermitted && !hasSupplementalGrant) {
      setError(
        leaderEntryStatus.message ||
          `Sổ điểm Tuần ${currentWeek} đã khóa sổ. Không thể xóa điểm.`
      );
      return;
    }
    if (selectedRecordsToDelete.length === 0) {
      setError('Vui lòng chọn ít nhất 1 bản ghi điểm cần xóa.');
      return;
    }

    setDeleting(true);
    try {
      const count = await batchDeletePointRecords(
        selectedRecordsToDelete.map((r) => ({ id: r.id, classId: r.classId || classId })),
        classId
      );
      onSuccess?.(count);
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Không thể xóa hàng loạt bản ghi điểm. Vui lòng thử lại.');
      setConfirming(false);
    } finally {
      setDeleting(false);
    }
  };

  const plusCount = matchingRecords.filter((r) => r.type === 'plus').length;
  const minusCount = matchingRecords.filter((r) => r.type === 'minus').length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-4 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="w-full max-w-3xl max-h-[90vh] rounded-3xl bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-gradient-to-r from-rose-50/80 via-white to-amber-50/40 dark:from-rose-950/30 dark:via-slate-900 dark:to-slate-900">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-rose-600 text-white flex items-center justify-center shadow-md shadow-rose-500/20 shrink-0">
              <Trash2 className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-rose-100 dark:bg-rose-950/80 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                  TỔ {currentGroup} • TUẦN {currentWeek}
                </span>
                <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                  Xóa Điểm Hàng Loạt ({selectedStudents.length} học sinh)
                </h3>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Chọn các lượt cộng / trừ điểm cần thu hồi khỏi sổ thi đua tuần này
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={deleting}
            className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl hover:bg-slate-200/70 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Selected Students Summary Chips */}
        <div className="px-5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200/80 dark:border-slate-800 flex items-center gap-1.5 flex-wrap text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-slate-600 dark:text-slate-300 mr-1">
            <Users className="w-3.5 h-3.5 text-blue-600" />
            Học sinh đã chọn:
          </span>
          {selectedStudents.map((stu) => (
            <span
              key={stu.id}
              className="px-2 py-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold text-slate-800 dark:text-slate-200 text-[11px]"
            >
              {stu.name}
            </span>
          ))}
        </div>

        {/* Filter & Search Bar */}
        <div className="px-5 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setFilterType('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer border ${
                filterType === 'all'
                  ? 'bg-slate-800 text-white border-slate-800 dark:bg-blue-600 dark:border-blue-600'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
              }`}
            >
              Tất cả ({matchingRecords.length})
            </button>
            <button
              type="button"
              onClick={() => setFilterType('plus')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer border flex items-center gap-1 ${
                filterType === 'plus'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100'
              }`}
            >
              <Plus className="w-3 h-3" /> Điểm cộng ({plusCount})
            </button>
            <button
              type="button"
              onClick={() => setFilterType('minus')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer border flex items-center gap-1 ${
                filterType === 'minus'
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-rose-50/70 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800 hover:bg-rose-100'
              }`}
            >
              <Minus className="w-3 h-3" /> Điểm trừ ({minusCount})
            </button>
          </div>

          <div className="relative w-full sm:w-56">
            <Search className="absolute left-3 top-2 w-3.5 h-3.5 text-slate-400" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Lọc theo tên, lỗi, môn..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 py-1.5 pl-8 pr-3 text-xs outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {/* Select All Row */}
        {filteredRecords.length > 0 && (
          <div className="px-5 py-2 bg-slate-50/80 dark:bg-slate-800/40 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer font-bold text-slate-700 dark:text-slate-200 select-none">
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectAllVisible}
                className="w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer"
              />
              <span>
                {allVisibleSelected
                  ? 'Bỏ chọn tất cả mục đang hiển thị'
                  : `Chọn tất cả (${filteredRecords.length} mục đang hiển thị)`}
              </span>
            </label>
            <span className="font-bold text-rose-700 dark:text-rose-400">
              Đã chọn: {selectedRecordsToDelete.length} / {matchingRecords.length} bản ghi
            </span>
          </div>
        )}

        {/* Error banner */}
        {error && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        {/* Records List */}
        <div className="p-4 sm:p-5 overflow-y-auto flex-1 space-y-2">
          {filteredRecords.length === 0 ? (
            <div className="text-center py-10 text-slate-400 text-xs space-y-2">
              <CheckCircle2 className="w-8 h-8 mx-auto text-slate-300" />
              <p>
                {matchingRecords.length === 0
                  ? 'Các học sinh đã chọn chưa có bản ghi điểm nào trong tuần này.'
                  : 'Không có bản ghi điểm nào khớp với bộ lọc hiện tại.'}
              </p>
            </div>
          ) : (
            filteredRecords.map((r) => {
              const isChecked = selectedRecordIds.includes(r.id);
              return (
                <label
                  key={r.id}
                  className={`p-3 rounded-xl border flex items-start gap-3 transition cursor-pointer select-none ${
                    isChecked
                      ? 'border-rose-300 dark:border-rose-700 bg-rose-50/60 dark:bg-rose-950/30 shadow-2xs'
                      : 'border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-800/40 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleRecord(r.id)}
                    className="mt-1 w-4 h-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500 cursor-pointer shrink-0"
                  />

                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-xs text-slate-900 dark:text-white bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700">
                        {r.studentName}
                      </span>
                      <span className="font-bold text-xs text-slate-800 dark:text-slate-100">
                        {r.ruleTitle}
                      </span>
                      {r.multiplier && r.multiplier > 1 && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950/60 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-700/60 inline-flex items-center gap-0.5">
                          <ShieldAlert className="w-3 h-3" /> Lỗi trường x{r.multiplier}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap text-xs text-slate-700 dark:text-slate-300">
                      {r.dayOfWeek && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700/60 font-bold text-[10px]">
                          {r.dayOfWeek}
                        </span>
                      )}
                      {r.subject && (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950/60 text-indigo-900 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-700/60 font-bold text-[10px]">
                          Môn: {r.subject}
                        </span>
                      )}
                      <span className="text-[11px] font-medium">
                        {r.faultOrReward || r.reason}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 text-[10px] text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <User className="w-3 h-3" />
                        {r.creatorName}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(r.createdAt).toLocaleString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          day: '2-digit',
                          month: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>

                  <span
                    className={`shrink-0 font-black text-xs px-2.5 py-1 rounded-lg ${
                      r.type === 'plus'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                    }`}
                  >
                    {r.type === 'plus' ? `+${r.points}` : `-${r.points}`}đ
                  </span>
                </label>
              );
            })
          )}
        </div>

        {/* Confirmation Banner & Footer */}
        <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 space-y-3">
          {selectedRecordsToDelete.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
              <span className="font-bold text-slate-700 dark:text-slate-200">
                Phạm vi xóa: <b className="text-rose-600">{selectedRecordsToDelete.length} bản ghi</b> của{' '}
                <b>{impactSummary.affectedStudentsCount} học sinh</b>
              </span>
              <div className="flex items-center gap-3 font-bold">
                {impactSummary.plusRemoved > 0 && (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    Thu hồi điểm cộng: +{impactSummary.plusRemoved}đ
                  </span>
                )}
                {impactSummary.minusRemoved > 0 && (
                  <span className="text-rose-700 dark:text-rose-400">
                    Gỡ bỏ điểm trừ: -{impactSummary.minusRemoved}đ
                  </span>
                )}
              </div>
            </div>
          )}

          {confirming ? (
            <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2 text-xs text-rose-900 dark:text-rose-200">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>
                  <b>Xác nhận xóa vĩnh viễn {selectedRecordsToDelete.length} bản ghi điểm?</b> Hành động này không thể hoàn tác và sẽ cập nhật lại điểm của tổ ngay lập tức.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0 justify-end">
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  disabled={deleting}
                  className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Quay lại
                </button>
                <button
                  type="button"
                  onClick={handleBatchDelete}
                  disabled={deleting}
                  className="px-4 py-2 rounded-xl text-xs font-black bg-rose-600 hover:bg-rose-700 text-white shadow-md shadow-rose-600/20 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{deleting ? 'Đang xóa...' : `Xóa vĩnh viễn (${selectedRecordsToDelete.length})`}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={selectedRecordsToDelete.length === 0 || deleting}
                onClick={() => setConfirming(true)}
                className="px-5 py-2.5 rounded-xl text-xs font-black bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white shadow-lg shadow-rose-600/20 flex items-center gap-2 transition cursor-pointer active:scale-95"
              >
                <Trash2 className="w-4 h-4" />
                <span>Xóa {selectedRecordsToDelete.length} bản ghi đã chọn</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
