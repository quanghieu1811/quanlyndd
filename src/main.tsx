import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

registerSW({
  immediate: false,
  onNeedRefresh() {
    // Do not auto-reload mid-session; updated SW will apply on next fresh load
  },
  onNeedReload() {
    // Prevent forced reload loops from external/dev SW activations
  },
  onOfflineReady() {},
  onRegisterError() {},
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
