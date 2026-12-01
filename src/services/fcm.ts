import { doc, setDoc, deleteDoc } from 'firebase/firestore';
import {
  deleteToken,
  getMessaging,
  getToken,
  isSupported as isFcmMessagingSupported,
  onMessage,
  MessagePayload,
} from 'firebase/messaging';
import { app, db, firebaseConfig } from '../firebase/config.ts';
import { getInMemoryBearerToken } from '../utils/sessionTokenStore.ts';

const PUSH_PREF_KEY = 'quanlyndd_push_enabled_v1';
const FCM_TOKEN_STORAGE_KEY = 'quanlyndd_fcm_token_v1';
const FCM_SW_URL = '/firebase-messaging-sw.js';
const FCM_SW_SCOPE = '/firebase-cloud-messaging-push-scope';
const FCM_TOKENS_COLLECTION = 'fcm_tokens';

export interface FcmEnableResult {
  ok: boolean;
  mode: 'fcm' | 'sw_local' | 'denied' | 'unsupported';
  permission: NotificationPermission | 'unsupported';
  token?: string;
  message: string;
}

export interface FcmBackendStatus {
  vapidConfigured: boolean;
  senderConfigured: boolean;
  registeredCount: number;
  projectId: string;
}

export function getFcmVapidKey(): string {
  const env: Record<string, string | undefined> =
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};
  return (env.VITE_FIREBASE_VAPID_KEY || '').trim();
}

export function isPushPreferenceEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(PUSH_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

export function getNotificationPermissionState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function registerScopedFcmServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  const params = new URLSearchParams({
    apiKey: firebaseConfig.apiKey || '',
    authDomain: firebaseConfig.authDomain || '',
    projectId: firebaseConfig.projectId || '',
    storageBucket: firebaseConfig.storageBucket || '',
    messagingSenderId: firebaseConfig.messagingSenderId || '',
    appId: firebaseConfig.appId || '',
  });
  const swScript = `${FCM_SW_URL}?${params.toString()}`;
  return navigator.serviceWorker.register(swScript, { scope: FCM_SW_SCOPE });
}

export async function fetchFcmBackendStatus(): Promise<FcmBackendStatus | null> {
  try {
    const resp = await fetch('/api/fcm/status');
    if (!resp.ok) return null;
    const data = await resp.json();
    return {
      vapidConfigured: Boolean(getFcmVapidKey()),
      senderConfigured: Boolean(data?.senderConfigured),
      registeredCount: Number(data?.registeredCount || 0),
      projectId: String(data?.projectId || firebaseConfig.projectId || ''),
    };
  } catch {
    return null;
  }
}

export async function enablePushNotifications(userCtx: {
  classId: string;
  role?: string;
  username?: string;
  assignedGroup?: number;
}): Promise<FcmEnableResult> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      ok: false,
      mode: 'unsupported',
      permission: 'unsupported',
      message: 'Trình duyệt hiện tại chưa hỗ trợ thông báo đẩy Web Push.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }

  if (permission !== 'granted') {
    try {
      localStorage.setItem(PUSH_PREF_KEY, 'false');
    } catch {}
    return {
      ok: false,
      mode: 'denied',
      permission,
      message:
        permission === 'denied'
          ? 'Thông báo đã bị chặn trong cài đặt trình duyệt. Hãy bật lại quyền Thông báo cho trang web này.'
          : 'Bạn chưa cấp quyền nhận thông báo.',
    };
  }

  try {
    localStorage.setItem(PUSH_PREF_KEY, 'true');
  } catch {}

  const vapidKey = getFcmVapidKey();
  const fcmSupported = await isFcmMessagingSupported().catch(() => false);

  if (vapidKey && fcmSupported) {
    try {
      const swReg = await registerScopedFcmServiceWorker();
      if (swReg) {
        const messaging = getMessaging(app);
        const token = await getToken(messaging, {
          vapidKey,
          serviceWorkerRegistration: swReg,
        });
        if (token) {
          const tokenHash = await sha256Hex(token);
          try {
            localStorage.setItem(FCM_TOKEN_STORAGE_KEY, token);
          } catch {}

          const safeRole = userCtx.role || 'guest';
          const safeClassId = userCtx.classId || '8A1';

          // Persist device subscription in Firestore fcm_tokens/{tokenHash}
          await setDoc(
            doc(db, FCM_TOKENS_COLLECTION, tokenHash),
            {
              token,
              tokenHash,
              classId: safeClassId,
              role: safeRole,
              ...(userCtx.username ? { username: userCtx.username } : {}),
              ...(typeof userCtx.assignedGroup === 'number'
                ? { assignedGroup: userCtx.assignedGroup }
                : {}),
              platform: /iphone|ipad|ipod/i.test(navigator.userAgent)
                ? 'ios'
                : /android/i.test(navigator.userAgent)
                ? 'android'
                : 'web',
              enabled: true,
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );

          // Register with backend for topic subscriptions & server FCM push registry
          await fetch('/api/fcm/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token,
              tokenHash,
              classId: safeClassId,
              role: safeRole,
              username: userCtx.username,
              assignedGroup: userCtx.assignedGroup,
            }),
          }).catch(() => null);

          return {
            ok: true,
            mode: 'fcm',
            permission: 'granted',
            token,
            message: 'Đã kích hoạt thông báo đẩy FCM thành công cho thiết bị này!',
          };
        }
      }
    } catch (err) {
      console.warn('[FCM] Falling back to Service Worker local notifications:', err);
    }
  }

  return {
    ok: true,
    mode: 'sw_local',
    permission: 'granted',
    message: vapidKey
      ? 'Đã bật thông báo qua Service Worker trên trình duyệt này.'
      : 'Đã bật thông báo trình duyệt qua Service Worker (chưa cấu hình VITE_FIREBASE_VAPID_KEY cho FCM nền).',
  };
}

