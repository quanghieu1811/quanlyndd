import React, { useEffect, useRef, useState } from 'react';
import { Clock, LogOut, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';

interface IdleTimeoutModalProps {
  idleTimeoutMinutes: number;
  paused?: boolean;
  onIdleLoggedOut?: () => void;
}

const WARNING_WINDOW_SECONDS = 60;

export const IdleTimeoutModal: React.FC<IdleTimeoutModalProps> = ({
  idleTimeoutMinutes,
  paused = false,
  onIdleLoggedOut,
}) => {
  const { currentUser, logout } = useAuth();
  const [showWarning, setShowWarning] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(WARNING_WINDOW_SECONDS);

  const lastActivityRef = useRef<number>(Date.now());
  const warningVisibleRef = useRef<boolean>(false);
  const logoutTriggeredRef = useRef<boolean>(false);
  const lastEventTouchRef = useRef<number>(0);

  const isEnabled = Boolean(currentUser && !paused && idleTimeoutMinutes > 0);

  const resetActivityTimer = () => {
    lastActivityRef.current = Date.now();
    logoutTriggeredRef.current = false;
    if (warningVisibleRef.current) {
      warningVisibleRef.current = false;
      setShowWarning(false);
    }
  };

  useEffect(() => {
    if (!isEnabled) {
      warningVisibleRef.current = false;
      logoutTriggeredRef.current = false;
      setShowWarning(false);
      return;
    }

    resetActivityTimer();

    const handleActivity = () => {
      // Do not dismiss warning modal via accidental mouse hover; user clicks "Tiếp tục làm việc"
      if (warningVisibleRef.current) return;
      const now = Date.now();
      if (now - lastEventTouchRef.current < 2000) return;
      lastEventTouchRef.current = now;
      lastActivityRef.current = now;
    };

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'pointerdown',
      'scroll',
      'touchstart',
    ];
    events.forEach((evt) => window.addEventListener(evt, handleActivity, { passive: true }));

    const totalIdleMs = Math.max(1, idleTimeoutMinutes) * 60 * 1000;
    const warningLeadMs = Math.min(WARNING_WINDOW_SECONDS * 1000, Math.floor(totalIdleMs * 0.5));

    const ticker = window.setInterval(() => {
      const elapsed = Date.now() - lastActivityRef.current;
      const msLeft = totalIdleMs - elapsed;

      if (msLeft <= 0) {
        if (!logoutTriggeredRef.current) {
          logoutTriggeredRef.current = true;
          warningVisibleRef.current = false;
          setShowWarning(false);
          void logout('idle_timeout').finally(() => {
            onIdleLoggedOut?.();
          });
        }
        return;
      }

      if (msLeft <= warningLeadMs) {
        const secsLeft = Math.max(1, Math.ceil(msLeft / 1000));
        if (!warningVisibleRef.current) {
          warningVisibleRef.current = true;
          setShowWarning(true);
        }
        setRemainingSeconds(secsLeft);
      } else if (warningVisibleRef.current) {
        warningVisibleRef.current = false;
        setShowWarning(false);
      }
    }, 1000);

    return () => {
      window.clearInterval(ticker);
      events.forEach((evt) => window.removeEventListener(evt, handleActivity));
    };
  }, [isEnabled, idleTimeoutMinutes, currentUser?.username]);

  if (!isEnabled || !showWarning) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="idle-timeout-title"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/65 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-6 shadow-xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3
              id="idle-timeout-title"
              className="text-base font-bold text-slate-900 dark:text-white"
            >
              Phiên đăng nhập sắp tự động kết thúc
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
              Không ghi nhận thao tác trên tài khoản{' '}
              <span className="font-mono font-semibold text-slate-900 dark:text-white">
                @{currentUser?.username}
              </span>{' '}
              trong gần {idleTimeoutMinutes} phút. Hệ thống sẽ tự động đăng xuất để bảo vệ dữ liệu trường học.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-4 py-3 flex items-center justify-between">
          <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
            Thời gian còn lại trước khi đăng xuất
          </span>
          <span className="font-mono tabular-nums text-lg font-bold text-amber-700 dark:text-amber-300">
            {remainingSeconds}s
          </span>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => {
              warningVisibleRef.current = false;
              setShowWarning(false);
              void logout('manual');
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Đăng xuất ngay</span>
          </button>
          <button
            type="button"
            onClick={resetActivityTimer}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Tiếp tục làm việc</span>
          </button>
        </div>
      </div>
    </div>
  );
};
