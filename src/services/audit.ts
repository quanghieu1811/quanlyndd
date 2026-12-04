import { doc, setDoc } from 'firebase/firestore';
import { auth, db, ADMIN_EMAILS } from '../firebase/config.ts';
import {
  AuditCategory,
  AuditLogEntry,
  AuditSeverity,
  SecurityLockoutEntry,
} from '../types.ts';
import { getInMemoryBearerToken } from '../utils/sessionTokenStore.ts';

export interface AuditEventInput {
  category: AuditCategory;
  severity?: AuditSeverity;
  action: string;
  summary: string;
  target?: string;
  classId?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface SecurityOverviewResponse {
  success: boolean;
  logs: AuditLogEntry[];
  lockouts: SecurityLockoutEntry[];
  rateLimitStats?: {
    last24hCount: number;
    activeBuckets: number;
  };
  retentionMaxEntries?: number;
  message?: string;
}

function isFirebaseAdminClient(): boolean {
  const user = auth?.currentUser;
  return Boolean(
    user &&
      user.emailVerified &&
      user.email &&
      ADMIN_EMAILS.includes(user.email.toLowerCase())
  );
}

async function resolveAuthHeader(): Promise<string | null> {
  const bearer = getInMemoryBearerToken();
  if (bearer) {
    return `Bearer ${bearer}`;
  }
  const fbUser = auth?.currentUser;
  if (fbUser) {
    try {
      const idToken = await fbUser.getIdToken();
      if (idToken) return `Bearer ${idToken}`;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Ghi sự kiện vào Nhật ký kiểm toán (Audit Log) qua API máy chủ đã xác thực.
 * Không làm gián đoạn thao tác chính nếu offline hoặc chưa đăng nhập.
 */
export async function recordAuditEvent(input: AuditEventInput): Promise<void> {
  try {
    const authHeader = await resolveAuthHeader();
    if (!authHeader) return;

    const resp = await fetch('/api/security/audit-log', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({
        category: input.category,
        severity: input.severity || 'info',
        action: input.action,
        summary: input.summary,
        target: input.target,
        classId: input.classId,
        metadata: input.metadata,
      }),
    });

    if (!resp.ok) return;
    const data = (await resp.json().catch(() => null)) as {
      success?: boolean;
      entry?: AuditLogEntry;
      mirroredToFirestore?: boolean;
    } | null;

    // Nếu máy chủ chưa cấu hình Service Account và người dùng hiện tại là Firebase Admin,
    // đồng bộ bản ghi bất biến lên Firestore collection `audit_logs`.
    if (
      data?.success &&
      data.entry?.id &&
      !data.mirroredToFirestore &&
      isFirebaseAdminClient()
    ) {
      const cleanEntry: Record<string, any> = { ...data.entry };
      for (const k of Object.keys(cleanEntry)) {
        if (cleanEntry[k] === undefined) {
          delete cleanEntry[k];
        }
      }
      setDoc(doc(db, 'audit_logs', data.entry.id), cleanEntry).catch(() => {});
    }
  } catch {
    // Non-blocking audit trail
  }
}

export async function fetchSecurityOverview(params?: {
  category?: string;
  severity?: string;
  limit?: number;
}): Promise<SecurityOverviewResponse> {
  const authHeader = await resolveAuthHeader();
  if (!authHeader) {
    return {
      success: false,
      logs: [],
      lockouts: [],
      message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
    };
  }

  const queryParams = new URLSearchParams();
  if (params?.category && params.category !== 'all') {
    queryParams.set('category', params.category);
  }
  if (params?.severity && params.severity !== 'all') {
    queryParams.set('severity', params.severity);
  }
  if (typeof params?.limit === 'number') {
    queryParams.set('limit', String(params.limit));
  }

  const qs = queryParams.toString();
  const url = `/api/security/overview${qs ? `?${qs}` : ''}`;

  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: authHeader,
      },
    });
    const data = (await resp.json().catch(() => ({}))) as Partial<SecurityOverviewResponse>;
    if (!resp.ok || !data?.success) {
      return {
        success: false,
        logs: [],
        lockouts: [],
        message: data?.message || 'Không thể tải dữ liệu Nhật ký kiểm toán.',
      };
    }

    return {
      success: true,
      logs: Array.isArray(data.logs) ? data.logs : [],
      lockouts: Array.isArray(data.lockouts) ? data.lockouts : [],
      rateLimitStats: data.rateLimitStats,
      retentionMaxEntries: data.retentionMaxEntries,
    };
  } catch {
    return {
      success: false,
      logs: [],
      lockouts: [],
      message: 'Lỗi kết nối máy chủ khi tải Nhật ký kiểm toán.',
    };
  }
}

export async function unlockSecurityTarget(
  key: string
): Promise<{ success: boolean; message?: string }> {
  const authHeader = await resolveAuthHeader();
  if (!authHeader) {
    return { success: false, message: 'Chưa xác thực phiên Admin.' };
  }

  try {
    const resp = await fetch('/api/security/unlock-target', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({ key }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data?.success) {
      return {
        success: false,
        message: data?.message || 'Không thể mở khóa mục tiêu này.',
      };
    }
    return { success: true, message: data.message };
  } catch {
    return { success: false, message: 'Lỗi kết nối máy chủ khi mở khóa.' };
  }
}
