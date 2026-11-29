import React from 'react';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';
import { WifiOff } from 'lucide-react';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 text-white px-3.5 py-2 text-xs font-bold shadow-lg border border-amber-500"
    >
      <WifiOff className="w-4 h-4 shrink-0" />
      <span>Chế độ Ngoại tuyến — Đang sử dụng dữ liệu đã lưu</span>
    </div>
  );
};