export async function disablePushNotifications(): Promise<void> {
  try {
    localStorage.setItem(PUSH_PREF_KEY, 'false');
  } catch {}

  let storedToken = '';
  try {
    storedToken = localStorage.getItem(FCM_TOKEN_STORAGE_KEY) || '';
    localStorage.removeItem(FCM_TOKEN_STORAGE_KEY);
  } catch {}

  if (storedToken) {
    try {
      const tokenHash = await sha256Hex(storedToken);
      await deleteDoc(doc(db, FCM_TOKENS_COLLECTION, tokenHash)).catch(() => null);
      await fetch('/api/fcm/unregister', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: storedToken, tokenHash }),
      }).catch(() => null);
    } catch {}
  }

  try {
    const fcmSupported = await isFcmMessagingSupported().catch(() => false);
    if (fcmSupported && getFcmVapidKey()) {
      const messaging = getMessaging(app);
      await deleteToken(messaging).catch(() => false);
    }
  } catch {}
}

export async function showLocalServiceWorkerNotification(opts: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  const url = opts.url || '/thong-bao';
  const tag = opts.tag || `ndd-notif-${Date.now()}`;

  try {
    if ('serviceWorker' in navigator) {
      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ||
        (await navigator.serviceWorker.ready.catch(() => undefined));
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(opts.title, {
          body: opts.body,
          icon: '/pwa-192x192.png',
          badge: '/pwa-192x192.png',
          tag,
          data: { url },
        });
        return true;
      }
    }
    new Notification(opts.title, {
      body: opts.body,
      icon: '/pwa-192x192.png',
      tag,
    });
    return true;
  } catch {
    return false;
  }
}

export async function subscribeForegroundFcmMessages(
  callback: (payload: MessagePayload) => void
): Promise<() => void> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined' || !getFcmVapidKey()) {
    return () => {};
  }
  if (Notification.permission !== 'granted') {
    return () => {};
  }
  try {
    const supported = await isFcmMessagingSupported();
    if (!supported) return () => {};
    const messaging = getMessaging(app);
    return onMessage(messaging, callback);
  } catch {
    return () => {};
  }
}

export async function dispatchRemoteFcmPush(payload: {
  title: string;
  message: string;
  classId: string;
  targetGroup?: 'all' | number;
  targetAudience?: 'all' | 'phhs' | 'students' | 'cadre';
  notifId?: string;
}): Promise<{ sent: number; skipped?: boolean; reason?: string } | null> {
  try {
    let token = getInMemoryBearerToken();
    if (!token) {
      const { auth } = await import('../firebase/config.ts');
      if (auth.currentUser) {
        token = await auth.currentUser.getIdToken().catch(() => null);
      }
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const resp = await fetch('/api/fcm/send', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}
