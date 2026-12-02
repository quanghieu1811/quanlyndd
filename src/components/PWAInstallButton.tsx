import React, { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';
import { Download, Share, PlusSquare, Smartphone, X } from 'lucide-react';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
  onActionDone?: () => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  fullWidth = false,
  onActionDone,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={async () => {
          await install();
          onActionDone?.();
        }}
        title="Cài đặt ứng dụng về màn hình chính để mở nhanh và dùng ngoại tuyến"
        className={`flex items-center justify-center gap-1.5 rounded-xl bg-red-700 hover:bg-red-800 text-white font-bold shadow-xs transition cursor-pointer whitespace-nowrap ${
          fullWidth ? 'w-full min-h-[44px] px-4 text-sm' : compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs'
        }`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>Cài App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Hướng dẫn thêm ứng dụng vào Màn hình chính iPhone / iPad"
          className={`flex items-center justify-center gap-1.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/60 font-bold transition cursor-pointer whitespace-nowrap ${
            fullWidth ? 'w-full min-h-[44px] px-4 text-sm' : compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs'
          }`}
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
          <span>Cài trên iOS</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#181113] border border-slate-200 dark:border-[#2f2024] p-5 shadow-2xl space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  Cài đặt trên iPhone / iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ol className="space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                <li className="flex items-start gap-2">
                  <Share className="w-4 h-4 text-red-700 dark:text-red-400 shrink-0 mt-0.5" />
                  <span>
                    1. Mở trang web bằng trình duyệt <strong>Safari</strong> và chạm biểu tượng <strong>Chia sẻ (Share)</strong> ở thanh dưới cùng.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <PlusSquare className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>
                    2. Cuộn xuống và chọn <strong>Thêm vào MH chính (Add to Home Screen)</strong>, sau đó bấm <strong>Thêm</strong>.
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => {
                  setShowIOSGuide(false);
                  onActionDone?.();
                }}
                className="w-full min-h-[42px] rounded-xl bg-red-700 hover:bg-red-800 text-white text-xs font-bold cursor-pointer transition"
              >
                Đã hiểu
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
