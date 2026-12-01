import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { AppErrorBoundary } from './components/AppErrorBoundary.tsx';
import './index.css';

declare global {
  interface Window {
    __APP_MOUNTED__?: boolean;
  }
}

// Recover cleanly if a Vite lazy-loaded chunk fails after a new deployment
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  try {
    const lastReload = Number(sessionStorage.getItem('ndd_chunk_reload_ts') || '0');
    if (Date.now() - lastReload > 15000) {
      sessionStorage.setItem('ndd_chunk_reload_ts', String(Date.now()));
      window.location.reload();
    }
  } catch {
    window.location.reload();
  }
});

if (import.meta.env.DEV) {
  // Ensure stale dev Service Workers from earlier builds never intercept Vite dev modules
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        regs.forEach((reg) => {
          const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
          if (!scriptUrl.includes('firebase-messaging-sw.js')) {
            reg.unregister().catch(() => {});
          }
        });
      })
      .catch(() => {});
  }
} else {
  registerSW({
    immediate: true,
    onNeedRefresh() {
      // New SW activates automatically via skipWaiting + clientsClaim without disrupting active input
    },
    onOfflineReady() {},
    onRegisterError() {},
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);

window.__APP_MOUNTED__ = true;
