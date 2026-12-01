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

async function clearStaleCachesAndSwAndReload(storageKey: string) {
  try {
    const lastReload = Number(sessionStorage.getItem(storageKey) || '0');
    if (Date.now() - lastReload <= 20000) return;
    sessionStorage.setItem(storageKey, String(Date.now()));
  } catch {
    return;
  }

  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        regs.map((reg) => {
          const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
          if (!scriptUrl.includes('firebase-messaging-sw.js')) {
            return reg.unregister().catch(() => false);
          }
          return Promise.resolve(false);
        })
      );
    }
    if ('caches' in window && caches.keys) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
    }
  } catch {
    // Ignore cleanup errors
  }
  window.location.reload();
}

if (import.meta.env.DEV) {
  // Ensure stale dev Service Workers from earlier builds never intercept Vite dev modules or CSS
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    const controllerUrl = navigator.serviceWorker.controller?.scriptURL || '';
    const controlledByStaleSw = Boolean(controllerUrl && !controllerUrl.includes('firebase-messaging-sw.js'));
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        const unregisterPromises = regs
          .filter((reg) => {
            const scriptUrl = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
            return !scriptUrl.includes('firebase-messaging-sw.js');
          })
          .map((reg) => reg.unregister().catch(() => false));
        return Promise.all(unregisterPromises);
      })
      .then((results) => {
        if (controlledByStaleSw && results.some(Boolean)) {
          clearStaleCachesAndSwAndReload('ndd_dev_sw_reload_ts');
        }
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

// Verify Tailwind CSS actually loaded & applied; auto-recover if a stale cache served broken/404 CSS
function verifyStylesheetLoaded() {
  try {
    const ready = getComputedStyle(document.documentElement).getPropertyValue('--ndd-css-ready').trim();
    if (ready === '1') return;
    clearStaleCachesAndSwAndReload('ndd_css_recover_ts');
  } catch {
    // Ignore
  }
}

if (document.readyState === 'complete') {
  setTimeout(verifyStylesheetLoaded, 150);
} else {
  window.addEventListener('load', () => setTimeout(verifyStylesheetLoaded, 150), { once: true });
}
