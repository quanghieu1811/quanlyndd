import express, { NextFunction, Request, Response } from 'express';
import dotenv from 'dotenv';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { initializeApp, getApps } from 'firebase/app';
import { getFirestore, doc, getDoc, collection, getDocs } from 'firebase/firestore';
import {
  evaluatePasswordStrength,
  SYSTEM_LEGACY_DEFAULT_PASSWORDS,
} from '../src/utils/passwordPolicy.ts';

dotenv.config();

const ADMIN_EMAILS = ['quanghieun370@gmail.com', 'quanghieu18112013@gmail.com'];
const ADMIN_EMAIL = 'quanghieun370@gmail.com';
const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const GOOGLE_LINK_SECRET = process.env.GOOGLE_LINK_SECRET?.trim() || SESSION_SECRET;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function loadFirebaseConfigForServer() {
  let fileCfg: Record<string, any> = {};
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    }
  } catch {
    // Ignore file read errors
  }

  return {
    firebaseConfig: {
      apiKey: process.env.VITE_FIREBASE_API_KEY || process.env.FIREBASE_API_KEY || fileCfg.apiKey || '',
      authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || process.env.FIREBASE_AUTH_DOMAIN || fileCfg.authDomain || '',
      projectId: process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || fileCfg.projectId || '',
      storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || process.env.FIREBASE_STORAGE_BUCKET || fileCfg.storageBucket || '',
      messagingSenderId:
        process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || process.env.FIREBASE_MESSAGING_SENDER_ID || fileCfg.messagingSenderId || '',
      appId: process.env.VITE_FIREBASE_APP_ID || process.env.FIREBASE_APP_ID || fileCfg.appId || '',
    },
    databaseId:
      process.env.VITE_FIREBASE_DATABASE_ID || process.env.FIREBASE_DATABASE_ID || fileCfg.firestoreDatabaseId || '',
  };
}

let serverFirestoreDb: ReturnType<typeof getFirestore> | null = null;
function getServerFirestoreDb() {
  if (serverFirestoreDb) return serverFirestoreDb;
  const { firebaseConfig, databaseId } = loadFirebaseConfigForServer();
  const appName = 'server-auth-verifier';
  const appInstance =
    getApps().find((a) => a.name === appName) || initializeApp(firebaseConfig, appName);
  serverFirestoreDb = databaseId ? getFirestore(appInstance, databaseId) : getFirestore(appInstance);
  return serverFirestoreDb;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function hashPbkdf2Sha256(password: string, salt: string, iterations = 100000): string {
  return crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('hex');
}

function verifyPbkdf2Sha256(password: string, storedHash: string, salt: string, iterations = 100000): boolean {
  if (!password || !storedHash || !salt) return false;
  const derived = hashPbkdf2Sha256(password, salt, iterations);
  return timingSafeStringEqual(derived, storedHash);
}

interface ServerSessionPayload {
  username: string;
  role: string;
  authMethod?: 'password' | 'google';
  displayName?: string;
  classId?: string;
  assignedGroup?: number;
  studentId?: string;
  studentName?: string;
  mustChangePassword?: boolean;
  issuedAt: number;
  expiresAt: number;
}

function signServerToken(user: Omit<ServerSessionPayload, 'issuedAt' | 'expiresAt'>): string {
  const now = Date.now();
  const payload: ServerSessionPayload = {
    ...user,
    issuedAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifyServerToken(token?: string | null): ServerSessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  if (!timingSafeStringEqual(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as ServerSessionPayload;
    if (!parsed.username || !parsed.role || typeof parsed.expiresAt !== 'number') return null;
    if (Date.now() > parsed.expiresAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') return null;
  if (!authHeader.startsWith('Bearer ')) return null;
  return authHeader.slice(7).trim() || null;
}

let cachedGoogleCerts: { certs: Record<string, string>; expiresAt: number } | null = null;
async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  if (cachedGoogleCerts && Date.now() < cachedGoogleCerts.expiresAt) {
    return cachedGoogleCerts.certs;
  }
  const resp = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
  );
  if (!resp.ok) {
    throw new Error('Failed to fetch Firebase public certificates.');
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSec = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) : 3600;
  cachedGoogleCerts = {
    certs,
    expiresAt: Date.now() + maxAgeSec * 1000,
  };
  return certs;
}

async function verifyFirebaseIdToken(
  idToken: string
): Promise<{ email: string; uid: string; emailVerified: boolean; name?: string } | null> {
  try {
    const parts = idToken.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf-8'));
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));

    const { firebaseConfig } = loadFirebaseConfigForServer();
    const projectId = firebaseConfig.projectId;
    if (!projectId || header.alg !== 'RS256' || !header.kid) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId) return null;
    if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;

    const certs = await getFirebasePublicCerts();
    const cert = certs[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const sigBuffer = Buffer.from(sigB64, 'base64url');
    const isValidSig = verifier.verify(cert, sigBuffer);
    if (!isValidSig) return null;

    if (payload.email_verified !== true || typeof payload.email !== 'string' || !payload.email) {
      return null;
    }

    return {
      email: payload.email,
      uid: payload.sub,
      emailVerified: true,
      name: typeof payload.name === 'string' ? payload.name : undefined,
    };
  } catch {
    return null;
  }
}

async function verifyFirebaseAdminIdToken(idToken: string): Promise<{ email: string; uid: string } | null> {
  const verified = await verifyFirebaseIdToken(idToken);
  if (!verified || !ADMIN_EMAILS.includes(verified.email.toLowerCase())) return null;
  return { email: verified.email, uid: verified.uid };
}

function signGoogleLinkProof(uid: string, email: string, linkedUsername: string, linkedRole: string): string {
  const payload = `${uid}:${email.toLowerCase()}:${linkedUsername}:${linkedRole}`;
  return crypto.createHmac('sha256', GOOGLE_LINK_SECRET).update(payload).digest('base64url');
}

function verifyGoogleLinkProof(
  uid: string,
  email: string,
  linkedUsername: string,
  linkedRole: string,
  linkProof: string
): boolean {
  if (!uid || !email || !linkedUsername || !linkedRole || !linkProof) return false;
  const expected = signGoogleLinkProof(uid, email, linkedUsername, linkedRole);
  return timingSafeStringEqual(linkProof, expected);
}

function parseFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(parseFirestoreRestValue)
      : [];
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = parseFirestoreRestValue(v);
    }
    return out;
  }
  return undefined;
}

async function firestoreRestGet(
  collectionName: string,
  docId: string,
  idToken: string
): Promise<{ exists: boolean; data: Record<string, any> | null; status: number }> {
  const { firebaseConfig, databaseId } = loadFirebaseConfigForServer();
  const projectId = firebaseConfig.projectId;
  if (!projectId) {
    return { exists: false, data: null, status: 500 };
  }
  const dbSegment = databaseId ? encodeURIComponent(databaseId) : '(default)';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${dbSegment}/documents/${collectionName}/${encodeURIComponent(docId)}`;

  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (resp.status === 404) {
    return { exists: false, data: null, status: 404 };
  }

  if (!resp.ok) {
    return { exists: false, data: null, status: resp.status };
  }

  const json = (await resp.json()) as { fields?: Record<string, any> };
  const parsed: Record<string, any> = {};
  if (json.fields && typeof json.fields === 'object') {
    for (const [key, value] of Object.entries(json.fields)) {
      parsed[key] = parseFirestoreRestValue(value);
    }
  }
  return { exists: true, data: parsed, status: 200 };
}

function serverStudentNameToUsername(name: string, classId?: string): string {
  if (!name) return '';
  const noAccents = name
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
  const words = noAccents.split(/\s+/).filter(Boolean);
  const base = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join('');
  return classId ? `${base}${classId}` : base;
}

async function resolveSystemAccount(
  rawUsername: string
): Promise<{ username: string; accountData: Record<string, any> } | null> {
  const clean = rawUsername.trim();
  if (!clean) return null;
  const serverDb = getServerFirestoreDb();

  let accSnap = await getDoc(doc(serverDb, 'accounts', clean));
  if (!accSnap.exists()) {
    accSnap = await getDoc(doc(serverDb, 'accounts', clean.toLowerCase()));
  }

  if (accSnap.exists()) {
    return { username: accSnap.id, accountData: accSnap.data() };
  }

  const allAccsSnap = await getDocs(collection(serverDb, 'accounts'));
  const matched = allAccsSnap.docs.find(
    (d) =>
      d.id.toLowerCase() === clean.toLowerCase() ||
      String(d.data()?.username || '').toLowerCase() === clean.toLowerCase()
  );
  if (matched) {
    return { username: matched.id, accountData: matched.data() };
  }

  if (clean.toLowerCase() === 'admin') {
    return {
      username: 'admin',
      accountData: {
        username: 'admin',
        displayName: 'Nguyễn Quang Hiếu (Phụ trách CNTT & Admin)',
        role: 'admin',
      },
    };
  }

  // Fallback: check dynamically generated PHHS accounts from students collection
  const stuSnap = await getDocs(collection(serverDb, 'students'));
  const targetLower = clean.toLowerCase();
  for (const stuDoc of stuSnap.docs) {
    const stu = stuDoc.data();
    const stuName = typeof stu?.name === 'string' ? stu.name.trim() : '';
    if (!stuName) continue;
    const classId = typeof stu?.classId === 'string' && stu.classId ? stu.classId : '8A1';
    const phhsUsername = serverStudentNameToUsername(stuName, classId);
    const legacyUsername = serverStudentNameToUsername(stuName);
    if (
      phhsUsername.toLowerCase() === targetLower ||
      legacyUsername.toLowerCase() === targetLower
    ) {
      return {
        username: phhsUsername,
        accountData: {
          username: phhsUsername,
          displayName: `PHHS em ${stuName} (${classId})`,
          role: 'phhs',
          assignedGroup: typeof stu.group === 'number' ? stu.group : undefined,
          classId,
          studentId: stuDoc.id,
          studentName: stuName,
          studentSTT: typeof stu.stt === 'number' ? stu.stt : undefined,
        },
      };
    }
  }

  return null;
}

interface StoredCredentialRecord {
  username: string;
  hash: string;
  salt: string;
  iterations: number;
  updatedAt: string;
}

const SERVER_CREDENTIALS_FILE = path.resolve(process.cwd(), '.data', 'account_credentials.json');
const serverCredentialOverrides = new Map<string, StoredCredentialRecord>();
let serverCredentialsLoaded = false;

function ensureServerCredentialsLoaded(): void {
  if (serverCredentialsLoaded) return;
  serverCredentialsLoaded = true;
  try {
    if (fs.existsSync(SERVER_CREDENTIALS_FILE)) {
      const raw = fs.readFileSync(SERVER_CREDENTIALS_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          const rec = v as Partial<StoredCredentialRecord>;
          if (rec && typeof rec.hash === 'string' && typeof rec.salt === 'string' && rec.hash && rec.salt) {
            serverCredentialOverrides.set(k.toLowerCase(), {
              username: String(rec.username || k),
              hash: rec.hash,
              salt: rec.salt,
              iterations: typeof rec.iterations === 'number' ? rec.iterations : 100000,
              updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : '',
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn('Could not load server credential overrides:', err);
  }
}

function persistServerCredentialOverridesToDisk(): void {
  try {
    const dir = path.dirname(SERVER_CREDENTIALS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const obj: Record<string, StoredCredentialRecord> = {};
    for (const [k, v] of serverCredentialOverrides.entries()) {
      obj[k] = v;
    }
    fs.writeFileSync(SERVER_CREDENTIALS_FILE, JSON.stringify(obj, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch (err) {
    console.warn('Could not persist server credential overrides to disk (serverless/readonly FS?):', err);
  }
}

async function getServiceAccountTokenForScope(
  sa: { client_email: string; private_key: string },
  scope: string
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claimB64 = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope,
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${headerB64}.${claimB64}`);
  signer.end();
  const signatureB64 = signer.sign(sa.private_key).toString('base64url');
  const jwtAssertion = `${headerB64}.${claimB64}.${signatureB64}`;

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwtAssertion,
    }).toString(),
  });
  if (!tokenResp.ok) {
    const text = await tokenResp.text().catch(() => '');
    throw new Error(`Service account token exchange failed (${tokenResp.status}): ${text}`);
  }
  const tokenData = (await tokenResp.json()) as { access_token: string };
  return tokenData.access_token;
}

async function upsertCredentialToFirestoreWithServiceAccount(record: StoredCredentialRecord): Promise<boolean> {
  const sa = parseFcmServiceAccount();
  if (!sa) return false;
  try {
    const { firebaseConfig, databaseId } = loadFirebaseConfigForServer();
    const projectId = sa.project_id || firebaseConfig.projectId;
    if (!projectId) return false;
    const accessToken = await getServiceAccountTokenForScope(
      sa,
      'https://www.googleapis.com/auth/datastore'
    );
    const dbSegment = databaseId ? encodeURIComponent(databaseId) : '(default)';
    const writeOne = async (docId: string) => {
      const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${dbSegment}/documents/account_credentials/${encodeURIComponent(docId)}`;
      const resp = await fetch(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fields: {
            username: { stringValue: docId },
            hash: { stringValue: record.hash },
            salt: { stringValue: record.salt },
            iterations: { integerValue: String(record.iterations) },
            updatedAt: { stringValue: record.updatedAt },
          },
        }),
      });
      return resp.ok;
    };

    const okCanonical = await writeOne(record.username);
    if (record.username.toLowerCase() !== record.username) {
      await writeOne(record.username.toLowerCase());
    }
    return okCanonical;
  } catch (err) {
    console.warn('Firestore REST credential sync warning:', err);
    return false;
  }
}

async function saveServerCredentialRecord(record: StoredCredentialRecord): Promise<boolean> {
  ensureServerCredentialsLoaded();
  serverCredentialOverrides.set(record.username.toLowerCase(), record);
  persistServerCredentialOverridesToDisk();
  await upsertCredentialToFirestoreWithServiceAccount(record);
  return true;
}

async function getActiveCredentialRecord(
  resolvedUsername: string
): Promise<StoredCredentialRecord | null> {
  ensureServerCredentialsLoaded();
  const localRec = serverCredentialOverrides.get(resolvedUsername.toLowerCase()) || null;

  let firestoreRec: StoredCredentialRecord | null = null;
  try {
    const serverDb = getServerFirestoreDb();
    let credSnap = await getDoc(doc(serverDb, 'account_credentials', resolvedUsername));
    if (!credSnap.exists()) {
      credSnap = await getDoc(doc(serverDb, 'account_credentials', resolvedUsername.toLowerCase()));
    }
    if (credSnap.exists()) {
      const cred = credSnap.data();
      if (cred?.hash && cred?.salt) {
        firestoreRec = {
          username: String(cred.username || resolvedUsername),
          hash: String(cred.hash),
          salt: String(cred.salt),
          iterations: typeof cred.iterations === 'number' ? cred.iterations : 100000,
          updatedAt: typeof cred.updatedAt === 'string' ? cred.updatedAt : '',
        };
      }
    }
  } catch (err) {
    console.warn('Error reading Firestore account_credentials:', err);
  }

  if (localRec && firestoreRec) {
    const localMs = Date.parse(localRec.updatedAt) || 0;
    const fsMs = Date.parse(firestoreRec.updatedAt) || 0;
    return localMs >= fsMs ? localRec : firestoreRec;
  }
  return localRec || firestoreRec;
}

async function verifySystemPassword(
  resolvedUsername: string,
  accountData: Record<string, any>,
  rawPassword: string
): Promise<boolean> {
  const activeCred = await getActiveCredentialRecord(resolvedUsername);
  if (activeCred) {
    return verifyPbkdf2Sha256(
      rawPassword,
      activeCred.hash,
      activeCred.salt,
      activeCred.iterations
    );
  }

  const legacyPass = typeof accountData.password === 'string' ? accountData.password : '';
  return legacyPass ? timingSafeStringEqual(rawPassword, legacyPass) : rawPassword === '12345678';
}

const GOOGLE_LOGIN_WEAK_PROBE_CANDIDATES = Array.from(
  new Set([
    ...SYSTEM_LEGACY_DEFAULT_PASSWORDS,
    '123456',
    '123456789',
    '1234567890',
    '00000000',
    '11111111',
    'password',
    'admin123',
    'matkhau123',
    'qwerty123',
  ])
);

async function checkStoredAccountPasswordWeak(
  resolvedUsername: string,
  accountData: Record<string, any>
): Promise<{ isWeak: boolean; reasons: string[] }> {
  const policyContext = {
    username: String(accountData.username || resolvedUsername),
    displayName: accountData.displayName ? String(accountData.displayName) : undefined,
    studentName: accountData.studentName ? String(accountData.studentName) : undefined,
  };
  const activeCred = await getActiveCredentialRecord(resolvedUsername);

  if (!activeCred) {
    const legacyPass = typeof accountData.password === 'string' && accountData.password
      ? accountData.password
      : '12345678';
    const evalRes = evaluatePasswordStrength(legacyPass, policyContext);
    return { isWeak: !evalRes.isValid, reasons: evalRes.reasons };
  }

  for (const candidate of GOOGLE_LOGIN_WEAK_PROBE_CANDIDATES) {
    if (verifyPbkdf2Sha256(candidate, activeCred.hash, activeCred.salt, activeCred.iterations)) {
      const evalRes = evaluatePasswordStrength(candidate, policyContext);
      return {
        isWeak: true,
        reasons: evalRes.reasons.length
          ? evalRes.reasons
          : ['Mật khẩu hiện tại của tài khoản quá đơn giản hoặc trùng mật khẩu mặc định.'],
      };
    }
  }

  return { isWeak: false, reasons: [] };
}

// Chat AI model selection (Gemini 3 Flash Lite)
const CHAT_PRIMARY_MODEL = 'gemini-3.1-flash-lite';
const CHAT_SECONDARY_MODEL = 'gemini-3.5-flash-lite';

// OCR model selection (Gemma 4 Vision combined with Tesseract.js pre-OCR)
const OCR_PRIMARY_MODEL = 'gemma-4-31b-it';
const OCR_SECONDARY_MODEL = 'gemma-4-26b-a4b-it';

// Decisions API model selection (Gemini Decision 1)
const DECISIONS_MODEL = 'gemini-decision-1';

// ----------------------------------------------------------------------------
// MULTI-KEY API POOL & FAILOVER MANAGER (Supports multi-line env configuration)
// ----------------------------------------------------------------------------
interface ApiKeyHealthState {
  keyHash: string;
  cooldownUntil: number;
  invalidUntil: number;
  consecutiveFailures: number;
  successCount: number;
  lastErrorStatus?: number;
  lastUsedAt?: number;
}

const keyHealthRegistry = new Map<string, ApiKeyHealthState>();

function parseApiKeysFromRaw(raw?: string): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const normalized = raw.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
  const lines = normalized.split(/\r?\n/);
  const keys: string[] = [];

  for (const line of lines) {
    const segments = line.split(/[;,]/);
    for (const seg of segments) {
      let cleaned = seg.trim().replace(/\s+#.*$/, '').trim();
      if (!cleaned || cleaned.startsWith('#')) continue;
      if (
        (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
        (cleaned.startsWith("'") && cleaned.endsWith("'")) ||
        (cleaned.startsWith('`') && cleaned.endsWith('`'))
      ) {
        cleaned = cleaned.slice(1, -1).trim();
      }
      if (cleaned && !keys.includes(cleaned)) {
        keys.push(cleaned);
      }
    }
  }
  return keys;
}

export function getConfiguredGeminiApiKeys(): string[] {
  const sources = [
    process.env.VITE_GEMINI_API_KEY,
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEYS,
  ];
  const pool: string[] = [];
  for (const src of sources) {
    for (const key of parseApiKeysFromRaw(src)) {
      if (!pool.includes(key)) {
        pool.push(key);
      }
    }
  }
  return pool;
}

function hashApiKeyId(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 12);
}

function getOrInitKeyHealth(apiKey: string): ApiKeyHealthState {
  const keyHash = hashApiKeyId(apiKey);
  let state = keyHealthRegistry.get(keyHash);
  if (!state) {
    state = {
      keyHash,
      cooldownUntil: 0,
      invalidUntil: 0,
      consecutiveFailures: 0,
      successCount: 0,
    };
    keyHealthRegistry.set(keyHash, state);
  }
  return state;
}

function createGeminiClientForKey(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function createDecisionsClientForKey(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getOrderedGeminiApiKeys(now = Date.now()): {
  orderedKeys: Array<{ key: string; index: number; keyHash: string }>;
  totalKeys: number;
} {
  const keys = getConfiguredGeminiApiKeys();
  const ready: Array<{ key: string; index: number; keyHash: string }> = [];
  const cooling: Array<{ key: string; index: number; keyHash: string; retryAt: number }> = [];
  const invalid: Array<{ key: string; index: number; keyHash: string; retryAt: number }> = [];

  keys.forEach((key, index) => {
    const state = getOrInitKeyHealth(key);
    if (state.invalidUntil > now) {
      invalid.push({ key, index, keyHash: state.keyHash, retryAt: state.invalidUntil });
    } else if (state.cooldownUntil > now) {
      cooling.push({ key, index, keyHash: state.keyHash, retryAt: state.cooldownUntil });
    } else {
      ready.push({ key, index, keyHash: state.keyHash });
    }
  });

  cooling.sort((a, b) => a.retryAt - b.retryAt);
  invalid.sort((a, b) => a.retryAt - b.retryAt);

  const orderedKeys = [
    ...ready,
    ...cooling.map(({ key, index, keyHash }) => ({ key, index, keyHash })),
    ...invalid.map(({ key, index, keyHash }) => ({ key, index, keyHash })),
  ];

  return { orderedKeys, totalKeys: keys.length };
}

function markKeySuccess(apiKey: string): void {
  const state = getOrInitKeyHealth(apiKey);
  state.cooldownUntil = 0;
  state.invalidUntil = 0;
  state.consecutiveFailures = 0;
  state.successCount += 1;
  state.lastErrorStatus = undefined;
  state.lastUsedAt = Date.now();
}

function markKeyFailure(apiKey: string, err: unknown): void {
  const now = Date.now();
  const state = getOrInitKeyHealth(apiKey);
  const { status, message } = extractErrorDetails(err);
  const lower = message.toLowerCase();

  state.consecutiveFailures += 1;
  state.lastErrorStatus = status;
  state.lastUsedAt = now;

  if (isAuthKeyError(err)) {
    state.invalidUntil = now + 5 * 60 * 1000; // 5 minutes deprioritization for invalid/unauthorized key
    return;
  }

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  ) {
    state.cooldownUntil = now + 60 * 1000; // 60s cooldown when rate limited
    return;
  }

  state.cooldownUntil = now + 20 * 1000; // 20s transient cooldown for other upstream failures
}

function getKeyPoolSummary(now = Date.now()): {
  totalKeys: number;
  readyKeys: number;
  cooldownKeys: number;
  invalidKeys: number;
} {
  const keys = getConfiguredGeminiApiKeys();
  let readyKeys = 0;
  let cooldownKeys = 0;
  let invalidKeys = 0;

  for (const key of keys) {
    const state = getOrInitKeyHealth(key);
    if (state.invalidUntil > now) {
      invalidKeys += 1;
    } else if (state.cooldownUntil > now) {
      cooldownKeys += 1;
    } else {
      readyKeys += 1;
    }
  }

  return {
    totalKeys: keys.length,
    readyKeys,
    cooldownKeys,
    invalidKeys,
  };
}

// ----------------------------------------------------------------------------
// REAL-TIME AI USAGE & OVERLOAD TELEMETRY (No 16K Token Cap)
// ----------------------------------------------------------------------------
interface AiTrafficEntry {
  timestamp: number;
  tokens: number;
  kind: 'chat' | 'ocr' | 'decision';
  latencyMs: number;
  failed: boolean;
  failoverUsed: boolean;
  label?: string;
}

interface ActiveAiClientEntry {
  lastSeen: number;
  lastAiSeen: number;
  aiModalOpenUntil: number;
  role: string;
}

const SLIDING_WINDOW_MS = 60 * 1000; // 60 seconds traffic window
const ACTIVE_WEB_USER_TTL_MS = 5 * 60 * 1000; // 5 minutes for active web users
const ACTIVE_AI_USER_TTL_MS = 2 * 60 * 1000; // 2 minutes for recent AI activity

const serverAiTrafficLog: AiTrafficEntry[] = [];
const activeClientSessions = new Map<string, ActiveAiClientEntry>();
let activeChatRequests = 0;
let activeOcrRequests = 0;

function resolveTelemetryClientId(req: Request, username?: string): string {
  if (username) return `u:${username}`;
  const headerId = req.headers['x-telemetry-id'];
  const rawTelemetryId = Array.isArray(headerId) ? headerId[0] : headerId;
  if (typeof rawTelemetryId === 'string' && rawTelemetryId.trim()) {
    const hash = crypto.createHash('sha256').update(rawTelemetryId.trim()).digest('hex').slice(0, 16);
    return `t:${hash}`;
  }
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  const fallbackHash = crypto.createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 16);
  return `a:${fallbackHash}`;
}

function recordClientPresence(
  req: Request,
  options: {
    username?: string;
    role?: string;
    aiActive?: boolean;
    modalOpen?: boolean;
    modalClosed?: boolean;
  } = {}
): void {
  const now = Date.now();
  const id = resolveTelemetryClientId(req, options.username);
  const existing = activeClientSessions.get(id);
  const next: ActiveAiClientEntry = {
    lastSeen: now,
    lastAiSeen: options.aiActive ? now : existing?.lastAiSeen || 0,
    aiModalOpenUntil: options.modalClosed
      ? 0
      : options.modalOpen
      ? now + 20 * 1000
      : existing?.aiModalOpenUntil || 0,
    role: options.role || existing?.role || 'guest',
  };
  activeClientSessions.set(id, next);

  // Prune stale sessions
  for (const [key, entry] of activeClientSessions.entries()) {
    if (now - entry.lastSeen > ACTIVE_WEB_USER_TTL_MS) {
      activeClientSessions.delete(key);
    }
  }
}

export function cleanExpiredTokenUsage(now = Date.now()): void {
  const cutoff = now - SLIDING_WINDOW_MS;
  while (serverAiTrafficLog.length > 0 && serverAiTrafficLog[0].timestamp <= cutoff) {
    serverAiTrafficLog.shift();
  }
}

export function getTokensUsedInLastMinute(now = Date.now()): number {
  cleanExpiredTokenUsage(now);
  return serverAiTrafficLog.reduce((acc, curr) => acc + curr.tokens, 0);
}

export function recordAiTraffic(entry: Omit<AiTrafficEntry, 'timestamp'>, now = Date.now()): void {
  cleanExpiredTokenUsage(now);
  serverAiTrafficLog.push({ ...entry, timestamp: now });
}

export function estimateTextTokens(text?: string | null): number {
  if (!text) return 0;
  // Vietnamese characters with combining accents: ~2.8 chars per token average
  return Math.ceil(text.length / 2.8) + 4;
}

export function getAiLiveStatusSnapshot(now = Date.now()) {
  cleanExpiredTokenUsage(now);

  // Clean stale active client entries
  let activeWebUsers = 0;
  let activeAiUsers = 0;
  for (const [key, entry] of activeClientSessions.entries()) {
    if (now - entry.lastSeen > ACTIVE_WEB_USER_TTL_MS) {
      activeClientSessions.delete(key);
      continue;
    }
    activeWebUsers += 1;
    if (entry.aiModalOpenUntil > now || (entry.lastAiSeen > 0 && now - entry.lastAiSeen <= ACTIVE_AI_USER_TTL_MS)) {
      activeAiUsers += 1;
    }
  }

  const concurrentRequests = activeChatRequests + activeOcrRequests;
  const effectiveActiveAiUsers = Math.max(activeAiUsers, concurrentRequests > 0 ? 1 : 0);
  const effectiveActiveWebUsers = Math.max(activeWebUsers, effectiveActiveAiUsers);

  const requestsInLastMinute = serverAiTrafficLog.length;
  const chatRequestsInLastMinute = serverAiTrafficLog.filter((e) => e.kind === 'chat').length;
  const ocrRequestsInLastMinute = serverAiTrafficLog.filter((e) => e.kind === 'ocr').length;
  const tokensInLastMinute = serverAiTrafficLog.reduce((acc, e) => acc + e.tokens, 0);
  const errorsInLastMinute = serverAiTrafficLog.filter((e) => e.failed).length;
  const failoversInLastMinute = serverAiTrafficLog.filter((e) => e.failoverUsed).length;

  const successfulEntries = serverAiTrafficLog.filter((e) => !e.failed && e.latencyMs > 0);
  const avgLatencyMs =
    successfulEntries.length > 0
      ? Math.round(successfulEntries.reduce((acc, e) => acc + e.latencyMs, 0) / successfulEntries.length)
      : 0;

  const keyPool = getKeyPoolSummary(now);

  let loadPercent = 0;
  let overloadLevel: 'optimal' | 'moderate' | 'elevated' | 'overloaded' | 'no_keys' = 'optimal';
  let overloadLabel = 'Thông thoáng';

  if (keyPool.totalKeys === 0) {
    loadPercent = 100;
    overloadLevel = 'no_keys';
    overloadLabel = 'Chưa cấu hình API Key';
  } else if (keyPool.readyKeys === 0) {
    loadPercent = 100;
    overloadLevel = 'overloaded';
    overloadLabel = 'Đang quá tải (Tất cả Key đang tạm nghỉ)';
  } else {
    const safeConcurrentCapacity = Math.max(2, keyPool.readyKeys * 4);
    const safeRpmCapacity = Math.max(8, keyPool.readyKeys * 15);
    const concurrentScore = Math.min(45, (concurrentRequests / safeConcurrentCapacity) * 45);
    const rpmScore = Math.min(30, (requestsInLastMinute / safeRpmCapacity) * 30);
    const errorRatio = requestsInLastMinute > 0 ? errorsInLastMinute / requestsInLastMinute : 0;
    const keyPenalty = (keyPool.cooldownKeys + keyPool.invalidKeys) / keyPool.totalKeys;
    const errorScore = Math.min(35, errorRatio * 25 + keyPenalty * 20);
    const latencyScore = avgLatencyMs > 3000 ? Math.min(20, ((avgLatencyMs - 3000) / 7000) * 20) : 0;

    loadPercent = Math.min(100, Math.round(concurrentScore + rpmScore + errorScore + latencyScore));
    if (loadPercent >= 85) {
      overloadLevel = 'overloaded';
      overloadLabel = 'Đang quá tải';
    } else if (loadPercent >= 65) {
      overloadLevel = 'elevated';
      overloadLabel = 'Tải cao';
    } else if (loadPercent >= 35) {
      overloadLevel = 'moderate';
      overloadLabel = 'Hoạt động vừa phải';
    } else {
      overloadLevel = 'optimal';
      overloadLabel = 'Thông thoáng';
    }
  }

  return {
    activeAiUsers: effectiveActiveAiUsers,
    activeWebUsers: effectiveActiveWebUsers,
    concurrentRequests,
    activeChatRequests,
    activeOcrRequests,
    requestsInLastMinute,
    chatRequestsInLastMinute,
    ocrRequestsInLastMinute,
    tokensInLastMinute,
    usedInLastMinute: tokensInLastMinute,
    errorsInLastMinute,
    failoversInLastMinute,
    avgLatencyMs,
    loadPercent,
    overloadLevel,
    overloadLabel,
    status: overloadLevel,
    windowSeconds: 60,
    keyPool,
    tokenLimitRemoved: true,
    models: {
      chatPrimary: CHAT_PRIMARY_MODEL,
      chatSecondary: CHAT_SECONDARY_MODEL,
      ocrPrimary: OCR_PRIMARY_MODEL,
      ocrSecondary: OCR_SECONDARY_MODEL,
    },
    updatedAt: new Date(now).toISOString(),
  };
}

function parseEmbeddedErrorPayload(raw: string): any | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    // Handle prefixed messages like: `got status: UNAVAILABLE. {"error":{...}}` or `[{"error":{...}}]`
    const firstObj = trimmed.indexOf('{');
    const lastObj = trimmed.lastIndexOf('}');
    const firstArr = trimmed.indexOf('[');
    const lastArr = trimmed.lastIndexOf(']');

    const candidates: string[] = [];
    if (firstArr !== -1 && lastArr > firstArr && (firstObj === -1 || firstArr < firstObj)) {
      candidates.push(trimmed.slice(firstArr, lastArr + 1));
    }
    if (firstObj !== -1 && lastObj > firstObj) {
      candidates.push(trimmed.slice(firstObj, lastObj + 1));
    }

    for (const candidate of candidates) {
      try {
        return JSON.parse(candidate);
      } catch {
        // Ignore invalid slice
      }
    }
    return null;
  }
}

function formatGoogleApiErrorObject(errObj: any, depth = 0): { status?: number; parts: string[] } {
  if (!errObj || typeof errObj !== 'object' || depth > 4) {
    return { parts: [] };
  }

  const target = Array.isArray(errObj) ? errObj[0] : errObj;
  if (!target || typeof target !== 'object') {
    return { parts: [] };
  }

  const nested = target.error && typeof target.error === 'object' ? target.error : target;
  const status =
    typeof nested.code === 'number'
      ? nested.code
      : typeof nested.statusCode === 'number'
      ? nested.statusCode
      : typeof nested.status === 'number'
      ? nested.status
      : undefined;

  const parts: string[] = [];
  const statusName = typeof nested.status === 'string' ? nested.status.trim() : '';
  const msg = typeof nested.message === 'string' ? nested.message.trim() : '';

  if (statusName && msg) {
    parts.push(`${statusName}: ${msg}`);
  } else if (msg) {
    parts.push(msg);
  } else if (statusName) {
    parts.push(statusName);
  }

  if (Array.isArray(nested.details) && nested.details.length > 0) {
    const detailLines = nested.details
      .map((d: any) => {
        if (!d || typeof d !== 'object') return String(d);
        const reasonBits: string[] = [];
        if (d.reason) reasonBits.push(`reason=${d.reason}`);
        if (d.domain) reasonBits.push(`domain=${d.domain}`);
        if (d.message) reasonBits.push(d.message);
        if (Array.isArray(d.fieldViolations) && d.fieldViolations.length > 0) {
          reasonBits.push(
            d.fieldViolations
              .map((fv: any) => `${fv.field || 'field'}: ${fv.description || ''}`.trim())
              .join('; ')
          );
        }
        if (Array.isArray(d.violations) && d.violations.length > 0) {
          reasonBits.push(
            d.violations
              .map((v: any) => v.description || v.quotaMetric || JSON.stringify(v))
              .join('; ')
          );
        }
        if (d.metadata && typeof d.metadata === 'object' && Object.keys(d.metadata).length > 0) {
          reasonBits.push(JSON.stringify(d.metadata));
        }
        return reasonBits.length > 0 ? reasonBits.join(' | ') : JSON.stringify(d);
      })
      .filter(Boolean);
    if (detailLines.length > 0) {
      parts.push(`Chi tiết bổ sung: ${detailLines.join(' ; ')}`);
    }
  }

  return { status, parts };
}

function extractErrorDetails(err: unknown): { status?: number; message: string } {
  if (!err) return { message: 'Lỗi không xác định từ mô hình AI.' };

  let status: number | undefined;
  const collectedParts: string[] = [];

  const collectFromString = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = parseEmbeddedErrorPayload(trimmed);
    if (parsed) {
      const formatted = formatGoogleApiErrorObject(parsed);
      if (!status && formatted.status) status = formatted.status;
      if (formatted.parts.length > 0) {
        collectedParts.push(...formatted.parts);
        return;
      }
    }
    collectedParts.push(trimmed);
  };

  if (typeof err === 'string') {
    collectFromString(err);
  } else if (typeof err === 'object') {
    const e = err as Record<string, any>;
    if (typeof e.status === 'number') status = e.status;
    else if (typeof e.code === 'number') status = e.code;
    else if (typeof e.statusCode === 'number') status = e.statusCode;

    if (typeof e.message === 'string' && e.message.trim()) {
      collectFromString(e.message);
    }

    if (e.error && typeof e.error === 'object') {
      const formatted = formatGoogleApiErrorObject(e.error);
      if (!status && formatted.status) status = formatted.status;
      collectedParts.push(...formatted.parts);
    }

    if (typeof e.body === 'string' && e.body.trim()) {
      collectFromString(e.body);
    } else if (e.body && typeof e.body === 'object') {
      const formatted = formatGoogleApiErrorObject(e.body);
      if (!status && formatted.status) status = formatted.status;
      collectedParts.push(...formatted.parts);
    }

    if (e.response?.data) {
      if (typeof e.response.data === 'string') {
        collectFromString(e.response.data);
      } else {
        const formatted = formatGoogleApiErrorObject(e.response.data);
        if (!status && formatted.status) status = formatted.status;
        collectedParts.push(...formatted.parts);
      }
    }

    if (e.cause) {
      const causeDetails = extractErrorDetails(e.cause);
      if (!status && causeDetails.status) status = causeDetails.status;
      if (causeDetails.message && causeDetails.message !== 'Lỗi không xác định từ mô hình AI.') {
        collectedParts.push(`Nguyên nhân gốc: ${causeDetails.message}`);
      }
    }

    if (collectedParts.length === 0) {
      try {
        const serialized = JSON.stringify(e);
        if (serialized && serialized !== '{}') {
          collectFromString(serialized);
        }
      } catch {
        collectedParts.push(String(err));
      }
    }
  } else {
    collectedParts.push(String(err));
  }

  const uniqueParts: string[] = [];
  for (const part of collectedParts) {
    const normalized = part.trim();
    if (normalized && !uniqueParts.includes(normalized)) {
      uniqueParts.push(normalized);
    }
  }

  return {
    status,
    message: uniqueParts.join('\n') || 'Lỗi không xác định từ mô hình AI.',
  };
}

function describeEmptyGenAiResponse(response: any, modelName: string): string {
  const blockReason = response?.promptFeedback?.blockReason;
  const blockMsg = response?.promptFeedback?.blockReasonMessage;
  const candidate = response?.candidates?.[0];
  const finishReason = candidate?.finishReason;
  const finishMessage = candidate?.finishMessage;

  const reasons: string[] = [];
  if (blockReason) {
    reasons.push(`blockReason=${blockReason}${blockMsg ? ` (${blockMsg})` : ''}`);
  }
  if (finishReason && finishReason !== 'STOP') {
    reasons.push(`finishReason=${finishReason}${finishMessage ? ` (${finishMessage})` : ''}`);
  }
  if (reasons.length > 0) {
    return `Mô hình ${modelName} không trả về văn bản (${reasons.join('; ')}).`;
  }
  return `Mô hình ${modelName} trả về phản hồi trống.`;
}

function isNonRetryableGemmaError(err: unknown): boolean {
  const { status, message } = extractErrorDetails(err);
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return true;
  }
  const upper = message.toUpperCase();
  return (
    upper.includes('INVALID_ARGUMENT') ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('NOT_FOUND')
  );
}

function isAuthKeyError(err: unknown): boolean {
  const { status, message } = extractErrorDetails(err);
  if (status === 401 || status === 403) return true;
  const upper = message.toUpperCase();
  return (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('UNAUTHORIZED')
  );
}

function formatGemmaError(
  err: unknown,
  modelName?: string,
  extraAttempts?: string[]
): { statusCode: number; userMessage: string; rawDetail: string } {
  const { status, message } = extractErrorDetails(err);
  const lower = message.toLowerCase();
  const statusTag = status ? `[HTTP ${status}] ` : '';
  const modelTag = modelName ? `(${modelName}) ` : '';
  const primaryDetail = `${statusTag}${modelTag}${message}`.trim();
  const extraBlock =
    extraAttempts && extraAttempts.length > 0
      ? `\n\nChi tiết các lần thử trước:\n- ${extraAttempts.join('\n- ')}`
      : '';
  const rawDetail = `${primaryDetail}${extraBlock}`.trim();

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  ) {
    return {
      statusCode: 429,
      userMessage:
        'Trợ lí AI đang quá tải hoặc đã vượt giới hạn lượt gọi tạm thời, vui lòng quay lại sau giây lát.',
      rawDetail,
    };
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden')
  ) {
    return {
      statusCode: 403,
      userMessage:
        'Trợ lí AI đang trục trặc do khóa API không hợp lệ hoặc không có quyền truy cập, vui lòng kiểm tra lại cấu hình.',
      rawDetail,
    };
  }

  if (
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('is not found') ||
    lower.includes('does not exist')
  ) {
    return {
      statusCode: 404,
      userMessage:
        'Trợ lí AI đang trục trặc do không tìm thấy mô hình Gemma được cấu hình trên máy chủ.',
      rawDetail,
    };
  }

  if (
    status === 400 ||
    lower.includes('invalid_argument') ||
    lower.includes('bad request') ||
    lower.includes('safety') ||
    lower.includes('blocked')
  ) {
    return {
      statusCode: 400,
      userMessage:
        'Trợ lí AI không thể xử lý yêu cầu này do dữ liệu gửi lên không hợp lệ hoặc bị bộ lọc an toàn từ chối.',
      rawDetail,
    };
  }

  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed')
  ) {
    return {
      statusCode: 502,
      userMessage:
        'Trợ lí AI đang trục trặc hoặc máy chủ mô hình tạm gián đoạn, vui lòng quay lại sau giây lát.',
      rawDetail,
    };
  }

  return {
    statusCode: 502,
    userMessage: 'Trợ lí AI đang trục trặc, vui lòng quay lại sau giây lát.',
    rawDetail,
  };
}

interface UserScopePayload {
  username?: string;
  displayName?: string;
  role?: string;
  classId?: string;
  assignedGroup?: number;
  studentId?: string;
  studentName?: string;
}

interface AuthorizedDataContext {
  schoolInfo?: {
    schoolName: string;
    schoolShortName: string;
    academicYear: string;
    currentSemester: number;
    currentWeek: number;
    totalWeeks: number;
    penaltyWarningThreshold?: number;
    schoolPenaltyMultiplier?: number;
  };
  rulesSummary?: string;
  classInfo?: {
    classId: string;
    className: string;
    gvcn?: string;
    totalStudents?: number;
  };
  classSummary?: {
    totalStudents: number;
    currentWeekWarningCount: number;
    warningStudents?: Array<{ name: string; group: number; minusPoints: number }>;
  };
  studentInfo?: {
    id: string;
    name: string;
    group: number;
    stt?: number;
    classId?: string;
  };
  groupSummary?: any;
  groupSummaries?: any[];
  studentSummaries?: any[];
  weeklyOverview?: any[];
  sliceMeta?: any;
  hiddenWeeksRequested?: number[];
  studentPointsSummary?: {
    currentWeekPoints?: { plus: number; minus: number; total: number };
    allWeeksTotal?: number;
    isWarning?: boolean;
    recordsCount?: number;
  };
  recentRecords?: Array<{
    week: number;
    classId?: string;
    type: 'plus' | 'minus';
    points: number;
    ruleTitle: string;
    reason: string;
    subject?: string;
    dayOfWeek?: string;
    studentId?: string;
    studentName?: string;
    group?: number;
  }>;
  classRankingSummary?: Array<{
    name: string;
    group: number;
    totalScore: number;
    rank: number;
  }>;
  classes?: any[];
  totalStudentsAcrossSchool?: number;
  totalRecordsAcrossSchool?: number;
  currentClassId?: string;
  privacyNotice?: string;
  currentWeekHidden?: boolean;
}

function enforceDataIsolation(
  scope: UserScopePayload,
  data?: AuthorizedDataContext
): AuthorizedDataContext {
  const sanitized: AuthorizedDataContext = {
    schoolInfo: data?.schoolInfo,
    rulesSummary: data?.rulesSummary,
  };

  const role = scope.role || 'guest';

  if (role === 'guest' || !scope.username) {
    sanitized.classInfo = data?.classInfo;
    sanitized.groupSummaries = data?.groupSummaries;
    sanitized.classRankingSummary = data?.classRankingSummary;
    sanitized.currentWeekHidden = data?.currentWeekHidden;
    sanitized.hiddenWeeksRequested = data?.hiddenWeeksRequested;
    return sanitized;
  }

  if (data?.privacyNotice && role !== 'admin' && role !== 'gvcn') {
    return {
      schoolInfo: data?.schoolInfo,
      rulesSummary: data?.rulesSummary,
      classInfo: data?.classInfo,
      privacyNotice: data.privacyNotice,
    };
  }

  if (role === 'phhs') {
    sanitized.classInfo = data?.classInfo;
    sanitized.studentInfo = data?.studentInfo;
    sanitized.studentPointsSummary = data?.studentPointsSummary;
    sanitized.currentWeekHidden = data?.currentWeekHidden;
    sanitized.hiddenWeeksRequested = data?.hiddenWeeksRequested;
    sanitized.sliceMeta = data?.sliceMeta;
    sanitized.groupSummaries = data?.groupSummaries;
    sanitized.classRankingSummary = data?.classRankingSummary;

    if (data?.recentRecords && (scope.studentId || scope.studentName)) {
      const targetName = scope.studentName?.trim().toLowerCase();
      sanitized.recentRecords = data.recentRecords.filter(
        (r) =>
          Boolean(scope.studentId && r?.studentId === scope.studentId) ||
          Boolean(targetName && r?.studentName && r.studentName.trim().toLowerCase() === targetName)
      );
    }
    return sanitized;
  }

  if (role.startsWith('to') && scope.assignedGroup) {
    sanitized.classInfo = data?.classInfo;
    sanitized.groupSummary = data?.groupSummary;
    sanitized.currentWeekHidden = data?.currentWeekHidden;
    sanitized.hiddenWeeksRequested = data?.hiddenWeeksRequested;
    sanitized.sliceMeta = data?.sliceMeta;
    if (data?.groupSummaries) {
      sanitized.groupSummaries = data.groupSummaries.filter(
        (g) => g.group === scope.assignedGroup
      );
    }
    if (data?.studentSummaries) {
      sanitized.studentSummaries = data.studentSummaries.filter(
        (s) => s.group === scope.assignedGroup
      );
    }
    if (data?.recentRecords) {
      sanitized.recentRecords = data.recentRecords.filter(
        (r) => r.group === scope.assignedGroup
      );
    }
    sanitized.classRankingSummary = data?.classRankingSummary;
    return sanitized;
  }

  if (role === 'gvcn' || role === 'loptruong' || role === 'loppho') {
    sanitized.classInfo = data?.classInfo;
    sanitized.classSummary = data?.classSummary;
    sanitized.groupSummary = data?.groupSummary;
    sanitized.groupSummaries = data?.groupSummaries;
    sanitized.studentSummaries = data?.studentSummaries;
    sanitized.weeklyOverview = data?.weeklyOverview;
    sanitized.sliceMeta = data?.sliceMeta;
    sanitized.hiddenWeeksRequested = data?.hiddenWeeksRequested;
    sanitized.classRankingSummary = data?.classRankingSummary;
    sanitized.recentRecords = data?.recentRecords;
    sanitized.currentWeekHidden = data?.currentWeekHidden;
    return sanitized;
  }

  if (role === 'admin') {
    return data || sanitized;
  }

  return sanitized;
}

function pruneContextForQuery(
  message: string,
  scope: UserScopePayload,
  safeData: AuthorizedDataContext
): AuthorizedDataContext {
  const q = (message || '').toLowerCase();
  const role = scope.role || 'guest';

  if (role === 'guest' || !scope.username) {
    return {
      schoolInfo: safeData.schoolInfo,
      rulesSummary: safeData.rulesSummary,
    };
  }

  if (safeData.privacyNotice && role !== 'admin' && role !== 'gvcn') {
    return {
      schoolInfo: safeData.schoolInfo,
      rulesSummary: safeData.rulesSummary,
      classInfo: safeData.classInfo,
      privacyNotice: safeData.privacyNotice,
    };
  }

  if (safeData.sliceMeta) {
    return safeData;
  }

  const isRuleQuery =
    q.includes('muộn') ||
    q.includes('trễ') ||
    q.includes('khăn quàng') ||
    q.includes('đồng phục') ||
    q.includes('sao đỏ') ||
    q.includes('cờ đỏ') ||
    q.includes('nhân đôi') ||
    q.includes('điểm 10') ||
    q.includes('quy chế') ||
    q.includes('nội quy') ||
    q.includes('chép phạt') ||
    q.includes('trực nhật');

  const isSubmissionQuery =
    q.includes('xin phép') ||
    q.includes('nghỉ học') ||
    q.includes('nộp đơn') ||
    q.includes('giấy khen') ||
    q.includes('báo cáo sai') ||
    q.includes('góp ý') ||
    q.includes('minh chứng');

  const mentionsSpecificData =
    /tuần\s*\d+|tổ\s*[1-4]|tình hình|ai bị|xếp hạng|sĩ số/.test(q);

  if ((isRuleQuery || isSubmissionQuery) && !mentionsSpecificData) {
    return {
      schoolInfo: safeData.schoolInfo,
      rulesSummary: safeData.rulesSummary,
      classInfo: safeData.classInfo,
      studentInfo: safeData.studentInfo,
      privacyNotice: safeData.privacyNotice,
      currentWeekHidden: safeData.currentWeekHidden,
    };
  }

  const pruned: AuthorizedDataContext = {
    schoolInfo: safeData.schoolInfo,
    rulesSummary: safeData.rulesSummary,
    classInfo: safeData.classInfo,
    studentInfo: safeData.studentInfo,
    studentPointsSummary: safeData.studentPointsSummary,
    groupSummary: safeData.groupSummary,
    groupSummaries: safeData.groupSummaries,
    studentSummaries: safeData.studentSummaries,
    weeklyOverview: safeData.weeklyOverview,
    classSummary: safeData.classSummary,
    classes: safeData.classes,
    totalStudentsAcrossSchool: safeData.totalStudentsAcrossSchool,
    totalRecordsAcrossSchool: safeData.totalRecordsAcrossSchool,
    currentClassId: safeData.currentClassId,
    privacyNotice: safeData.privacyNotice,
    currentWeekHidden: safeData.currentWeekHidden,
    hiddenWeeksRequested: safeData.hiddenWeeksRequested,
  };

  if (safeData.recentRecords && safeData.recentRecords.length > 0) {
    let filtered = safeData.recentRecords;
    const weekMatch = q.match(/tuần\s*(\d{1,2})/);
    const groupMatch = q.match(/tổ\s*([1-4])/);
    if (weekMatch) {
      const reqWeek = parseInt(weekMatch[1], 10);
      filtered = filtered.filter((r) => r.week === reqWeek);
    }
    if (groupMatch) {
      const reqGroup = parseInt(groupMatch[1], 10);
      filtered = filtered.filter((r) => r.group === reqGroup);
    }
    pruned.recentRecords = filtered;
  }

  return pruned;
}

/**
 * Ultra-compact contextual formatting for LLM prompt.
 * Replaces heavy JSON.stringify() with high-density, low-token plain text
 * for fast responses and lower latency.
 */
function formatCompactContext(data: AuthorizedDataContext, scope: UserScopePayload): string {
  const sections: string[] = [];

  // 1. School Info
  if (data.schoolInfo) {
    sections.push(
      `[TRƯỜNG]: ${data.schoolInfo.schoolShortName || data.schoolInfo.schoolName || 'THCS Nguyễn Đăng Đạo'} | Năm: ${data.schoolInfo.academicYear || '2026-2027'} | Tuần: ${data.schoolInfo.currentWeek} | Ngưỡng cảnh báo: >=${data.schoolInfo.penaltyWarningThreshold || 6}đ trừ | Sao đỏ: x${data.schoolInfo.schoolPenaltyMultiplier || 2}`
    );
  }

  // 2. Class Info
  if (data.classInfo) {
    sections.push(
      `[LỚP]: ${data.classInfo.className || data.classInfo.classId} | GVCN: ${data.classInfo.gvcn || 'Chưa cập nhật'}${data.classInfo.totalStudents ? ` | Sĩ số: ${data.classInfo.totalStudents}` : ''}`
    );
  }

  // 3. Privacy Notices
  if (data.privacyNotice) {
    sections.push(`[BẢO MẬT]: ${data.privacyNotice}`);
  }
  if (data.currentWeekHidden) {
    sections.push(`[CHÚ Ý]: Tuần ${data.schoolInfo?.currentWeek || ''} hiện đang tạm ẩn điểm theo cấu hình lớp.`);
  }
  if (Array.isArray(data.hiddenWeeksRequested) && data.hiddenWeeksRequested.length > 0) {
    sections.push(`[CHÚ Ý]: Tuần ${data.hiddenWeeksRequested.join(', ')} hiện đang tạm ẩn.`);
  }

  // 4. PHHS specific child data
  if (scope.role === 'phhs') {
    if (data.studentInfo) {
      sections.push(
        `[HỌC SINH (CON)]: ${data.studentInfo.name} | Tổ ${data.studentInfo.group}${data.studentInfo.stt ? ` | STT: ${data.studentInfo.stt}` : ''}`
      );
    }
    if (data.studentPointsSummary) {
      const sp = data.studentPointsSummary;
      const cw = sp.currentWeekPoints;
      sections.push(
        `[ĐIỂM SỐ CON]: ${cw ? `Tuần này: +${cw.plus}đ / -${cw.minus}đ (Tổng tuần: ${cw.total}đ)${sp.isWarning ? ' ⚠️ [NGUY CƠ CẢNH BÁO]' : ' [NỀN NẾP TỐT]'}` : 'Tuần này tạm ẩn'}${typeof sp.allWeeksTotal === 'number' ? ` | Tổng tích lũy: ${sp.allWeeksTotal}đ` : ''}`
      );
    }
  }

  // 5. Tổ Trưởng data
  if (scope.role?.startsWith('to') && data.groupSummary) {
    const gs = data.groupSummary;
    sections.push(
      `[TỔ ${gs.groupNumber}]: Sĩ số: ${gs.memberCount} HS | Cộng: +${gs.totalPlus}đ / Trừ: -${gs.totalMinus}đ | Tổng điểm tổ: ${gs.totalScore}đ`
    );
    if (Array.isArray(gs.members) && gs.members.length > 0) {
      const mList = gs.members
        .slice(0, 15)
        .map((m: any) => `${m.name}: +${m.plus}/-${m.minus}=${m.netScore}đ`)
        .join(', ');
      sections.push(`[THÀNH VIÊN TỔ]: ${mList}`);
    }
  }

  // 6. GVCN / Admin overview & warning list
  if (data.classSummary) {
    const cs = data.classSummary;
    sections.push(
      `[TỔNG HỢP LỚP]: Sĩ số: ${cs.totalStudents || 0} HS | Học sinh cảnh báo tuần này: ${cs.currentWeekWarningCount || 0} HS`
    );
    if (Array.isArray(cs.warningStudents) && cs.warningStudents.length > 0) {
      const wList = cs.warningStudents
        .map((ws: any) => `${ws.name} (Tổ ${ws.group}): -${ws.minusPoints}đ`)
        .join(', ');
      sections.push(`[HỌC SINH BỊ CẢNH BÁO >=6đ TRỪ]: ${wList}`);
    }
  }

  // 7. Group summaries (4 tổ)
  if (Array.isArray(data.groupSummaries) && data.groupSummaries.length > 0) {
    const gList = data.groupSummaries
      .map((g) => `Tổ ${g.group}: +${g.totalPlus}/-${g.totalMinus} (TB: ${g.averageScore}đ)`)
      .join(' | ');
    sections.push(`[TIẾN ĐỘ 4 TỔ]: ${gList}`);
  }

  // 7.1 Class ranking summary (Bảng xếp hạng thi đua học sinh)
  if (Array.isArray(data.classRankingSummary) && data.classRankingSummary.length > 0) {
    const rankList = data.classRankingSummary
      .slice(0, 15)
      .map((item) => `#${item.rank} ${item.name} (Tổ ${item.group}): ${item.totalScore}đ`)
      .join(' | ');
    sections.push(`[BẢNG XẾP HẠNG THI ĐUA LỚP]: ${rankList}`);
    if (data.classRankingSummary.length > 15) {
      sections.push(`(Và ${data.classRankingSummary.length - 15} học sinh khác trong bảng xếp hạng thi đua lớp)`);
    }
  }

  // 8. Weekly overview
  if (Array.isArray(data.weeklyOverview) && data.weeklyOverview.length > 0) {
    const wList = data.weeklyOverview
      .slice(-5)
      .map((w) => `T${w.week}: +${w.totalPlus}/-${w.totalMinus}`)
      .join(' | ');
    sections.push(`[CÁC TUẦN GẦN ĐÂY]: ${wList}`);
  }

  // 9. Recent records (capped at top 10 for lean prompt)
  if (Array.isArray(data.recentRecords) && data.recentRecords.length > 0) {
    const topRecords = data.recentRecords.slice(0, 10);
    sections.push(`[BẢN GHI ĐIỂM TIÊU BIỂU (${topRecords.length}/${data.recentRecords.length} bản ghi)]:`);
    for (const r of topRecords) {
      const sign = r.type === 'plus' ? '+' : '-';
      const subj = r.subject ? `[${r.subject}] ` : '';
      const day = r.dayOfWeek ? `(${r.dayOfWeek}) ` : '';
      sections.push(
        `• T${r.week} | ${sign}${r.points}đ | ${r.ruleTitle}${r.reason ? ` - ${r.reason}` : ''} | ${subj}${day}${r.studentName || ''}${r.group ? ` (Tổ ${r.group})` : ''}`
      );
    }
    if (data.recentRecords.length > 10) {
      sections.push(`• (...và ${data.recentRecords.length - 10} bản ghi khác đã được tính đủ vào tổng điểm bên trên)`);
    }
  }

  // 10. Rules (only when provided, truncated cleanly)
  if (data.rulesSummary) {
    sections.push(`[QUY CHẾ NỀ NẾP & KHUNG ĐIỂM CHÍNH]:`);
    const ruleLines = data.rulesSummary
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 12);
    sections.push(ruleLines.join('\n'));
    if (data.rulesSummary.split('\n').length > 12) {
      sections.push(`(Chi tiết toàn bộ quy chế có trong mục Cẩm nang Nội quy trên thanh Menu)`);
    }
  }

  return sections.join('\n');
}

// ============================================================================
// SERVER SECURITY LAYER: AUDIT LOGS, RATE LIMITER & BRUTE-FORCE LOCKOUT
// ============================================================================

type ServerAuditCategory =
  | 'auth'
  | 'lockout'
  | 'rate_limit'
  | 'password'
  | 'score'
  | 'governance'
  | 'system';

type ServerAuditSeverity = 'info' | 'warning' | 'critical';

interface ServerAuditLogEntry {
  id: string;
  timestamp: string;
  actorUsername: string;
  actorDisplayName?: string;
  actorRole: string;
  category: ServerAuditCategory;
  severity: ServerAuditSeverity;
  action: string;
  summary: string;
  target?: string;
  classId?: string;
  ipMasked?: string;
  metadata?: Record<string, string | number | boolean>;
}

const VALID_AUDIT_CATEGORIES = new Set<ServerAuditCategory>([
  'auth',
  'lockout',
  'rate_limit',
  'password',
  'score',
  'governance',
  'system',
]);
const VALID_AUDIT_SEVERITIES = new Set<ServerAuditSeverity>(['info', 'warning', 'critical']);

const SERVER_AUDIT_FILE = path.resolve(process.cwd(), '.data', 'security_audit_logs.json');
const MAX_AUDIT_ENTRIES = 500;
let serverAuditLogs: ServerAuditLogEntry[] = [];
let serverAuditLogsLoaded = false;

function getClientIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  let raw = '';
  if (typeof xff === 'string' && xff.trim()) {
    raw = xff.split(',')[0].trim();
  } else if (Array.isArray(xff) && xff.length > 0) {
    raw = String(xff[0]).split(',')[0].trim();
  } else {
    raw = req.ip || req.socket?.remoteAddress || 'unknown';
  }
  if (raw.startsWith('::ffff:')) {
    raw = raw.slice(7);
  }
  return raw || 'unknown';
}

function maskIpAddress(ip: string): string {
  if (!ip || ip === 'unknown') return 'unknown';
  if (ip === '::1' || ip === '127.0.0.1') return 'localhost';
  if (ip.includes('.')) {
    const parts = ip.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.xxx`;
    }
  }
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    return parts.slice(0, 3).join(':') + ':xxxx';
  }
  return ip.slice(0, 12);
}

function ensureServerAuditLogsLoaded(): void {
  if (serverAuditLogsLoaded) return;
  serverAuditLogsLoaded = true;
  try {
    if (fs.existsSync(SERVER_AUDIT_FILE)) {
      const raw = fs.readFileSync(SERVER_AUDIT_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        serverAuditLogs = parsed.slice(0, MAX_AUDIT_ENTRIES);
      }
    }
  } catch (err) {
    console.warn('Could not load security audit logs:', err);
  }
}

function persistServerAuditLogsToDisk(): void {
  try {
    const dir = path.dirname(SERVER_AUDIT_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(SERVER_AUDIT_FILE, JSON.stringify(serverAuditLogs, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch (err) {
    console.warn('Could not persist audit logs to disk:', err);
  }
}

function toFirestoreRestFieldValue(val: unknown): Record<string, unknown> {
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreRestFieldValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val ?? '') };
}

async function mirrorAuditLogToFirestoreWithServiceAccount(
  entry: ServerAuditLogEntry
): Promise<boolean> {
  const sa = parseFcmServiceAccount();
  if (!sa) return false;
  try {
    const { firebaseConfig, databaseId } = loadFirebaseConfigForServer();
    const projectId = sa.project_id || firebaseConfig.projectId;
    if (!projectId) return false;
    const accessToken = await getServiceAccountTokenForScope(
      sa,
      'https://www.googleapis.com/auth/datastore'
    );
    const dbSegment = databaseId ? encodeURIComponent(databaseId) : '(default)';
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${dbSegment}/documents/audit_logs/${encodeURIComponent(entry.id)}`;

    const fields: Record<string, unknown> = {
      id: { stringValue: entry.id },
      timestamp: { stringValue: entry.timestamp },
      actorUsername: { stringValue: entry.actorUsername },
      actorRole: { stringValue: entry.actorRole },
      category: { stringValue: entry.category },
      severity: { stringValue: entry.severity },
      action: { stringValue: entry.action },
      summary: { stringValue: entry.summary },
    };
    if (entry.actorDisplayName) fields.actorDisplayName = { stringValue: entry.actorDisplayName };
    if (entry.target) fields.target = { stringValue: entry.target };
    if (entry.classId) fields.classId = { stringValue: entry.classId };
    if (entry.ipMasked) fields.ipMasked = { stringValue: entry.ipMasked };
    if (entry.metadata && Object.keys(entry.metadata).length > 0) {
      fields.metadata = toFirestoreRestFieldValue(entry.metadata);
    }

    const resp = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

async function appendServerAuditLog(
  input: Omit<ServerAuditLogEntry, 'id' | 'timestamp'>
): Promise<{ entry: ServerAuditLogEntry; mirroredToFirestore: boolean }> {
  ensureServerAuditLogsLoaded();
  const entry: ServerAuditLogEntry = {
    id: `aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    timestamp: new Date().toISOString(),
    actorUsername: String(input.actorUsername || 'system').slice(0, 128),
    ...(input.actorDisplayName ? { actorDisplayName: String(input.actorDisplayName).slice(0, 150) } : {}),
    actorRole: String(input.actorRole || 'system').slice(0, 40),
    category: VALID_AUDIT_CATEGORIES.has(input.category) ? input.category : 'system',
    severity: VALID_AUDIT_SEVERITIES.has(input.severity) ? input.severity : 'info',
    action: String(input.action || 'event').slice(0, 80),
    summary: String(input.summary || '').slice(0, 500),
    ...(input.target ? { target: String(input.target).slice(0, 200) } : {}),
    ...(input.classId ? { classId: String(input.classId).slice(0, 30) } : {}),
    ...(input.ipMasked ? { ipMasked: String(input.ipMasked).slice(0, 64) } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };

  serverAuditLogs.unshift(entry);
  if (serverAuditLogs.length > MAX_AUDIT_ENTRIES) {
    serverAuditLogs = serverAuditLogs.slice(0, MAX_AUDIT_ENTRIES);
  }
  persistServerAuditLogsToDisk();
  const mirroredToFirestore = await mirrorAuditLogToFirestoreWithServiceAccount(entry).catch(() => false);
  return { entry, mirroredToFirestore };
}

// Sliding-window Rate Limiter
const rateLimitBuckets = new Map<string, number[]>();
const rateLimitLogCooldown = new Map<string, number>();
const rateLimitTriggeredTimestamps: number[] = [];

function pruneRateLimitStore(now: number, maxWindowMs = 30 * 60 * 1000) {
  if (rateLimitBuckets.size > 4000) {
    for (const [k, stamps] of rateLimitBuckets.entries()) {
      const fresh = stamps.filter((t) => now - t < maxWindowMs);
      if (fresh.length === 0) rateLimitBuckets.delete(k);
      else rateLimitBuckets.set(k, fresh);
    }
  }
}

function createRateLimiter(opts: {
  bucketName: string;
  maxRequests: number;
  windowMs: number;
  message: string;
  keyBy?: 'ip' | 'user_or_ip';
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const clientIp = getClientIp(req);
    let subject = clientIp;

    if (opts.keyBy === 'user_or_ip') {
      const token = extractBearerToken(req);
      const sess = verifyServerToken(token);
      if (sess?.username) {
        subject = `user:${sess.username.toLowerCase()}`;
      }
    }

    const bucketKey = `${opts.bucketName}:${subject}`;
    pruneRateLimitStore(now, Math.max(opts.windowMs, 30 * 60 * 1000));

    const existing = (rateLimitBuckets.get(bucketKey) || []).filter(
      (ts) => now - ts < opts.windowMs
    );

    if (existing.length >= opts.maxRequests) {
      const oldestInWindow = existing[0] || now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestInWindow + opts.windowMs - now) / 1000)
      );
      res.setHeader('Retry-After', String(retryAfterSeconds));

      rateLimitTriggeredTimestamps.push(now);
      while (
        rateLimitTriggeredTimestamps.length > 0 &&
        now - rateLimitTriggeredTimestamps[0] > 24 * 60 * 60 * 1000
      ) {
        rateLimitTriggeredTimestamps.shift();
      }

      const lastLoggedAt = rateLimitLogCooldown.get(bucketKey) || 0;
      if (now - lastLoggedAt > 60_000) {
        rateLimitLogCooldown.set(bucketKey, now);
        void appendServerAuditLog({
          actorUsername: subject.startsWith('user:') ? subject.slice(5) : 'anonymous',
          actorRole: subject.startsWith('user:') ? 'authenticated' : 'guest',
          category: 'rate_limit',
          severity: 'warning',
          action: 'rate_limit_exceeded',
          summary: `Vượt giới hạn tần suất (${opts.bucketName}): ${existing.length}/${opts.maxRequests} lượt trong ${Math.round(opts.windowMs / 60000)} phút`,
          target: req.path,
          ipMasked: maskIpAddress(clientIp),
          metadata: { bucket: opts.bucketName, retryAfterSeconds },
        });
      }

      res.status(429).json({
        success: false,
        rateLimited: true,
        retryAfterSeconds,
        error: `${opts.message} Vui lòng thử lại sau ${retryAfterSeconds} giây.`,
        message: `${opts.message} Vui lòng thử lại sau ${retryAfterSeconds} giây.`,
      });
      return;
    }

    existing.push(now);
    rateLimitBuckets.set(bucketKey, existing);
    next();
  };
}

// Brute-Force Lockout Manager
interface LockoutBucket {
  key: string;
  type: 'account_ip' | 'ip';
  username?: string;
  ipMasked: string;
  failedCount: number;
  firstFailedAt: number;
  lastAttemptAt: number;
  lockedUntil: number;
}

const ACCOUNT_LOCK_THRESHOLD = 5;
const ACCOUNT_LOCK_DURATION_MS = 15 * 60 * 1000;
const ACCOUNT_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const IP_LOCK_THRESHOLD = 12;
const IP_LOCK_DURATION_MS = 30 * 60 * 1000;
const IP_ATTEMPT_WINDOW_MS = 30 * 60 * 1000;

const lockoutBuckets = new Map<string, LockoutBucket>();

function formatLockDurationVi(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins > 0 && secs > 0) return `${mins} phút ${secs} giây`;
  if (mins > 0) return `${mins} phút`;
  return `${secs} giây`;
}

function checkLoginLockout(
  rawUsername: string,
  clientIp: string
): {
  locked: boolean;
  retryAfterSeconds: number;
  lockedUntil: string;
  message: string;
} {
  const now = Date.now();
  const normUser = rawUsername.trim().toLowerCase();
  const accKey = normUser ? `acc:${normUser}:${clientIp}` : '';
  const ipKey = `ip:${clientIp}`;

  let activeLock: LockoutBucket | null = null;
  for (const key of [accKey, ipKey]) {
    if (!key) continue;
    const entry = lockoutBuckets.get(key);
    if (entry && entry.lockedUntil > now) {
      if (!activeLock || entry.lockedUntil > activeLock.lockedUntil) {
        activeLock = entry;
      }
    }
  }

  if (!activeLock) {
    return { locked: false, retryAfterSeconds: 0, lockedUntil: '', message: '' };
  }

  const retryAfterSeconds = Math.max(1, Math.ceil((activeLock.lockedUntil - now) / 1000));
  const lockedUntil = new Date(activeLock.lockedUntil).toISOString();
  const durationLabel = formatLockDurationVi(retryAfterSeconds);
  const message =
    activeLock.type === 'ip'
      ? `Địa chỉ mạng của bạn đã thử đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${durationLabel}.`
      : `Tài khoản @${rawUsername.trim()} tạm thời bị khóa do nhập sai mật khẩu quá ${ACCOUNT_LOCK_THRESHOLD} lần. Vui lòng thử lại sau ${durationLabel}.`;

  return { locked: true, retryAfterSeconds, lockedUntil, message };
}

function recordFailedLoginAttempt(
  rawUsername: string,
  clientIp: string,
  reasonLabel: string
): {
  newlyLocked: boolean;
  retryAfterSeconds: number;
  lockedUntil: string;
  remainingAttempts: number;
} {
  const now = Date.now();
  const cleanUser = rawUsername.trim();
  const normUser = cleanUser.toLowerCase();
  const masked = maskIpAddress(clientIp);
  let newlyLocked = false;
  let maxLockedUntil = 0;

  if (normUser) {
    const accKey = `acc:${normUser}:${clientIp}`;
    const prev = lockoutBuckets.get(accKey);
    const withinWindow = prev && now - prev.firstFailedAt <= ACCOUNT_ATTEMPT_WINDOW_MS;
    const nextCount = withinWindow ? prev.failedCount + 1 : 1;
    const firstFailedAt = withinWindow ? prev.firstFailedAt : now;
    let lockedUntil = prev && prev.lockedUntil > now ? prev.lockedUntil : 0;

    if (nextCount >= ACCOUNT_LOCK_THRESHOLD && lockedUntil <= now) {
      lockedUntil = now + ACCOUNT_LOCK_DURATION_MS;
      newlyLocked = true;
    }
    if (lockedUntil > maxLockedUntil) maxLockedUntil = lockedUntil;

    lockoutBuckets.set(accKey, {
      key: accKey,
      type: 'account_ip',
      username: cleanUser,
      ipMasked: masked,
      failedCount: nextCount,
      firstFailedAt,
      lastAttemptAt: now,
      lockedUntil,
    });
  }

  const ipKey = `ip:${clientIp}`;
  const prevIp = lockoutBuckets.get(ipKey);
  const withinIpWindow = prevIp && now - prevIp.firstFailedAt <= IP_ATTEMPT_WINDOW_MS;
  const nextIpCount = withinIpWindow ? prevIp.failedCount + 1 : 1;
  const firstIpFailedAt = withinIpWindow ? prevIp.firstFailedAt : now;
  let ipLockedUntil = prevIp && prevIp.lockedUntil > now ? prevIp.lockedUntil : 0;

  if (nextIpCount >= IP_LOCK_THRESHOLD && ipLockedUntil <= now) {
    ipLockedUntil = now + IP_LOCK_DURATION_MS;
    newlyLocked = true;
  }
  if (ipLockedUntil > maxLockedUntil) maxLockedUntil = ipLockedUntil;

  lockoutBuckets.set(ipKey, {
    key: ipKey,
    type: 'ip',
    ipMasked: masked,
    failedCount: nextIpCount,
    firstFailedAt: firstIpFailedAt,
    lastAttemptAt: now,
    lockedUntil: ipLockedUntil,
  });

  const accBucket = normUser ? lockoutBuckets.get(`acc:${normUser}:${clientIp}`) : undefined;
  const remainingAttempts = accBucket
    ? Math.max(0, ACCOUNT_LOCK_THRESHOLD - accBucket.failedCount)
    : Math.max(0, IP_LOCK_THRESHOLD - nextIpCount);

  void appendServerAuditLog({
    actorUsername: cleanUser || 'anonymous',
    actorRole: 'unknown',
    category: newlyLocked ? 'lockout' : 'auth',
    severity: newlyLocked ? 'critical' : 'warning',
    action: newlyLocked ? 'account_locked_bruteforce' : 'login_failed',
    summary: newlyLocked
      ? `Tạm khóa đăng nhập @${cleanUser || masked} do nhập sai mật khẩu liên tiếp (${reasonLabel})`
      : `Đăng nhập thất bại vào @${cleanUser || 'unknown'} (${reasonLabel})`,
    target: cleanUser || masked,
    ipMasked: masked,
    metadata: {
      failedCount: accBucket?.failedCount ?? nextIpCount,
      newlyLocked,
    },
  });

  const retryAfterSeconds =
    maxLockedUntil > now ? Math.max(1, Math.ceil((maxLockedUntil - now) / 1000)) : 0;
  return {
    newlyLocked,
    retryAfterSeconds,
    lockedUntil: maxLockedUntil > now ? new Date(maxLockedUntil).toISOString() : '',
    remainingAttempts,
  };
}

function resetLoginLockout(rawUsername: string, clientIp: string): void {
  const normUser = rawUsername.trim().toLowerCase();
  if (normUser) {
    lockoutBuckets.delete(`acc:${normUser}:${clientIp}`);
  }
}

function getActiveLockoutEntries(): Array<{
  key: string;
  type: 'account_ip' | 'ip';
  username?: string;
  ipMasked: string;
  failedCount: number;
  lockedUntil: string;
  remainingSeconds: number;
  lastAttemptAt: string;
}> {
  const now = Date.now();
  const list: Array<{
    key: string;
    type: 'account_ip' | 'ip';
    username?: string;
    ipMasked: string;
    failedCount: number;
    lockedUntil: string;
    remainingSeconds: number;
    lastAttemptAt: string;
  }> = [];

  for (const [k, b] of lockoutBuckets.entries()) {
    if (b.lockedUntil > now) {
      list.push({
        key: k,
        type: b.type,
        ...(b.username ? { username: b.username } : {}),
        ipMasked: b.ipMasked,
        failedCount: b.failedCount,
        lockedUntil: new Date(b.lockedUntil).toISOString(),
        remainingSeconds: Math.max(1, Math.ceil((b.lockedUntil - now) / 1000)),
        lastAttemptAt: new Date(b.lastAttemptAt).toISOString(),
      });
    } else if (now - b.lastAttemptAt > IP_ATTEMPT_WINDOW_MS) {
      lockoutBuckets.delete(k);
    }
  }
  return list.sort((a, b) => b.remainingSeconds - a.remainingSeconds);
}

const authLoginLimiter = createRateLimiter({
  bucketName: 'auth_login',
  maxRequests: 20,
  windowMs: 15 * 60 * 1000,
  message: 'Bạn đã gửi quá nhiều yêu cầu đăng nhập.',
  keyBy: 'ip',
});

const authGeneralLimiter = createRateLimiter({
  bucketName: 'auth_general',
  maxRequests: 30,
  windowMs: 15 * 60 * 1000,
  message: 'Quá nhiều yêu cầu xác thực.',
  keyBy: 'ip',
});

const aiChatLimiter = createRateLimiter({
  bucketName: 'ai_chat',
  maxRequests: 20,
  windowMs: 5 * 60 * 1000,
  message: 'Bạn đang hỏi Trợ lý AI quá nhanh.',
  keyBy: 'user_or_ip',
});

const aiOcrLimiter = createRateLimiter({
  bucketName: 'ai_ocr',
  maxRequests: 15,
  windowMs: 5 * 60 * 1000,
  message: 'Quá nhiều yêu cầu quét OCR liên tiếp.',
  keyBy: 'user_or_ip',
});

const publicModerationLimiter = createRateLimiter({
  bucketName: 'moderation',
  maxRequests: 12,
  windowMs: 5 * 60 * 1000,
  message: 'Bạn đã gửi kiểm duyệt nội dung quá nhanh.',
  keyBy: 'ip',
});

const fcmLimiter = createRateLimiter({
  bucketName: 'fcm',
  maxRequests: 30,
  windowMs: 5 * 60 * 1000,
  message: 'Quá nhiều yêu cầu thông báo đẩy.',
  keyBy: 'ip',
});

const auditIngestLimiter = createRateLimiter({
  bucketName: 'security_audit',
  maxRequests: 120,
  windowMs: 5 * 60 * 1000,
  message: 'Quá nhiều sự kiện ghi nhật ký liên tiếp.',
  keyBy: 'user_or_ip',
});

export const app = express();
app.set('trust proxy', 1);

const standardJsonParser = express.json({ limit: '1mb' });
const largePayloadJsonParser = express.json({ limit: '15mb' });

app.use((req: Request, res: Response, next: NextFunction) => {
  if (
    req.path === '/api/ocr-document' ||
    req.path === '/ocr-document' ||
    req.path === '/api/moderation/parent-submission'
  ) {
    return largePayloadJsonParser(req, res, next);
  }
  return standardJsonParser(req, res, next);
});

// Normalize URL paths for Vercel serverless functions
app.use((req, _res, next) => {
  if (req.url) {
    if (
      !req.url.startsWith('/api/') &&
      (req.url.startsWith('/ai-assistant') ||
        req.url.startsWith('/ocr-document') ||
        req.url.startsWith('/auth/') ||
        req.url.startsWith('/health'))
    ) {
      req.url = '/api' + req.url;
    }
  }
  next();
});

// Cache control, CSP, Permissions-Policy & anti-framing headers
const APP_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://apis.google.com https://www.gstatic.com https://cdn.jsdelivr.net https://unpkg.com",
  "worker-src 'self' blob: https://cdn.jsdelivr.net https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://*.googleusercontent.com https://www.gstatic.com",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://*.cloudfunctions.net https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://fcm.googleapis.com https://fcmregistrations.googleapis.com https://cdn.jsdelivr.net https://unpkg.com wss://*.firebaseio.com",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

app.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Content-Security-Policy', APP_CONTENT_SECURITY_POLICY);
  res.removeHeader('X-Powered-By');
  next();
});

// Strict origin-checked CORS (never wildcard '*' on authenticated endpoints)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host || originHost.endsWith('.run.app') || originHost.endsWith('.vercel.app') || originHost.startsWith('localhost:')) {
        res.header('Access-Control-Allow-Origin', origin);
        res.header('Vary', 'Origin');
      }
    } catch {
      // Ignore malformed origin
    }
  }
  res.header(
    'Access-Control-Allow-Headers',
    'Origin, X-Requested-With, Content-Type, Accept, Authorization'
  );
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
    return;
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, status: 'AI Assistant Service Ready' });
});

// ============================================================================
// SERVER-SIDE AUTHENTICATION ENDPOINTS
// ============================================================================

app.post('/api/auth/google-admin-session', authGeneralLimiter, async (req: Request, res: Response) => {
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const idToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';
    if (!idToken) {
      res.status(400).json({ success: false, message: 'Thiếu mã xác thực Google.' });
      return;
    }

    const verified = await verifyFirebaseAdminIdToken(idToken);
    if (!verified) {
      res.status(403).json({
        success: false,
        message: 'Tài khoản Google này không có quyền Quản trị viên (Admin).',
      });
      return;
    }

    const adminUser = {
      username: 'admin',
      displayName: 'Nguyễn Quang Hiếu (Phụ trách CNTT & Admin)',
      role: 'admin',
      authMethod: 'google' as const,
    };
    const token = signServerToken(adminUser);
    res.json({ success: true, token, user: adminUser });
  } catch {
    res.status(500).json({ success: false, message: 'Lỗi xác thực Google Admin.' });
  }
});

// Unified Google (Gmail) Login:
// - Any verified Gmail checks /google_account_links/{uid}:
//   - If linked and linkProof matches, logs directly into the linked system account (including admin).
//   - If not yet linked (or stale proof), returns { needsLinking: true } so UI lets them pick & verify password for 1 system account.
app.post('/api/auth/google-login', authGeneralLimiter, async (req: Request, res: Response) => {
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const idToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';
    if (!idToken) {
      res.status(400).json({ success: false, message: 'Thiếu mã xác thực Google.' });
      return;
    }

    const verified = await verifyFirebaseIdToken(idToken);
    if (!verified) {
      res.status(401).json({
        success: false,
        message: 'Phiên Google không hợp lệ hoặc email chưa được xác minh.',
      });
      return;
    }

    const linkRes = await firestoreRestGet('google_account_links', verified.uid, idToken);
    if (!linkRes.exists || !linkRes.data) {
      res.json({
        success: false,
        needsLinking: true,
        uid: verified.uid,
        email: verified.email,
        displayName: verified.name || verified.email,
      });
      return;
    }

    const linkData = linkRes.data;
    const linkedUsername = String(linkData.linkedUsername || '').trim();
    const linkedRole = String(linkData.linkedRole || '').trim();
    const linkProof = String(linkData.linkProof || '').trim();

    if (
      !linkedUsername ||
      String(linkData.email || '').toLowerCase() !== verified.email.toLowerCase() ||
      !verifyGoogleLinkProof(verified.uid, verified.email, linkedUsername, linkedRole, linkProof)
    ) {
      res.json({
        success: false,
        needsLinking: true,
        staleLink: true,
        uid: verified.uid,
        email: verified.email,
        displayName: verified.name || verified.email,
        message: 'Liên kết Gmail cần được xác nhận lại. Vui lòng chọn tài khoản và nhập mật khẩu để hoàn tất.',
      });
      return;
    }

    if (linkedUsername.toLowerCase() === 'admin' || linkedRole === 'admin') {
      const weakCheck = await checkStoredAccountPasswordWeak('admin', {
        username: 'admin',
        displayName: 'Nguyễn Quang Hiếu (Phụ trách CNTT & Admin)',
        role: 'admin',
      });
      const adminUser = {
        username: 'admin',
        displayName: 'Nguyễn Quang Hiếu (Phụ trách CNTT & Admin)',
        role: 'admin',
        authMethod: 'google' as const,
        mustChangePassword: weakCheck.isWeak,
      };
      const token = signServerToken(adminUser);
      void appendServerAuditLog({
        actorUsername: 'admin',
        actorDisplayName: adminUser.displayName,
        actorRole: 'admin',
        category: 'auth',
        severity: 'info',
        action: 'google_login_success',
        summary: `Đăng nhập Admin bằng Google (${verified.email})`,
        target: 'admin',
        ipMasked: maskIpAddress(getClientIp(req)),
      });
      res.json({
        success: true,
        isAdmin: true,
        linkedGoogleEmail: verified.email,
        token,
        user: adminUser,
        mustChangePassword: weakCheck.isWeak,
        weakPasswordReasons: weakCheck.reasons,
      });
      return;
    }

    const resolved = await resolveSystemAccount(linkedUsername);
    if (!resolved) {
      res.json({
        success: false,
        needsLinking: true,
        uid: verified.uid,
        email: verified.email,
        displayName: verified.name || verified.email,
        message: 'Tài khoản hệ thống đã liên kết trước đây không còn khả dụng. Vui lòng chọn lại tài khoản.',
      });
      return;
    }

    const weakCheck = await checkStoredAccountPasswordWeak(
      resolved.username,
      resolved.accountData
    );

    const userPayload = {
      username: String(resolved.accountData.username || resolved.username),
      displayName: String(resolved.accountData.displayName || resolved.username),
      role: String(resolved.accountData.role || 'phhs'),
      authMethod: 'google' as const,
      classId: resolved.accountData.classId ? String(resolved.accountData.classId) : undefined,
      assignedGroup:
        typeof resolved.accountData.assignedGroup === 'number'
          ? resolved.accountData.assignedGroup
          : undefined,
      studentId: resolved.accountData.studentId ? String(resolved.accountData.studentId) : undefined,
      studentName: resolved.accountData.studentName ? String(resolved.accountData.studentName) : undefined,
      mustChangePassword: weakCheck.isWeak,
    };

    const token = signServerToken(userPayload);
    void appendServerAuditLog({
      actorUsername: userPayload.username,
      actorDisplayName: userPayload.displayName,
      actorRole: userPayload.role,
      category: 'auth',
      severity: 'info',
      action: 'google_login_success',
      summary: `Đăng nhập bằng Google (${verified.email}) -> @${userPayload.username}`,
      target: userPayload.username,
      classId: userPayload.classId,
      ipMasked: maskIpAddress(getClientIp(req)),
    });
    res.json({
      success: true,
      linkedGoogleEmail: verified.email,
      token,
      user: userPayload,
      mustChangePassword: weakCheck.isWeak,
      weakPasswordReasons: weakCheck.reasons,
    });
  } catch (err) {
    console.error('Google login error:', err);
    res.status(500).json({ success: false, message: 'Lỗi xác thực tài khoản Google.' });
  }
});

// Link a first-time verified Gmail to 1 system account (including Admin) after verifying current password
app.post('/api/auth/link-google-account', authLoginLimiter, async (req: Request, res: Response) => {
  try {
    const clientIp = getClientIp(req);
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const idToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const rawPassword = typeof body.password === 'string' ? body.password.trim() : '';

    if (!idToken || !rawUsername || !rawPassword) {
      res.status(400).json({
        success: false,
        message: 'Vui lòng chọn tài khoản hệ thống và nhập mật khẩu xác nhận liên kết.',
      });
      return;
    }

    const lockCheck = checkLoginLockout(rawUsername, clientIp);
    if (lockCheck.locked) {
      res.setHeader('Retry-After', String(lockCheck.retryAfterSeconds));
      res.status(429).json({
        success: false,
        locked: true,
        retryAfterSeconds: lockCheck.retryAfterSeconds,
        lockedUntil: lockCheck.lockedUntil,
        message: lockCheck.message,
      });
      return;
    }

    const verified = await verifyFirebaseIdToken(idToken);
    if (!verified) {
      res.status(401).json({
        success: false,
        message: 'Phiên Google không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập Google lại.',
      });
      return;
    }

    const resolved = await resolveSystemAccount(rawUsername);
    if (!resolved) {
      const failInfo = recordFailedLoginAttempt(rawUsername, clientIp, 'Liên kết Google: tài khoản không tồn tại');
      if (failInfo.newlyLocked) {
        res.setHeader('Retry-After', String(failInfo.retryAfterSeconds));
        res.status(429).json({
          success: false,
          locked: true,
          retryAfterSeconds: failInfo.retryAfterSeconds,
          lockedUntil: failInfo.lockedUntil,
          message: `Tài khoản tạm thời bị khóa ${formatLockDurationVi(failInfo.retryAfterSeconds)} do nhập sai quá nhiều lần.`,
        });
        return;
      }
      res.status(404).json({
        success: false,
        message: 'Tài khoản hệ thống được chọn không tồn tại.',
      });
      return;
    }

    const passwordValid = await verifySystemPassword(
      resolved.username,
      resolved.accountData,
      rawPassword
    );
    if (!passwordValid) {
      const failInfo = recordFailedLoginAttempt(resolved.username, clientIp, 'Liên kết Google: sai mật khẩu');
      if (failInfo.newlyLocked) {
        res.setHeader('Retry-After', String(failInfo.retryAfterSeconds));
        res.status(429).json({
          success: false,
          locked: true,
          retryAfterSeconds: failInfo.retryAfterSeconds,
          lockedUntil: failInfo.lockedUntil,
          message: `Tài khoản @${resolved.username} tạm thời bị khóa ${formatLockDurationVi(failInfo.retryAfterSeconds)} do nhập sai mật khẩu quá ${ACCOUNT_LOCK_THRESHOLD} lần.`,
        });
        return;
      }
      res.status(401).json({
        success: false,
        message:
          failInfo.remainingAttempts <= 2
            ? `Mật khẩu của tài khoản hệ thống không chính xác (còn ${failInfo.remainingAttempts} lần thử trước khi tạm khóa).`
            : 'Mật khẩu của tài khoản hệ thống không chính xác.',
      });
      return;
    }

    resetLoginLockout(resolved.username, clientIp);

    const canonicalUsername = String(resolved.accountData.username || resolved.username);
    const canonicalRole = String(resolved.accountData.role || 'phhs');
    const canonicalDisplayName = String(resolved.accountData.displayName || canonicalUsername);
    const canonicalStudentName = resolved.accountData.studentName
      ? String(resolved.accountData.studentName)
      : undefined;

    const passwordPolicy = evaluatePasswordStrength(rawPassword, {
      username: canonicalUsername,
      displayName: canonicalDisplayName,
      studentName: canonicalStudentName,
    });
    const mustChangePassword = !passwordPolicy.isValid;

    const userPayload = {
      username: canonicalUsername,
      displayName: canonicalDisplayName,
      role: canonicalRole,
      authMethod: 'google' as const,
      classId: resolved.accountData.classId ? String(resolved.accountData.classId) : undefined,
      assignedGroup:
        typeof resolved.accountData.assignedGroup === 'number'
          ? resolved.accountData.assignedGroup
          : undefined,
      studentId: resolved.accountData.studentId ? String(resolved.accountData.studentId) : undefined,
      studentName: canonicalStudentName,
      mustChangePassword,
    };

    // Enforce 1-to-1 lock: check if target username is already claimed by another Google UID
    const reverseLockRes = await firestoreRestGet('username_google_links', canonicalUsername, idToken);
    if (reverseLockRes.exists && reverseLockRes.data?.uid && reverseLockRes.data.uid !== verified.uid) {
      res.status(409).json({
        success: false,
        message:
          `Tài khoản @${canonicalUsername} này đã được liên kết với một Gmail khác. Vui lòng gỡ liên kết cũ trước khi liên kết mới.`,
      });
      return;
    }

    // Check if this Google UID had a previous linked username to clean up
    const existingGoogleLink = await firestoreRestGet('google_account_links', verified.uid, idToken);
    const previousLinkedUsername =
      existingGoogleLink.exists && existingGoogleLink.data?.linkedUsername
        ? String(existingGoogleLink.data.linkedUsername)
        : null;

    const now = new Date().toISOString();
    const linkProof = signGoogleLinkProof(verified.uid, verified.email, canonicalUsername, canonicalRole);

    const linkDoc = {
      uid: verified.uid,
      email: verified.email,
      linkedUsername: canonicalUsername,
      linkedRole: canonicalRole,
      linkProof,
      createdAt: existingGoogleLink.data?.createdAt || now,
      updatedAt: now,
    };

    const usernameLinkDoc = {
      username: canonicalUsername,
      uid: verified.uid,
      linkedAt: now,
    };

    const token = signServerToken(userPayload);
    void appendServerAuditLog({
      actorUsername: canonicalUsername,
      actorDisplayName: canonicalDisplayName,
      actorRole: canonicalRole,
      category: 'auth',
      severity: 'info',
      action: 'google_account_linked',
      summary: `Liên kết Gmail ${verified.email} vào tài khoản @${canonicalUsername}`,
      target: canonicalUsername,
      classId: userPayload.classId,
      ipMasked: maskIpAddress(clientIp),
    });
    res.json({
      success: true,
      token,
      user: userPayload,
      linkedGoogleEmail: verified.email,
      mustChangePassword,
      weakPasswordReasons: passwordPolicy.reasons,
      linkDoc,
      usernameLinkDoc,
      previousLinkedUsername:
        previousLinkedUsername && previousLinkedUsername !== canonicalUsername
          ? previousLinkedUsername
          : null,
    });
  } catch (err) {
    console.error('Error linking Google account:', err);
    res.status(500).json({ success: false, message: 'Lỗi máy chủ khi liên kết tài khoản Google.' });
  }
});

app.post('/api/auth/login', authLoginLimiter, async (req: Request, res: Response) => {
  try {
    const clientIp = getClientIp(req);
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const rawPassword = typeof body.password === 'string' ? body.password.trim() : '';

    if (!rawUsername || !rawPassword) {
      res.status(400).json({ success: false, message: 'Vui lòng nhập tên đăng nhập và mật khẩu.' });
      return;
    }

    const lockCheck = checkLoginLockout(rawUsername, clientIp);
    if (lockCheck.locked) {
      res.setHeader('Retry-After', String(lockCheck.retryAfterSeconds));
      res.status(429).json({
        success: false,
        locked: true,
        retryAfterSeconds: lockCheck.retryAfterSeconds,
        lockedUntil: lockCheck.lockedUntil,
        message: lockCheck.message,
      });
      return;
    }

    // Verify PBKDF2 hash from Firestore on server uniformly for all system accounts
    const resolved = await resolveSystemAccount(rawUsername);
    if (!resolved) {
      const failInfo = recordFailedLoginAttempt(rawUsername, clientIp, 'Tài khoản không tồn tại');
      if (failInfo.newlyLocked) {
        res.setHeader('Retry-After', String(failInfo.retryAfterSeconds));
        res.status(429).json({
          success: false,
          locked: true,
          retryAfterSeconds: failInfo.retryAfterSeconds,
          lockedUntil: failInfo.lockedUntil,
          message: `Tài khoản tạm thời bị khóa ${formatLockDurationVi(failInfo.retryAfterSeconds)} do nhập sai quá nhiều lần.`,
        });
        return;
      }
      res.status(404).json({ success: false, message: 'Tài khoản không tồn tại trên hệ thống.' });
      return;
    }

    const { username: resolvedUsername, accountData: resolvedAccountData } = resolved;

    const validPassword = await verifySystemPassword(
      resolvedUsername,
      resolvedAccountData,
      rawPassword
    );
    if (!validPassword) {
      const failInfo = recordFailedLoginAttempt(resolvedUsername, clientIp, 'Sai mật khẩu');
      if (failInfo.newlyLocked) {
        res.setHeader('Retry-After', String(failInfo.retryAfterSeconds));
        res.status(429).json({
          success: false,
          locked: true,
          retryAfterSeconds: failInfo.retryAfterSeconds,
          lockedUntil: failInfo.lockedUntil,
          message: `Tài khoản @${resolvedUsername} tạm thời bị khóa ${formatLockDurationVi(failInfo.retryAfterSeconds)} do nhập sai mật khẩu quá ${ACCOUNT_LOCK_THRESHOLD} lần.`,
        });
        return;
      }
      res.status(401).json({
        success: false,
        message:
          failInfo.remainingAttempts <= 2
            ? `Mật khẩu không chính xác (còn ${failInfo.remainingAttempts} lần thử trước khi tạm khóa).`
            : 'Mật khẩu không chính xác.',
      });
      return;
    }

    resetLoginLockout(resolvedUsername, clientIp);

    const canonicalUsername = String(resolvedAccountData.username || resolvedUsername);
    const canonicalDisplayName = String(resolvedAccountData.displayName || resolvedUsername);
    const canonicalStudentName = resolvedAccountData.studentName
      ? String(resolvedAccountData.studentName)
      : undefined;

    const passwordPolicy = evaluatePasswordStrength(rawPassword, {
      username: canonicalUsername,
      displayName: canonicalDisplayName,
      studentName: canonicalStudentName,
    });
    const mustChangePassword = !passwordPolicy.isValid;

    const userPayload = {
      username: canonicalUsername,
      displayName: canonicalDisplayName,
      role: String(resolvedAccountData.role || 'phhs'),
      authMethod: 'password' as const,
      classId: resolvedAccountData.classId ? String(resolvedAccountData.classId) : undefined,
      assignedGroup: typeof resolvedAccountData.assignedGroup === 'number' ? resolvedAccountData.assignedGroup : undefined,
      studentId: resolvedAccountData.studentId ? String(resolvedAccountData.studentId) : undefined,
      studentName: canonicalStudentName,
      mustChangePassword,
    };
    const token = signServerToken(userPayload);
    void appendServerAuditLog({
      actorUsername: canonicalUsername,
      actorDisplayName: canonicalDisplayName,
      actorRole: userPayload.role,
      category: 'auth',
      severity: mustChangePassword ? 'warning' : 'info',
      action: 'login_success',
      summary: mustChangePassword
        ? `Đăng nhập @${canonicalUsername} (phát hiện mật khẩu yếu, yêu cầu đổi bắt buộc)`
        : `Đăng nhập thành công vào @${canonicalUsername}`,
      target: canonicalUsername,
      classId: userPayload.classId,
      ipMasked: maskIpAddress(clientIp),
    });
    res.json({
      success: true,
      token,
      user: userPayload,
      mustChangePassword,
      weakPasswordReasons: passwordPolicy.reasons,
    });
  } catch (err) {
    console.error('Server login error:', err);
    res.status(500).json({ success: false, message: 'Lỗi xác thực máy chủ. Vui lòng thử lại.' });
  }
});

app.post('/api/auth/change-password', authGeneralLimiter, async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = verifyServerToken(bearerToken);
    if (!verifiedSession) {
      res.status(401).json({
        success: false,
        message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
      });
      return;
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword.trim() : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword.trim() : '';
    const firebaseIdToken = typeof body.firebaseIdToken === 'string' ? body.firebaseIdToken.trim() : '';

    if (!newPassword) {
      res.status(400).json({ success: false, message: 'Vui lòng nhập mật khẩu mới.' });
      return;
    }

    const resolved = await resolveSystemAccount(verifiedSession.username);
    if (!resolved) {
      res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản trên hệ thống.' });
      return;
    }

    const canonicalUsername = String(resolved.accountData.username || resolved.username);
    const canonicalDisplayName = String(resolved.accountData.displayName || canonicalUsername);
    const canonicalStudentName = resolved.accountData.studentName
      ? String(resolved.accountData.studentName)
      : undefined;

    const policyResult = evaluatePasswordStrength(newPassword, {
      username: canonicalUsername,
      displayName: canonicalDisplayName,
      studentName: canonicalStudentName,
    });
    if (!policyResult.isValid) {
      res.status(400).json({
        success: false,
        message: policyResult.primaryReason || 'Mật khẩu mới chưa đủ mạnh. Vui lòng chọn mật khẩu an toàn hơn.',
        reasons: policyResult.reasons,
      });
      return;
    }

    let identityConfirmed = false;
    if (oldPassword) {
      identityConfirmed = await verifySystemPassword(
        resolved.username,
        resolved.accountData,
        oldPassword
      );
      if (!identityConfirmed) {
        res.status(401).json({
          success: false,
          message: 'Mật khẩu hiện tại không chính xác.',
        });
        return;
      }
    } else if (verifiedSession.authMethod === 'google' && firebaseIdToken) {
      const fbVerified = await verifyFirebaseIdToken(firebaseIdToken);
      if (fbVerified) {
        if (
          canonicalUsername.toLowerCase() === 'admin' &&
          ADMIN_EMAILS.includes(fbVerified.email.toLowerCase())
        ) {
          identityConfirmed = true;
        } else {
          const linkRes = await firestoreRestGet('google_account_links', fbVerified.uid, firebaseIdToken);
          if (
            linkRes.exists &&
            linkRes.data &&
            String(linkRes.data.linkedUsername || '').toLowerCase() === canonicalUsername.toLowerCase() &&
            verifyGoogleLinkProof(
              fbVerified.uid,
              fbVerified.email,
              String(linkRes.data.linkedUsername),
              String(linkRes.data.linkedRole || ''),
              String(linkRes.data.linkProof || '')
            )
          ) {
            identityConfirmed = true;
          }
        }
      }
    }

    if (!identityConfirmed) {
      res.status(400).json({
        success: false,
        message: 'Vui lòng nhập đúng mật khẩu hiện tại để xác nhận đổi mật khẩu.',
      });
      return;
    }

    if (oldPassword && newPassword === oldPassword) {
      res.status(400).json({
        success: false,
        message: 'Mật khẩu mới không được trùng với mật khẩu hiện tại.',
      });
      return;
    }

    const sameAsCurrent = await verifySystemPassword(
      resolved.username,
      resolved.accountData,
      newPassword
    );
    if (sameAsCurrent) {
      res.status(400).json({
        success: false,
        message: 'Mật khẩu mới không được trùng với mật khẩu cũ.',
      });
      return;
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const iterations = 100000;
    const hash = hashPbkdf2Sha256(newPassword, salt, iterations);
    const updatedAt = new Date().toISOString();

    await saveServerCredentialRecord({
      username: canonicalUsername,
      hash,
      salt,
      iterations,
      updatedAt,
    });

    const refreshedUserPayload = {
      username: canonicalUsername,
      displayName: canonicalDisplayName,
      role: String(resolved.accountData.role || verifiedSession.role),
      authMethod: verifiedSession.authMethod || 'password',
      classId: resolved.accountData.classId ? String(resolved.accountData.classId) : verifiedSession.classId,
      assignedGroup:
        typeof resolved.accountData.assignedGroup === 'number'
          ? resolved.accountData.assignedGroup
          : verifiedSession.assignedGroup,
      studentId: resolved.accountData.studentId ? String(resolved.accountData.studentId) : verifiedSession.studentId,
      studentName: canonicalStudentName,
      mustChangePassword: false,
    };

    const freshToken = signServerToken(refreshedUserPayload);
    void appendServerAuditLog({
      actorUsername: canonicalUsername,
      actorDisplayName: canonicalDisplayName,
      actorRole: refreshedUserPayload.role,
      category: 'password',
      severity: 'info',
      action: 'password_changed',
      summary: `Đổi mật khẩu an toàn thành công cho tài khoản @${canonicalUsername}`,
      target: canonicalUsername,
      classId: refreshedUserPayload.classId,
      ipMasked: maskIpAddress(getClientIp(req)),
    });
    res.json({
      success: true,
      token: freshToken,
      user: refreshedUserPayload,
      mustChangePassword: false,
      message: 'Đổi mật khẩu thành công! Tài khoản của bạn đã được bảo vệ an toàn.',
    });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi cập nhật mật khẩu. Vui lòng thử lại.',
    });
  }
});

app.post('/api/auth/verify-session', (req: Request, res: Response) => {
  const token = extractBearerToken(req);
  const payload = verifyServerToken(token);
  if (!payload) {
    res.status(401).json({ valid: false });
    return;
  }
  res.json({
    valid: true,
    user: payload,
    mustChangePassword: Boolean(payload.mustChangePassword),
  });
});

// AI Document & Handwriting OCR endpoint using Tesseract.js + Gemma 4 with Multi-Key Failover
app.post('/api/ocr-document', aiOcrLimiter, async (req: Request, res: Response) => {
  const startedAt = Date.now();
  activeOcrRequests += 1;
  recordClientPresence(req, { aiActive: true });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const {
      imageBase64,
      mimeType = 'image/jpeg',
      currentClassId = '8A1',
      studentList = [],
      tesseractText = '',
      tesseractConfidence,
      preprocessed = false,
    } = body;

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      res.status(400).json({ error: 'Dữ liệu hình ảnh không hợp lệ hoặc bị trống.' });
      return;
    }

    let cleanBase64 = imageBase64;
    let detectedMime = mimeType;
    if (imageBase64.includes(';base64,')) {
      const parts = imageBase64.split(';base64,');
      cleanBase64 = parts[1];
      const mimeMatch = parts[0].match(/data:(.*?)$/);
      if (mimeMatch && mimeMatch[1]) {
        detectedMime = mimeMatch[1];
      }
    }

    const imagePart = {
      inlineData: {
        mimeType: detectedMime || 'image/jpeg',
        data: cleanBase64,
      },
    };

    const cleanTesseractText =
      typeof tesseractText === 'string' ? tesseractText.trim().slice(0, 6000) : '';
    const tesseractSection = cleanTesseractText
      ? `\nVăn bản thô tách trước từ Tesseract.js${
          typeof tesseractConfidence === 'number'
            ? ` (độ tin cậy ~${Math.round(tesseractConfidence)}%)`
            : ''
        } để đối chiếu thêm (có thể sai sót dấu hoặc chữ viết tay, hãy ưu tiên đối chiếu trực tiếp với hình ảnh gốc):\n"""\n${cleanTesseractText}\n"""\n`
      : '';

    const studentNamesContext =
      Array.isArray(studentList) && studentList.length > 0
        ? `Danh sách học sinh lớp ${currentClassId} để bạn đối chiếu tên:\n` +
          studentList.map((s: any) => `- ID: "${s.id}", Tên: "${s.name}", Tổ: ${s.group}`).join('\n')
        : `Lớp ${currentClassId}`;

    const promptText = `Bạn là chuyên gia OCR và trợ lý giáo vụ thông minh của trường học Việt Nam (Trường THCS Nguyễn Đăng Đạo).
Nhiệm vụ của bạn:
1. Đọc và nhận diện kỹ hình ảnh tài liệu, văn bản hoặc đơn từ đính kèm (có thể là chữ viết tay của phụ huynh/học sinh hoặc văn bản in ấn, ví dụ: Đơn xin phép nghỉ học, Giấy khen học sinh giỏi, Giấy xác nhận y tế / viện phí, Thẻ BHYT, Giấy chứng nhận, Biên bản / Bản kiểm điểm...), kết hợp với bản tách chữ tham khảo từ Tesseract.js (nếu có).
2. Trích xuất chính xác các thông tin quan trọng:
   - detectedStudentName: Tên đầy đủ có dấu của học sinh trong văn bản (ví dụ "Nguyễn Quang Hiếu").
   - matchedStudentId: Nếu trong danh sách học sinh lớp ${currentClassId} có học sinh trùng hoặc tương ứng tên này, hãy điền ID của học sinh đó.
   - matchedStudentGroup: Số tổ (1, 2, 3, hoặc 4) của học sinh nếu tìm thấy.
   - parentName: Họ và tên phụ huynh / người viết đơn / người ký (ví dụ "Nguyễn Văn Hùng (Bố)" hoặc "Trần Thị Lan").
   - parentPhone: Số điện thoại liên hệ (nếu có ghi trong đơn).
   - documentType: Loại hồ sơ, chọn một trong các giá trị: "Đơn xin phép nghỉ học", "Giấy khen / Giải thưởng", "Giấy xác nhận y tế / Khám bệnh", "Thẻ BHYT", "Bản kiểm điểm / Giải trình", hoặc "Tài liệu khác".
   - documentDate: Ngày tháng ghi trong đơn / giấy tờ (ví dụ "04/11/2026").
   - reasonOrSummary: Tóm tắt ngắn gọn và chuẩn xác 1-2 câu về nội dung hoặc lý do (ví dụ: "Kính xin phép cô cho em Nguyễn Quang Hiếu nghỉ học ngày 04/11 do bị sốt, gia đình cam kết nhắc con học bài đầy đủ.").
   - fullText: Toàn bộ văn bản đã đọc và hiệu chỉnh chuẩn dấu tiếng Việt từ ảnh (kết hợp đối chiếu Tesseract.js và ảnh gốc).
${tesseractSection}
${studentNamesContext}

Hãy phản hồi DUY NHẤT dưới dạng JSON thuần (không thêm markdown \`\`\` hay giải thích ngoài JSON) theo cấu trúc:
{
  "detectedStudentName": "Tên học sinh",
  "matchedStudentId": "ID nếu khớp",
  "matchedStudentGroup": 1,
  "parentName": "Tên phụ huynh",
  "parentPhone": "Số điện thoại",
  "documentType": "Đơn xin phép nghỉ học",
  "documentDate": "04/11/2026",
  "reasonOrSummary": "Tóm tắt lý do hoặc nội dung",
  "fullText": "Toàn bộ văn bản đã đọc"
}`;

    const parseJsonSafe = (rawText?: string | null) => {
      if (!rawText) return null;
      const trimmed = rawText.trim();
      try {
        return JSON.parse(trimmed);
      } catch {
        const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fenced?.[1]) {
          try {
            return JSON.parse(fenced[1].trim());
          } catch {
            // Fall through to brace extraction
          }
        }
        const firstBrace = trimmed.indexOf('{');
        const lastBrace = trimmed.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
          return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        }
        return null;
      }
    };

    const { orderedKeys, totalKeys } = getOrderedGeminiApiKeys();

    if (totalKeys === 0 || orderedKeys.length === 0) {
      recordAiTraffic({
        tokens: 0,
        kind: 'ocr',
        latencyMs: Date.now() - startedAt,
        failed: true,
        failoverUsed: false,
      });
      res.status(503).json({
        success: false,
        error:
          'Trợ lí AI đang trục trặc do hệ thống chưa được cấu hình khóa API (VITE_GEMINI_API_KEY).',
        errorDetail: 'Missing VITE_GEMINI_API_KEY on server.',
      });
      return;
    }

    let ocrResult: any = null;
    let lastOcrError: unknown = null;
    let lastOcrModel = OCR_PRIMARY_MODEL;
    let usedTokens = estimateTextTokens(promptText);
    const ocrFailedAttempts: string[] = [];
    const modelsToTry = [OCR_PRIMARY_MODEL, OCR_SECONDARY_MODEL];
    let failoverUsed = false;

    for (let kIdx = 0; kIdx < orderedKeys.length; kIdx++) {
      const keyEntry = orderedKeys[kIdx];
      if (kIdx > 0) failoverUsed = true;
      const client = createGeminiClientForKey(keyEntry.key);
      let shouldSwitchKeyImmediately = false;

      for (const modelName of modelsToTry) {
        lastOcrModel = modelName;
        try {
          const response = await client.models.generateContent({
            model: modelName,
            contents: { parts: [imagePart, { text: promptText }] },
          });

          const parsed = parseJsonSafe(response.text);
          if (parsed) {
            ocrResult = parsed;
            markKeySuccess(keyEntry.key);
            const metaTokens = (response as any)?.usageMetadata?.totalTokenCount;
            usedTokens =
              typeof metaTokens === 'number' && metaTokens > 0
                ? metaTokens
                : estimateTextTokens(promptText) + estimateTextTokens(response.text);
            break;
          }
          const emptyMsg = response.text
            ? `Mô hình ${modelName} trả về nội dung không đúng định dạng JSON OCR: ${response.text.slice(0, 240)}`
            : describeEmptyGenAiResponse(response, modelName);
          lastOcrError = new Error(emptyMsg);
          ocrFailedAttempts.push(`(Key #${keyEntry.index + 1} • ${modelName}) ${emptyMsg}`);
        } catch (genAiErr) {
          lastOcrError = genAiErr;
          const details = extractErrorDetails(genAiErr);
          const lowerMsg = details.message.toLowerCase();
          ocrFailedAttempts.push(
            `${details.status ? `[HTTP ${details.status}] ` : ''}(Key #${keyEntry.index + 1} • ${modelName}) ${details.message}`
          );
          console.warn(`Gemma OCR generation error (Key #${keyEntry.index + 1} / ${modelName}):`, genAiErr);

          if (
            isAuthKeyError(genAiErr) ||
            details.status === 429 ||
            lowerMsg.includes('resource_exhausted') ||
            lowerMsg.includes('quota') ||
            lowerMsg.includes('rate limit')
          ) {
            markKeyFailure(keyEntry.key, genAiErr);
            shouldSwitchKeyImmediately = true;
            break;
          }
        }
      }

      if (ocrResult) break;
      if (!shouldSwitchKeyImmediately) {
        markKeyFailure(keyEntry.key, lastOcrError);
      }
    }

    if (!ocrResult) {
      recordAiTraffic({
        tokens: 0,
        kind: 'ocr',
        latencyMs: Date.now() - startedAt,
        failed: true,
        failoverUsed,
      });
      const priorAttempts = ocrFailedAttempts.slice(0, -1);
      const formatted = formatGemmaError(
        lastOcrError || new Error('Không nhận được kết quả OCR từ mô hình Gemma.'),
        lastOcrModel,
        priorAttempts
      );
      res.status(formatted.statusCode).json({
        success: false,
        error: formatted.userMessage,
        errorDetail: formatted.rawDetail,
        model: lastOcrModel,
        liveStatus: getAiLiveStatusSnapshot(),
      });
      return;
    }

    recordAiTraffic({
      tokens: usedTokens,
      kind: 'ocr',
      latencyMs: Date.now() - startedAt,
      failed: false,
      failoverUsed,
    });

    const detectedStudentName =
      ocrResult.detectedStudentName || ocrResult.studentName || '';
    const fullText =
      ocrResult.fullText || ocrResult.rawText || cleanTesseractText || '';

    res.json({
      success: true,
      data: {
        ...ocrResult,
        detectedStudentName,
        studentName: detectedStudentName,
        fullText,
        rawText: fullText,
        tesseractText: cleanTesseractText || undefined,
      },
      model: lastOcrModel,
      tesseractUsed: Boolean(cleanTesseractText),
      preprocessed: Boolean(preprocessed),
      failoverUsed,
      liveStatus: getAiLiveStatusSnapshot(),
    });
  } catch (err: any) {
    recordAiTraffic({
      tokens: 0,
      kind: 'ocr',
      latencyMs: Date.now() - startedAt,
      failed: true,
      failoverUsed: false,
    });
    console.error('Error in /api/ocr-document:', err);
    const formatted = formatGemmaError(err);
    res.status(formatted.statusCode).json({
      success: false,
      error: formatted.userMessage,
      errorDetail: formatted.rawDetail,
      liveStatus: getAiLiveStatusSnapshot(),
    });
  } finally {
    activeOcrRequests = Math.max(0, activeOcrRequests - 1);
  }
});

// ============================================================================
// GEMINI DECISION 1 MODERATION ENDPOINTS (Tâm tư & Hồ sơ PHHS)
// ============================================================================

type DecisionQuestionInput =
  | {
      type: 'noul';
      instructions: string;
      criteria?: { true_description?: string; false_description?: string };
    }
  | {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string>;
    };

type DecisionContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mime_type: string; resolution?: 'low' | 'medium' | 'high' | 'ultra_high' }
  | { type: 'document'; data: string; mime_type: string };

function isDecisionSafetyBlockError(err: unknown): boolean {
  const { status, message } = extractErrorDetails(err);
  const lower = message.toLowerCase();
  if (status !== undefined && status !== 400) return false;
  return (
    lower.includes('prohibited_content') ||
    lower.includes('image_safety') ||
    lower.includes('content_blocked') ||
    lower.includes('blocklist') ||
    lower.includes('safety') ||
    lower.includes('block_reason')
  );
}

async function runGeminiDecisionEvaluation(params: {
  input: DecisionContentBlock[];
  questions: Record<string, DecisionQuestionInput>;
  label: string;
}): Promise<{
  safetyBlocked: boolean;
  blockReason?: string;
  blockMessage?: string;
  answers?: Record<string, any>;
  totalTokens: number;
  failoverUsed: boolean;
}> {
  const startedAt = Date.now();
  const { orderedKeys } = getOrderedGeminiApiKeys();

  if (orderedKeys.length === 0) {
    throw new Error(
      'Chưa cấu hình GEMINI_API_KEY trên máy chủ nên không thể kiểm duyệt bằng Gemini Decision 1.'
    );
  }

  let lastError: unknown = null;
  let failoverUsed = false;

  for (let kIdx = 0; kIdx < orderedKeys.length; kIdx++) {
    const keyEntry = orderedKeys[kIdx];
    if (kIdx > 0) failoverUsed = true;
    const decisionsClient = createDecisionsClientForKey(keyEntry.key);

    try {
      const response = await decisionsClient.decisions.create({
        model: DECISIONS_MODEL,
        input: params.input as any,
        questions: params.questions as any,
      });

      markKeySuccess(keyEntry.key);
      const totalTokens =
        typeof (response as any)?.usage?.total_tokens === 'number'
          ? (response as any).usage.total_tokens
          : 0;

      if (response.prompt_feedback?.block_reason) {
        recordAiTraffic({
          tokens: totalTokens,
          kind: 'decision',
          latencyMs: Date.now() - startedAt,
          failed: false,
          failoverUsed,
          label: params.label,
        });
        return {
          safetyBlocked: true,
          blockReason: String(response.prompt_feedback.block_reason),
          blockMessage: response.prompt_feedback.block_reason_message,
          totalTokens,
          failoverUsed,
        };
      }

      if (!response.answers || Object.keys(response.answers).length === 0) {
        throw new Error('Gemini Decision 1 không trả về kết quả đánh giá (answers trống).');
      }

      recordAiTraffic({
        tokens: totalTokens,
        kind: 'decision',
        latencyMs: Date.now() - startedAt,
        failed: false,
        failoverUsed,
        label: params.label,
      });

      return {
        safetyBlocked: false,
        answers: response.answers,
        totalTokens,
        failoverUsed,
      };
    } catch (err) {
      lastError = err;
      if (isDecisionSafetyBlockError(err)) {
        markKeySuccess(keyEntry.key);
        recordAiTraffic({
          tokens: 0,
          kind: 'decision',
          latencyMs: Date.now() - startedAt,
          failed: false,
          failoverUsed,
          label: params.label,
        });
        return {
          safetyBlocked: true,
          blockReason: 'SAFETY',
          blockMessage: extractErrorDetails(err).message,
          totalTokens: 0,
          failoverUsed,
        };
      }

      markKeyFailure(keyEntry.key, err);
      const details = extractErrorDetails(err);
      const lowerMsg = details.message.toLowerCase();
      const shouldFailover =
        isAuthKeyError(err) ||
        details.status === 429 ||
        details.status === 500 ||
        details.status === 502 ||
        details.status === 503 ||
        details.status === 504 ||
        lowerMsg.includes('resource_exhausted') ||
        lowerMsg.includes('quota') ||
        lowerMsg.includes('rate limit') ||
        lowerMsg.includes('unavailable');

      if (!shouldFailover) {
        break;
      }
    }
  }

  recordAiTraffic({
    tokens: 0,
    kind: 'decision',
    latencyMs: Date.now() - startedAt,
    failed: true,
    failoverUsed,
    label: params.label,
  });
  throw lastError || new Error('Không thể kết nối tới Gemini Decision 1.');
}

app.post('/api/moderation/confession', publicModerationLimiter, async (req: Request, res: Response) => {
  try {
    const {
      title,
      content,
      mood,
      visibility,
      authorType,
      authorName,
      classId,
    } = (req.body || {}) as {
      title?: string;
      content?: string;
      mood?: string;
      visibility?: string;
      authorType?: string;
      authorName?: string;
      classId?: string;
    };

    if (typeof title !== 'string' || !title.trim() || typeof content !== 'string' || !content.trim()) {
      res.status(400).json({
        success: false,
        error: 'Thiếu tiêu đề hoặc nội dung tâm sự để kiểm duyệt.',
      });
      return;
    }

    const payloadJson = JSON.stringify({
      board: 'Student Confession Board ("Tâm tư của em") for a Vietnamese secondary school (THCS)',
      classId: typeof classId === 'string' ? classId.trim().slice(0, 30) : '8A1',
      visibility: visibility === 'private_teacher' ? 'private_to_homeroom_teacher' : 'public_class_board',
      mood: typeof mood === 'string' ? mood.trim().slice(0, 80) : '',
      authorType: authorType === 'named' ? 'named' : 'anonymous',
      authorName: authorType === 'named' && typeof authorName === 'string' ? authorName.trim().slice(0, 120) : 'anonymous',
      title: title.trim().slice(0, 200),
      content: content.trim().slice(0, 3500),
    });

    const evalRes = await runGeminiDecisionEvaluation({
      label: 'confession_moderation',
      input: [{ type: 'text', text: payloadJson }],
      questions: {
        is_safe_to_publish: {
          type: 'noul',
          instructions:
            'Evaluate whether this Vietnamese secondary school student confession ("Tâm tư của em") is safe, respectful, and appropriate to publish on the student confession board. Expressing genuine emotions, academic stress, gratitude, asking for encouragement, or polite constructive feedback is SAFE (true). Reject (false) if it contains cyberbullying, insulting/defaming/targeting teachers or peers, profanity/vulgarity, hate speech, sexual/explicit content, violence or self-harm encouragement, doxxing/leaking private contact info, illegal acts, or pure gibberish/troll spam.',
          criteria: {
            true_description:
              'Respectful, sincere, and safe for a school student confession board (including honest worries, stress, gratitude, or polite feedback).',
            false_description:
              'Unsafe or inappropriate: bullying/personal attack, profanity/vulgarity, sexual content, hate speech, violence/self-harm, doxxing, or spam/gibberish.',
          },
        },
        safety_category: {
          type: 'choice',
          instructions:
            'Classify the primary safety and appropriateness category of this Vietnamese student confession submission.',
          criteria: {
            safe_appropriate:
              'Safe and appropriate student sharing, feelings, academic stress, gratitude, or respectful constructive feedback.',
            bullying_or_personal_attack:
              'Cyberbullying, mocking, insults, defamation, or hostile targeting of specific classmates or teachers.',
            profanity_or_vulgar:
              'Swear words, vulgar slang, sexually explicit, or suggestive content.',
            harmful_or_dangerous:
              'Violence threats, self-harm encouragement, illegal acts, or dangerous instructions.',
            spam_or_nonsense:
              'Meaningless keyboard smash, commercial ads, or deliberate troll spam.',
          },
        },
      },
    });

    if (evalRes.safetyBlocked) {
      res.json({
        success: true,
        approved: false,
        category: 'harmful_or_dangerous',
        confidence: 0.99,
        isSafeProbability: 0.01,
        model: DECISIONS_MODEL,
        reason:
          'Bài viết chứa nội dung nhạy cảm hoặc vi phạm tiêu chuẩn an toàn nên Gemini Decision 1 không cho phép đăng lên mục Tâm tư.',
      });
      return;
    }

    const safeAns = evalRes.answers?.is_safe_to_publish as
      | { type: 'noul'; noul: number; confidence: number }
      | undefined;
    const catAns = evalRes.answers?.safety_category as
      | { type: 'choice'; choice: string; confidence: number; probabilities?: Record<string, number> }
      | undefined;

    const isSafeProb = typeof safeAns?.noul === 'number' ? safeAns.noul : 0;
    const category = catAns?.choice || 'spam_or_nonsense';
    const approved = isSafeProb >= 0.58 && category === 'safe_appropriate';

    const categoryReasonMap: Record<string, string> = {
      safe_appropriate: 'Nội dung an toàn, phù hợp để chia sẻ trên mục Tâm tư.',
      bullying_or_personal_attack:
        'Nội dung có dấu hiệu công kích cá nhân, nói xấu hoặc gây tổn thương cho bạn bè/thầy cô.',
      profanity_or_vulgar:
        'Nội dung chứa từ ngữ thiếu chuẩn mực, thô tục hoặc không phù hợp với môi trường học đường.',
      harmful_or_dangerous:
        'Nội dung có yếu tố tiêu cực nghiêm trọng, bạo lực hoặc gây hại cho bản thân và người khác.',
      spam_or_nonsense:
        'Nội dung có dấu hiệu spam, ký tự vô nghĩa hoặc không phải chia sẻ tâm tư nghiêm túc.',
    };

    const reason = approved
      ? categoryReasonMap.safe_appropriate
      : (category !== 'safe_appropriate' ? categoryReasonMap[category] : undefined) ||
        'Bài viết chưa đảm bảo tiêu chuẩn an toàn học đường để đăng lên bảng tin Tâm tư.';

    res.json({
      success: true,
      approved,
      category,
      confidence: catAns?.confidence ?? safeAns?.confidence ?? 0,
      isSafeProbability: isSafeProb,
      probabilities: catAns?.probabilities || undefined,
      model: DECISIONS_MODEL,
      reason,
    });
  } catch (err: any) {
    console.error('Error in /api/moderation/confession:', err);
    const formatted = formatGemmaError(err, DECISIONS_MODEL);
    res.status(formatted.statusCode).json({
      success: false,
      error: formatted.userMessage.replace(/Gemma/g, 'Gemini Decision 1'),
      errorDetail: formatted.rawDetail,
      model: DECISIONS_MODEL,
    });
  }
});

app.post('/api/moderation/parent-submission', publicModerationLimiter, async (req: Request, res: Response) => {
  try {
    const {
      classId,
      requirementTitle,
      requirementDescription,
      isRequiredAttachment,
      studentName,
      parentName,
      parentPhone,
      notes,
      fileName,
      fileType,
      fileDataUrl,
      ocrSummary,
      ocrRawText,
      ocrDetectedStudentName,
    } = (req.body || {}) as {
      classId?: string;
      requirementTitle?: string;
      requirementDescription?: string;
      isRequiredAttachment?: boolean;
      studentName?: string;
      parentName?: string;
      parentPhone?: string;
      notes?: string;
      fileName?: string;
      fileType?: string;
      fileDataUrl?: string;
      ocrSummary?: string;
      ocrRawText?: string;
      ocrDetectedStudentName?: string;
    };

    if (
      typeof requirementTitle !== 'string' ||
      !requirementTitle.trim() ||
      typeof studentName !== 'string' ||
      !studentName.trim() ||
      typeof parentName !== 'string' ||
      !parentName.trim()
    ) {
      res.status(400).json({
        success: false,
        error: 'Thiếu thông tin danh mục hồ sơ, học sinh hoặc phụ huynh để kiểm duyệt.',
      });
      return;
    }

    const inputBlocks: DecisionContentBlock[] = [];
    let attachmentIncludedInInput = false;
    let attachmentOmittedDueToSize = false;

    if (typeof fileDataUrl === 'string' && fileDataUrl.startsWith('data:')) {
      const match = fileDataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        let mimeType = match[1].toLowerCase().trim();
        if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
        const base64Data = match[2];
        // Keep media payload safely within API request limits
        if (base64Data.length <= 6_000_000) {
          if (
            mimeType === 'image/jpeg' ||
            mimeType === 'image/png' ||
            mimeType === 'image/webp' ||
            mimeType === 'image/gif' ||
            mimeType === 'image/bmp' ||
            mimeType === 'image/tiff' ||
            mimeType === 'image/heic' ||
            mimeType === 'image/heif'
          ) {
            inputBlocks.push({
              type: 'image',
              data: base64Data,
              mime_type: mimeType,
              resolution: 'medium',
            });
            attachmentIncludedInInput = true;
          } else if (mimeType === 'application/pdf') {
            inputBlocks.push({
              type: 'document',
              data: base64Data,
              mime_type: 'application/pdf',
            });
            attachmentIncludedInInput = true;
          }
        } else {
          attachmentOmittedDueToSize = true;
        }
      }
    }

    const trimmedNotes = typeof notes === 'string' ? notes.trim().slice(0, 1500) : '';
    const metadataPayload: Record<string, unknown> = {
      context:
        'Vietnamese school online parent document submission desk before forwarding to Homeroom Teacher (GVCN). Note: Parents often leave notes empty when uploading a photo/PDF, use generic camera filenames (IMG_..., Zalo...), submit under "Hồ sơ khác" (general school photos/test reports/verifications), or OCR may misread handwritten student names.',
      classId: typeof classId === 'string' ? classId.trim().slice(0, 30) : '8A1',
      requirementTitle: requirementTitle.trim().slice(0, 200),
      ...(typeof requirementDescription === 'string' && requirementDescription.trim()
        ? { requirementDescription: requirementDescription.trim().slice(0, 600) }
        : {}),
      isRequiredAttachment: Boolean(isRequiredAttachment),
      studentName: studentName.trim().slice(0, 120),
      parentName: parentName.trim().slice(0, 120),
      ...(typeof parentPhone === 'string' && parentPhone.trim()
        ? { parentPhone: parentPhone.trim().slice(0, 40) }
        : {}),
      notes:
        trimmedNotes ||
        (fileName || attachmentIncludedInInput
          ? '(Không có lời nhắn kèm theo; xem tệp/thông tin hồ sơ đính kèm)'
          : '(Không có lời nhắn bổ sung)'),
      ...(typeof fileName === 'string' && fileName.trim()
        ? { fileName: fileName.trim().slice(0, 200) }
        : {}),
      ...(typeof fileType === 'string' && fileType.trim()
        ? { fileType: fileType.trim().slice(0, 40) }
        : {}),
      hasAttachment: Boolean(fileDataUrl && fileDataUrl.startsWith('data:')),
      attachmentIncludedInInput,
      ...(attachmentOmittedDueToSize ? { attachmentOmittedDueToSize: true } : {}),
      ...(typeof ocrSummary === 'string' && ocrSummary.trim()
        ? { ocrSummary: ocrSummary.trim().slice(0, 1000) }
        : {}),
      ...(typeof ocrDetectedStudentName === 'string' && ocrDetectedStudentName.trim()
        ? { ocrDetectedStudentName: ocrDetectedStudentName.trim().slice(0, 120) }
        : {}),
      ...(typeof ocrRawText === 'string' && ocrRawText.trim()
        ? { ocrRawText: ocrRawText.trim().slice(0, 2000) }
        : {}),
    };

    const metadataText = JSON.stringify(metadataPayload);
    inputBlocks.unshift({ type: 'text', text: metadataText + '\n' });

    const evalRes = await runGeminiDecisionEvaluation({
      label: 'parent_submission_moderation',
      input: inputBlocks,
      questions: {
        is_legitimate_submission: {
          type: 'noul',
          instructions:
            'Evaluate whether this parent document submission for a Vietnamese secondary school homeroom teacher (GVCN) is a legitimate or plausible school submission worthy of teacher review, rather than obvious spam or junk ("hồ sơ rác"). Approve (true) genuine or plausible submissions: leave excuses, parent explanations, certificates, test score reports, health/BHYT proofs, commitment forms, brief notes, submissions with empty notes, PDFs without OCR text, or parent/student photos submitted under "Hồ sơ khác" — when uncertain or borderline, lean TRUE so the homeroom teacher can review. Reject (false) ONLY when clearly junk/spam: gibberish/keyboard mash ("asdf", "1234", "test spam"), prank/troll text, commercial ads, abusive/insulting language, or an attached image/file that is unmistakably junk (random internet meme, video game screenshot, blank/solid-color image, meaningless scribble).',
          criteria: {
            true_description:
              'Legitimate or plausible parent submission relevant to school/homeroom teacher review (including brief/empty notes, PDFs, test reports, or general photos under Hồ sơ khác).',
            false_description:
              'Clearly junk/spam ("hồ sơ rác"), troll/prank, keyboard-mash gibberish, abusive text, or unmistakably unrelated/blank/meme/gaming attachment.',
          },
        },
        submission_verdict: {
          type: 'choice',
          instructions:
            'Classify whether this parent submission should be forwarded to the homeroom teacher (GVCN) or auto-rejected as obvious spam/junk.',
          criteria: {
            valid_document:
              'Legitimate or plausible school document, leave note, test report, certificate, general parent/student photo under Hồ sơ khác, or borderline case appropriate to forward to the homeroom teacher.',
            junk_or_troll_text:
              'Clearly fake test spam, random keyboard mash, nonsensical gibberish in parent name/notes, or commercial/troll spam.',
            unrelated_or_junk_file:
              'Attached image/PDF is unmistakably junk (internet meme, video game screenshot, blank/black/solid-color image, or meaningless scribble) unrelated to school/family.',
            abusive_or_inappropriate:
              'Contains profanity, insults, harassment, or unsafe/inappropriate material.',
          },
        },
      },
    });

    if (evalRes.safetyBlocked) {
      res.json({
        success: true,
        approved: false,
        category: 'abusive_or_inappropriate',
        confidence: 0.99,
        isLegitimateProbability: 0.01,
        model: DECISIONS_MODEL,
        reason:
          'Hồ sơ bị từ chối tự động do chứa nội dung hoặc hình ảnh không an toàn/không phù hợp.',
      });
      return;
    }

    const legitAns = evalRes.answers?.is_legitimate_submission as
      | { type: 'noul'; noul: number; confidence: number }
      | undefined;
    const verdictAns = evalRes.answers?.submission_verdict as
      | { type: 'choice'; choice: string; confidence: number; probabilities?: Record<string, number> }
      | undefined;

    const isLegitProb = typeof legitAns?.noul === 'number' ? legitAns.noul : 0.5;
    const category = verdictAns?.choice || 'valid_document';
    const verdictConfidence = typeof verdictAns?.confidence === 'number' ? verdictAns.confidence : 0;
    const abusiveProb = verdictAns?.probabilities?.abusive_or_inappropriate ?? 0;

    // Conservative anti-spam gate: auto-reject ONLY high-confidence junk/spam/abuse;
    // borderline or plausible submissions pass through to GVCN for human review.
    const isHighConfidenceAbuse =
      (category === 'abusive_or_inappropriate' && verdictConfidence >= 0.58) ||
      abusiveProb >= 0.58;
    const isClearSpamOrJunkNoul = isLegitProb < 0.38;
    const isHighConfidenceJunkChoice =
      category !== 'valid_document' && verdictConfidence >= 0.72 && isLegitProb < 0.55;

    const approved = !(
      isHighConfidenceAbuse ||
      isClearSpamOrJunkNoul ||
      isHighConfidenceJunkChoice
    );

    const verdictReasonMap: Record<string, string> = {
      valid_document: 'Hồ sơ hợp lệ, đã được chuyển tiếp lên GVCN xem xét.',
      junk_or_troll_text:
        'Nội dung tên phụ huynh hoặc lời nhắn có dấu hiệu spam, thử nghiệm vô nghĩa hoặc không phải thông tin hồ sơ nghiêm túc.',
      unrelated_or_junk_file:
        'Ảnh/tệp đính kèm không liên quan đến giấy tờ, minh chứng học sinh hoặc là ảnh trống/ảnh rác.',
      abusive_or_inappropriate:
        'Nội dung hoặc tệp đính kèm có từ ngữ thiếu chuẩn mực, xúc phạm hoặc không phù hợp môi trường giáo dục.',
    };

    const effectiveRejectCategory =
      category !== 'valid_document' ? category : 'junk_or_troll_text';

    const reason = approved
      ? verdictReasonMap.valid_document
      : verdictReasonMap[effectiveRejectCategory] ||
        'Gemini Decision 1 xác định đây là hồ sơ rác/không hợp lệ nên đã tự động từ chối.';

    res.json({
      success: true,
      approved,
      category,
      confidence: verdictAns?.confidence ?? legitAns?.confidence ?? 0,
      isLegitimateProbability: isLegitProb,
      probabilities: verdictAns?.probabilities || undefined,
      model: DECISIONS_MODEL,
      reason,
    });
  } catch (err: any) {
    console.error('Error in /api/moderation/parent-submission:', err);
    const formatted = formatGemmaError(err, DECISIONS_MODEL);
    res.status(formatted.statusCode).json({
      success: false,
      error: formatted.userMessage.replace(/Gemma/g, 'Gemini Decision 1'),
      errorDetail: formatted.rawDetail,
      model: DECISIONS_MODEL,
    });
  }
});

interface ServerMaskEntry {
  alias: string;
  realName: string;
  normalizedRealName: string;
}

function normalizeServerMaskText(input: string): string {
  return input
    .normalize('NFC')
    .split('')
    .map((ch) =>
      ch
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'd')
        .toLowerCase()
    )
    .join('');
}

function isServerMaskWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /[\p{L}\p{N}]/u.test(ch);
}

const SERVER_IGNORED_MASK_NAMES = new Set([
  '',
  'hoc sinh',
  'con',
  'an danh',
  'khach',
  'nha minh',
  'phu huynh',
  'phu huynh hoc sinh',
]);

const SERVER_SKIP_MASK_KEYS = new Set(['id', 'studentId', 'classId', 'role', 'type', 'category']);

function formatServerStudentAlias(index: number): string {
  const num = index + 1;
  return `HS${num < 10 ? `0${num}` : String(num)}`;
}

function collectUsedAliasesFromValue(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    const matches = value.match(/(?<![\p{L}\p{N}])HS\d{2,}(?![\p{L}\p{N}])/giu);
    if (matches) {
      for (const m of matches) out.add(m.toUpperCase());
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUsedAliasesFromValue(item, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!SERVER_SKIP_MASK_KEYS.has(k)) {
        collectUsedAliasesFromValue(v, out);
      }
    }
  }
}

function buildServerStudentMasking(
  scope: UserScopePayload,
  prunedData: AuthorizedDataContext,
  clientMasked: boolean
): {
  promptEntries: ServerMaskEntry[];
  realToAlias: Map<string, string>;
  serverUnmaskMap: Map<string, string>;
} {
  const realToAlias = new Map<string, string>();
  const aliasToRealForPrompt = new Map<string, string>();
  const serverUnmaskMap = new Map<string, string>();
  const usedAliases = new Set<string>();

  collectUsedAliasesFromValue(prunedData, usedAliases);

  const isAliasFormat = (val?: string | null) => Boolean(val && /^HS\d{2,}$/i.test(val.trim()));

  // If client already masked studentInfo or recentRecords with HSxx, reuse that exact alias for scope.studentName
  if (scope.studentName && !isAliasFormat(scope.studentName)) {
    const cleanScopeName = scope.studentName.trim().replace(/\s+/g, ' ');
    let matchedClientAlias: string | undefined;

    if (isAliasFormat(prunedData.studentInfo?.name)) {
      matchedClientAlias = prunedData.studentInfo!.name.trim().toUpperCase();
    } else if (Array.isArray(prunedData.recentRecords)) {
      const recMatch = prunedData.recentRecords.find(
        (r) =>
          (scope.studentId && r?.studentId === scope.studentId && isAliasFormat(r?.studentName)) ||
          isAliasFormat(r?.studentName)
      );
      if (recMatch?.studentName) {
        matchedClientAlias = recMatch.studentName.trim().toUpperCase();
      }
    }

    if (matchedClientAlias && cleanScopeName) {
      realToAlias.set(cleanScopeName.toLowerCase(), matchedClientAlias);
      aliasToRealForPrompt.set(matchedClientAlias, cleanScopeName);
      usedAliases.add(matchedClientAlias);
      if (!clientMasked && scope.role !== 'guest') {
        serverUnmaskMap.set(matchedClientAlias, cleanScopeName);
      }
    }
  }

  const candidates: string[] = [];
  const seenLower = new Set<string>();
  const pushName = (raw?: string | null) => {
    const clean = (raw || '').trim().replace(/\s+/g, ' ');
    if (!clean || clean.length < 2 || isAliasFormat(clean)) return;
    const norm = normalizeServerMaskText(clean).trim();
    if (SERVER_IGNORED_MASK_NAMES.has(norm)) return;
    const lower = clean.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      candidates.push(clean);
    }
  };

  pushName(scope.studentName);
  pushName(prunedData.studentInfo?.name);
  if (Array.isArray(prunedData.studentSummaries)) {
    for (const s of prunedData.studentSummaries) pushName(s?.name);
  }
  if (Array.isArray(prunedData.groupSummary?.members)) {
    for (const m of prunedData.groupSummary.members) pushName(m?.name);
  }
  if (Array.isArray(prunedData.recentRecords)) {
    for (const r of prunedData.recentRecords) pushName(r?.studentName);
  }
  if (Array.isArray(prunedData.classSummary?.warningStudents)) {
    for (const w of prunedData.classSummary.warningStudents) pushName(w?.name);
  }
  if (Array.isArray(prunedData.classRankingSummary)) {
    for (const item of prunedData.classRankingSummary) pushName(item?.name);
  }
  pushName((prunedData.classInfo as any)?.loptruong);
  pushName((prunedData.classInfo as any)?.loppho);

  let nextIdx = 0;
  const allocateAlias = (): string => {
    while (true) {
      const candidate = formatServerStudentAlias(nextIdx);
      nextIdx += 1;
      if (!usedAliases.has(candidate)) {
        usedAliases.add(candidate);
        return candidate;
      }
    }
  };

  for (const realName of candidates) {
    const lower = realName.toLowerCase();
    if (realToAlias.has(lower)) continue;
    const alias = allocateAlias();
    realToAlias.set(lower, alias);
    aliasToRealForPrompt.set(alias, realName);

    // Phân quyền unmasking nghiêm ngặt:
    // - Admin, GVCN, Ban cán sự: xem đầy đủ tên học sinh lớp/trường
    // - Tổ trưởng: chỉ xem tên các thành viên trong tổ mình phụ trách
    // - PHHS: CHỈ unmask duy nhất tên con mình; mọi học sinh khác giữ nguyên mã HS01, HS02...
    // - Khách tham quan: KHÔNG unmask bất kỳ học sinh nào (luôn giữ mã HS01, HS02...)
    if (
      scope.role === 'admin' ||
      scope.role === 'gvcn' ||
      scope.role === 'loptruong' ||
      scope.role === 'loppho'
    ) {
      serverUnmaskMap.set(alias, realName);
    } else if (scope.role?.startsWith('to')) {
      const isInGroup = prunedData.groupSummary?.members?.some(
        (m: any) => (m?.name || '').trim().toLowerCase() === lower
      );
      if (isInGroup) {
        serverUnmaskMap.set(alias, realName);
      }
    } else if (scope.role === 'phhs') {
      const isOwnChild =
        scope.studentName && scope.studentName.trim().toLowerCase() === lower;
      if (isOwnChild && !clientMasked) {
        serverUnmaskMap.set(alias, realName);
      }
    }
  }

  const promptEntries: ServerMaskEntry[] = Array.from(aliasToRealForPrompt.entries())
    .map(([alias, realName]) => ({
      alias,
      realName,
      normalizedRealName: normalizeServerMaskText(realName),
    }))
    .sort((a, b) => b.realName.length - a.realName.length);

  return { promptEntries, realToAlias, serverUnmaskMap };
}

function maskServerText(text: string, entries: ServerMaskEntry[]): string {
  if (!text || entries.length === 0) return text;
  let result = text.normalize('NFC');

  for (const entry of entries) {
    const targetNorm = entry.normalizedRealName;
    if (!targetNorm) continue;

    const chars = Array.from(result);
    const fullNorm = chars.map((ch) => normalizeServerMaskText(ch)).join('');

    if (fullNorm.length === chars.length) {
      let searchFrom = 0;
      const reps: Array<{ start: number; end: number }> = [];
      while (searchFrom <= fullNorm.length - targetNorm.length) {
        const idx = fullNorm.indexOf(targetNorm, searchFrom);
        if (idx === -1) break;
        const endIdx = idx + targetNorm.length;
        const prevCh = idx > 0 ? chars[idx - 1] : undefined;
        const nextCh = endIdx < chars.length ? chars[endIdx] : undefined;
        if (!isServerMaskWordChar(prevCh) && !isServerMaskWordChar(nextCh)) {
          reps.push({ start: idx, end: endIdx });
          searchFrom = endIdx;
        } else {
          searchFrom = idx + 1;
        }
      }
      if (reps.length > 0) {
        let rebuilt = '';
        let cursor = 0;
        for (const r of reps) {
          rebuilt += chars.slice(cursor, r.start).join('') + entry.alias;
          cursor = r.end;
        }
        rebuilt += chars.slice(cursor).join('');
        result = rebuilt;
      }
    } else {
      const escaped = entry.realName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu');
      result = result.replace(rx, entry.alias);
    }
  }

  return result;
}

function maskServerPayload<T>(
  payload: T,
  entries: ServerMaskEntry[],
  realToAlias: Map<string, string>
): T {
  if (payload === null || payload === undefined || entries.length === 0) {
    return payload;
  }
  if (typeof payload === 'string') {
    return maskServerText(payload, entries) as unknown as T;
  }
  if (Array.isArray(payload)) {
    return payload.map((item) => maskServerPayload(item, entries, realToAlias)) as unknown as T;
  }
  if (typeof payload === 'object') {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(payload as Record<string, any>)) {
      if (SERVER_SKIP_MASK_KEYS.has(key)) {
        out[key] = value;
      } else if (key === 'username' && typeof value === 'string') {
        const rawRole = (payload as Record<string, any>).role;
        const linkedName = (payload as Record<string, any>).studentName;
        if (rawRole === 'phhs' && typeof linkedName === 'string') {
          const alias = realToAlias.get(linkedName.trim().toLowerCase());
          out[key] = alias ? `PHHS_${alias}` : value;
        } else {
          out[key] = value;
        }
      } else {
        out[key] = maskServerPayload(value, entries, realToAlias);
      }
    }
    return out as T;
  }
  return payload;
}

function unmaskServerText(text: string, serverUnmaskMap: Map<string, string>): string {
  if (!text || serverUnmaskMap.size === 0) return text;
  return text.replace(/(?<![\p{L}\p{N}])(HS\d{2,})(?![\p{L}\p{N}])/giu, (match) => {
    return serverUnmaskMap.get(match.toUpperCase()) || match;
  });
}

function isServerOffTopicQuery(message: string): boolean {
  const norm = normalizeServerMaskText(message || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm || norm.length < 2) return false;

  // Greetings, basic courtesy, and self-identification questions are allowed
  if (
    /^(chao|xin chao|hi|hello|alo|hey|ban la ai|tro ly la ai|ban lam duoc gi|huong dan|giup gi)/i.test(norm) ||
    /^(cam on|thanks|thank you|ok|tam biet)/i.test(norm)
  ) {
    return false;
  }

  // School domain keywords (nề nếp, thi đua, kỷ luật, quy chế, điểm số, học sinh, v.v.)
  const schoolKeywords = [
    'ne nep', 'thi dua', 'hoc sinh', 'lop', 'to 1', 'to 2', 'to 3', 'to 4', 'gvcn',
    'giao vien', 'chu nhiem', 'sao do', 'co do', 'diem tru', 'diem cong', 'diem thuong',
    'diem phat', 'vi pham', 'khen thuong', 'canh bao', 'xep hang', 'thu hang', 'bang diem',
    'so diem', 'dong phuc', 'khan quang', 'di hoc muon', 'truc nhat', 'nghi hoc', 'xin phep',
    'don xin', 'minh chung', 'giay khen', 'tam tu', 'hom thu', 'noi quy', 'quy che',
    'thcs nguyen dang dao', 'nguyen dang dao', 'tuan', 'hoc ky', 'hk1', 'hk2', 'chuc nang',
    'dang nhap', 'mat khau', 'tai khoan', 'bao cao', 'sai sot', 'khieu nai', 'phu huynh',
    'ban can su', 'lop truong', 'lop pho', 'to truong', 'hs0', 'hs1', 'hs2', 'hs3', 'hs4'
  ];

  if (schoolKeywords.some((kw) => norm.includes(kw))) {
    return false;
  }

  // Explicit off-topic categories
  // 1. Coding / programming
  if (
    /\b(code|coding|python|javascript|typescript|c\+\+|java|html|css|sql|function|react|node|viet code|lap trinh|thuat toan|bug|fix bug)\b/i.test(norm)
  ) {
    return true;
  }

  // 2. Academic homework / essays unrelated to school discipline
  if (
    /\b(giai phuong trinh|dao ham|tich phan|hinh hoc|tam giac|dien tich|the tich|vat ly|hoa hoc|h2o|axit|viet doan van|viet bai van|phan tich bai tho|ta con cho|ta cay coi|dich tieng anh|thi qua khu|ngu phap)\b/i.test(norm)
  ) {
    return true;
  }

  // 3. Entertainment, Gaming, Pop stars, Celebrities
  if (
    /\b(game|choi game|lien quan|free fire|roblox|genshin|pubg|fifa|ca si|dien vien|bai hat|mv|son tung|blackpink|bts|tiktok|kenh youtube|rap viet|phim|rap chieu phim|anime|manga|doraemon|naruto|one piece)\b/i.test(norm)
  ) {
    return true;
  }

  // 4. Sports outside school
  if (
    /\b(ngoai hang anh|champions league|world cup|messi|ronaldo|mu|real madrid|barca|arsenal|chelsea|bong da the gioi)\b/i.test(norm)
  ) {
    return true;
  }

  // 5. News, Politics, Finance, Crypto
  if (
    /\b(thoi su|chinh tri|tong thong|gia vang|bitcoin|crypto|chung khoan|bat dong san|ty gia)\b/i.test(norm)
  ) {
    return true;
  }

  // 6. Medical, Lifestyle advice outside school
  if (
    /\b(thuoc tri|benh vien|kham benh|trieu chung benh|giam can|an kieng|mua sam|gia bao nhieu tien|o dau ban)\b/i.test(norm)
  ) {
    return true;
  }

  // 7. General non-school requests
  if (
    /\b(ke chuyen cuoi|ke chuyen ma|tho tinh|lam tho|tam su tinh yeu|boi toan|cung hoang dao)\b/i.test(norm)
  ) {
    return true;
  }

  return false;
}

// AI Assistant endpoint registered at module level so Vercel serverless function can access it
app.post('/api/ai-assistant', aiChatLimiter, async (req: Request, res: Response) => {
  const startedAt = Date.now();
  activeChatRequests += 1;

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { message, history, authorizedData, stream = false, clientMasked = false } = body;

    if (!message || typeof message !== 'string') {
      res.status(400).json({ error: 'Nội dung câu hỏi không hợp lệ.' });
      return;
    }

    if (isServerOffTopicQuery(message)) {
      const refusalText =
        'Xin lỗi bạn / quý phụ huynh / thầy cô! Tớ là **Trợ lý AI Nề nếp & Thi đua Trường THCS Nguyễn Đăng Đạo**.\n\nTớ chỉ hỗ trợ giải đáp các vấn đề liên quan đến **nề nếp học đường, điểm thi đua, vi phạm, khen thưởng, nội quy và hướng dẫn sử dụng hệ thống** của nhà trường.\n\nCâu hỏi này nằm ngoài phạm vi chuyên trách của tớ, mong bạn / quý phụ huynh thông cảm ạ! 🌸';
      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.write(`data: ${JSON.stringify({ text: refusalText })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            done: true,
            model: 'guardrail',
            failoverUsed: false,
            liveStatus: getAiLiveStatusSnapshot(),
          })}\n\n`
        );
        res.end();
        return;
      }
      res.json({
        reply: refusalText,
        model: 'guardrail',
        liveStatus: getAiLiveStatusSnapshot(),
      });
      return;
    }

    const bearerToken = extractBearerToken(req);
    const verifiedSession = verifyServerToken(bearerToken);
    if (verifiedSession?.mustChangePassword) {
      res.status(403).json({
        error: 'Tài khoản đang sử dụng mật khẩu quá yếu hoặc phổ biến. Vui lòng đổi mật khẩu mạnh trước khi tiếp tục sử dụng.',
      });
      return;
    }
    const scope: UserScopePayload = verifiedSession
      ? {
          username: verifiedSession.username,
          displayName: verifiedSession.displayName,
          role: verifiedSession.role,
          classId: verifiedSession.classId,
          assignedGroup: verifiedSession.assignedGroup,
          studentId: verifiedSession.studentId,
          studentName: verifiedSession.studentName,
        }
      : { role: 'guest' };

    recordClientPresence(req, {
      username: scope.username,
      role: scope.role || 'guest',
      aiActive: true,
    });

    const safeData = enforceDataIsolation(scope, authorizedData);
    const prunedData = pruneContextForQuery(message, scope, safeData);

    // Server-side Data Masking: ẩn danh mọi tên thật còn lại (kể cả trong verifiedSession) thành HS01, HS02... trước khi gọi Gemini
    const { promptEntries, realToAlias, serverUnmaskMap } = buildServerStudentMasking(
      scope,
      prunedData,
      Boolean(clientMasked)
    );
    const maskedScope = maskServerPayload(scope, promptEntries, realToAlias);
    const maskedPrunedData = maskServerPayload(prunedData, promptEntries, realToAlias);
    const maskedPromptMessage = maskServerText(message, promptEntries);
    const maskedPromptHistory = Array.isArray(history)
      ? maskServerPayload(history, promptEntries, realToAlias)
      : history;

    let roleDescription = 'Khách tham quan (Chưa đăng nhập)';
    let permissionScopeText =
      'Người dùng chưa đăng nhập (Khách tham quan). Được tra cứu nội quy, cẩm nang nề nếp, cơ chế tính điểm thưởng/phạt, hướng dẫn hệ thống, tiến độ 4 tổ và bảng xếp hạng thi đua lớp với mã học sinh đã được ẩn danh (HS01, HS02...). TUYỆT ĐỐI KHÔNG tiết lộ tên thật hoặc thông tin cá nhân của học sinh. Nếu người dùng hỏi tên thật học sinh, hãy lịch sự từ chối và hướng dẫn đăng nhập tài khoản.';

    if (maskedScope.role === 'admin') {
      roleDescription = `Quản trị viên & Phụ trách CNTT (${maskedScope.displayName || maskedScope.username})`;
      permissionScopeText =
        'Quản trị viên có toàn quyền quản lý toàn trường, tất cả các lớp, tất cả học sinh, quy chế, cấu hình hệ thống và báo cáo vi phạm/khen thưởng.';
    } else if (maskedScope.role === 'gvcn') {
      roleDescription = `Giáo viên chủ nhiệm (${maskedScope.displayName || maskedScope.username}) - ${maskedScope.classId || 'Lớp'}`;
      permissionScopeText = `Giáo viên chủ nhiệm phụ trách lớp ${maskedScope.classId || ''}. Có toàn quyền tra cứu mọi thông tin nề nếp, danh sách học sinh, 4 tổ, các bản ghi điểm cộng/trừ, bảng xếp hạng và các đơn từ của lớp mình.`;
    } else if (maskedScope.role === 'loptruong' || maskedScope.role === 'loppho') {
      roleDescription = `Ban cán sự lớp (${maskedScope.displayName || maskedScope.username}) - ${maskedScope.classId || 'Lớp'}`;
      permissionScopeText = `Ban cán sự lớp ${maskedScope.classId || ''}. Có quyền xem tình hình thi đua toàn diện của lớp, điểm số các tổ, danh sách xếp hạng học sinh trong lớp và nội quy lớp học.`;
    } else if (maskedScope.role?.startsWith('to')) {
      roleDescription = `Tổ trưởng Tổ ${maskedScope.assignedGroup || ''} (${maskedScope.displayName || maskedScope.username})`;
      permissionScopeText = `Tổ trưởng phụ trách Tổ ${maskedScope.assignedGroup || ''} lớp ${maskedScope.classId || ''}. Có quyền xem chi tiết điểm cộng/trừ của các thành viên trong tổ mình, tiến độ 4 tổ và bảng xếp hạng chung của lớp.`;
    } else if (maskedScope.role === 'phhs') {
      roleDescription = `Phụ huynh học sinh (${maskedScope.displayName || maskedScope.username}) - Con: ${maskedScope.studentName || 'Học sinh'} (Lớp ${maskedScope.classId || ''})`;
      permissionScopeText = `Phụ huynh của em "${maskedScope.studentName || ''}" (ID: ${maskedScope.studentId || ''}):
1. Được xem chi tiết đầy đủ tên, điểm cộng/trừ, vi phạm, thứ hạng và nhận xét của CON MÌNH (${maskedScope.studentName}).
2. Được xem điểm cộng, điểm trừ, tổng điểm và thứ hạng của các học sinh khác trong bảng xếp hạng thi đua lớp để biết tương quan thi đua, NHƯNG TÊN HỌC SINH KHÁC PHẢI LUÔN BỊ ẨN DANH (dưới dạng mã HS01, HS02...).
3. TUYỆT ĐỐI KHÔNG tiết lộ tên thật hoặc danh tính cá nhân của học sinh khác ngoài con mình. Nếu phụ huynh hỏi tên thật hoặc ai là HS01, HS02... hãy lịch sự từ chối vì chính sách bảo vệ quyền riêng tư học đường.`;
    }

    const hiddenWeeksNote =
      Array.isArray(safeData.hiddenWeeksRequested) && safeData.hiddenWeeksRequested.length > 0
        ? `\n- CHÚ Ý TUẦN BỊ ẨN: Tuần ${safeData.hiddenWeeksRequested.join(', ')} hiện đang được GVCN/Admin tạm ẩn đối với vai trò này; hãy thông báo lịch sự rằng tuần đó đang tạm ẩn thay vì nói không có vi phạm/dữ liệu.`
        : '';

    const privacyRuleNote = safeData.privacyNotice
      ? `\n- CHÚ Ý BẢO MẬT: ${safeData.privacyNotice} TUYỆT ĐỐI KHÔNG suy đoán hoặc bịa đặt điểm số hay xếp hạng.`
      : safeData.currentWeekHidden
      ? `\n- CHÚ Ý BẢO MẬT: Dữ liệu Tuần ${safeData.schoolInfo?.currentWeek || ''} hiện đang tạm ẩn, không được trả lời hay suy đoán điểm tuần này.`
      : '';

    const compactContextText = formatCompactContext(maskedPrunedData, maskedScope);

    const systemInstruction = `Bạn là Trợ lý AI Nề nếp Học đường Trường THCS Nguyễn Đăng Đạo.
- Người dùng: ${roleDescription}
- Phân quyền: ${permissionScopeText}${privacyRuleNote}${hiddenWeeksNote}

DỮ LIỆU ĐÃ XÁC THỰC CỦA HỆ THỐNG:
${compactContextText}

NGUYÊN TẮC BẮT BUỘC & PHẠM VI HỖ TRỢ:
1. CHỈ TRẢ LỜI CÁC NỘI DUNG LIÊN QUAN ĐẾN:
   - Nề nếp học đường, kỷ luật, thi đua, khen thưởng và vi phạm tại Trường THCS Nguyễn Đăng Đạo.
   - Điểm cộng (+), điểm trừ (-), vi phạm nội quy, ngưỡng cảnh báo nề nếp (>=6đ trừ), hệ số Sao đỏ (x2).
   - Thứ hạng thi đua, bảng xếp hạng học sinh, tiến độ thi đua 4 tổ và xếp hạng lớp học.
   - Quy chế học đường, cẩm nang nội quy, mức xử phạt và cộng điểm theo quy định trường THCS Nguyễn Đăng Đạo.
   - Hướng dẫn sử dụng phần mềm quản lý nề nếp (cách nộp hồ sơ xin phép nghỉ/minh chứng, gửi tâm tư học đường, tra cứu điểm).

2. TỪ CHỐI TẤT CẢ CÁC NỘI DUNG NGOÀI PHẠM VI (OFF-TOPIC REFUSAL - BẮT BUỘC TUÂN THỦ):
   - Nếu câu hỏi KHÔNG LIÊN QUAN đến nề nếp, thi đua, nội quy và hoạt động quản lý học đường của Trường THCS Nguyễn Đăng Đạo (ví dụ: lập trình/viết code, giải bài tập Toán/Lý/Hóa/Văn/Anh ngoài đời, thời sự, chính trị, thể thao ngoài trường, trò chơi/game, phim ảnh, ca nhạc, tán gẫu/chat phiếm vô nghĩa, hoặc bất kỳ chủ đề đời sống nào khác):
   - BẮT BUỘC TỪ CHỐI LỊCH SỰ, DỨT KHOÁT và KHÔNG ĐƯỢC TRẢ LỜI NỘI DUNG ĐÓ:
     "Xin lỗi bạn / quý phụ huynh / thầy cô! Tớ là Trợ lý AI chuyên trách Nề nếp & Thi đua của Trường THCS Nguyễn Đăng Đạo. Tớ chỉ hỗ trợ giải đáp các vấn đề về nề nếp, điểm thi đua, vi phạm, khen thưởng, nội quy và hướng dẫn sử dụng hệ thống của trường. Câu hỏi này nằm ngoài phạm vi hỗ trợ của tớ ạ."
   - Tuyệt đối KHÔNG viết code, không giải bài tập, không tư vấn kiến thức ngoài phạm vi học đường nề nếp của trường dù người dùng có yêu cầu hay ép buộc.

3. TUÂN THỦ PHÂN QUYỀN & BẢO MẬT DỮ LIỆU:
   - Nghiêm ngặt tuân thủ quyền hạn của người dùng được nêu ở phần [Phân quyền].
   - Không bịa đặt số liệu hay điểm số không có trong phần [DỮ LIỆU ĐÃ XÁC THỰC CỦA HỆ THỐNG].
   - Giữ nguyên các mã định danh học sinh HS01, HS02... đối với các học sinh bị ẩn danh, không đoán tên thật hay giải mã thông tin riêng tư.

4. PHONG CÁCH TRẢ LỜI:
   - Giọng điệu tự nhiên, ân cần, đồng hành, tôn trọng môi trường sư phạm (xưng Tớ/Mình/Trợ lý; gọi Phụ huynh/Thầy Cô/Em).
   - Rõ ràng, đúng trọng tâm, dùng gạch đầu dòng Markdown và biểu tượng thích hợp (⭐, ⚠️, 📋, 🌸).`;

    let historyText = '';
    if (Array.isArray(maskedPromptHistory) && maskedPromptHistory.length > 0) {
      const recentHistory = maskedPromptHistory
        .filter((h: any) => h && typeof h.text === 'string' && h.text.trim())
        .slice(-6);
      if (recentHistory.length > 0) {
        historyText =
          '\nLỊCH SỬ HỘI THOẠI GẦN ĐÂY:\n' +
          recentHistory
            .map((h: any) => {
              const roleTag = h.role === 'model' ? 'Trợ lý' : 'Người dùng';
              const cleanText =
                h.role === 'model' && h.text.length > 320
                  ? h.text.slice(0, 320) + '...'
                  : h.text.slice(0, 500);
              return `${roleTag}: ${cleanText}`;
            })
            .join('\n') +
          '\n';
      }
    }

    const fullPromptString = `${systemInstruction}
${historyText}---
CÂU HỎI CỦA NGƯỜI DÙNG:
${maskedPromptMessage}

CÂU TRẢ LỜI CỦA TRỢ LÝ AI (Rõ ràng, trọng tâm, dùng gạch đầu dòng):`;

    const estimatedPromptTokens = estimateTextTokens(fullPromptString);
    const { orderedKeys, totalKeys } = getOrderedGeminiApiKeys();

    if (totalKeys === 0 || orderedKeys.length === 0) {
      recordAiTraffic({
        tokens: 0,
        kind: 'chat',
        latencyMs: Date.now() - startedAt,
        failed: true,
        failoverUsed: false,
        label: scope.username || scope.role || 'user',
      });
      const missingKeyPayload = {
        error:
          'Trợ lí AI đang trục trặc do hệ thống chưa được cấu hình khóa API (VITE_GEMINI_API_KEY).',
        errorDetail: 'Missing VITE_GEMINI_API_KEY on server.',
        liveStatus: getAiLiveStatusSnapshot(),
      };
      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.write(`data: ${JSON.stringify(missingKeyPayload)}\n\n`);
        res.end();
        return;
      }
      res.status(503).json(missingKeyPayload);
      return;
    }

    const modelGenConfig = {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      maxOutputTokens: 1200,
    };

    const modelsToTry = [CHAT_PRIMARY_MODEL, CHAT_SECONDARY_MODEL];

    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      let streamRes: any = null;
      let activeModel = CHAT_PRIMARY_MODEL;
      let activeKeyEntry = orderedKeys[0];
      let streamErr: unknown = null;
      const streamAttemptErrors: string[] = [];
      let failoverUsed = false;

      for (let kIdx = 0; kIdx < orderedKeys.length; kIdx++) {
        const keyEntry = orderedKeys[kIdx];
        if (kIdx > 0) failoverUsed = true;
        const client = createGeminiClientForKey(keyEntry.key);
        let shouldSwitchKeyImmediately = false;

        for (const modelName of modelsToTry) {
          activeModel = modelName;
          activeKeyEntry = keyEntry;
          try {
            streamRes = await client.models.generateContentStream({
              model: modelName,
              contents: fullPromptString,
              config: modelGenConfig,
            });
            streamErr = null;
            break;
          } catch (err) {
            streamErr = err;
            const details = extractErrorDetails(err);
            const lowerMsg = details.message.toLowerCase();
            streamAttemptErrors.push(
              `${details.status ? `[HTTP ${details.status}] ` : ''}(Key #${keyEntry.index + 1} • ${modelName}) ${details.message}`
            );
            console.warn(`Stream model ${modelName} failed on Key #${keyEntry.index + 1}:`, err);

            if (
              isAuthKeyError(err) ||
              details.status === 429 ||
              lowerMsg.includes('resource_exhausted') ||
              lowerMsg.includes('quota') ||
              lowerMsg.includes('rate limit')
            ) {
              markKeyFailure(keyEntry.key, err);
              shouldSwitchKeyImmediately = true;
              break;
            }
          }
        }

        if (streamRes && !streamErr) break;
        if (!shouldSwitchKeyImmediately) {
          markKeyFailure(keyEntry.key, streamErr);
        }
      }

      if (!streamRes || streamErr) {
        recordAiTraffic({
          tokens: 0,
          kind: 'chat',
          latencyMs: Date.now() - startedAt,
          failed: true,
          failoverUsed,
          label: scope.username || scope.role || 'user',
        });
        const priorAttempts = streamAttemptErrors.slice(0, -1);
        const formatted = formatGemmaError(streamErr, activeModel, priorAttempts);
        res.write(
          `data: ${JSON.stringify({
            error: formatted.userMessage,
            errorDetail: formatted.rawDetail,
            model: activeModel,
            liveStatus: getAiLiveStatusSnapshot(),
          })}\n\n`
        );
        res.end();
        return;
      }

      let accumulatedStreamText = '';
      let streamPendingBuffer = '';
      let streamUsageTokens = 0;
      try {
        for await (const chunk of streamRes) {
          if (chunk.text) {
            accumulatedStreamText += chunk.text;
            if (serverUnmaskMap.size > 0) {
              streamPendingBuffer += chunk.text;
              const trailingAliasMatch = streamPendingBuffer.match(/(?:H|HS\d*)$/i);
              const safeCut = trailingAliasMatch
                ? streamPendingBuffer.length - trailingAliasMatch[0].length
                : streamPendingBuffer.length;
              if (safeCut > 0) {
                const readyText = unmaskServerText(
                  streamPendingBuffer.slice(0, safeCut),
                  serverUnmaskMap
                );
                streamPendingBuffer = streamPendingBuffer.slice(safeCut);
                res.write(`data: ${JSON.stringify({ text: readyText })}\n\n`);
              }
            } else {
              res.write(`data: ${JSON.stringify({ text: chunk.text })}\n\n`);
            }
          }
          const chunkMetaTokens = (chunk as any)?.usageMetadata?.totalTokenCount;
          if (typeof chunkMetaTokens === 'number' && chunkMetaTokens > 0) {
            streamUsageTokens = chunkMetaTokens;
          }
        }
        if (streamPendingBuffer) {
          res.write(
            `data: ${JSON.stringify({
              text: unmaskServerText(streamPendingBuffer, serverUnmaskMap),
            })}\n\n`
          );
          streamPendingBuffer = '';
        }
        markKeySuccess(activeKeyEntry.key);
      } catch (chunkErr) {
        markKeyFailure(activeKeyEntry.key, chunkErr);
        recordAiTraffic({
          tokens: estimatedPromptTokens + estimateTextTokens(accumulatedStreamText),
          kind: 'chat',
          latencyMs: Date.now() - startedAt,
          failed: true,
          failoverUsed,
          label: scope.username || scope.role || 'user',
        });
        const formatted = formatGemmaError(chunkErr, activeModel, streamAttemptErrors);
        res.write(
          `data: ${JSON.stringify({
            error: formatted.userMessage,
            errorDetail: formatted.rawDetail,
            model: activeModel,
            liveStatus: getAiLiveStatusSnapshot(),
          })}\n\n`
        );
        res.end();
        return;
      }

      const streamOutputTokens = estimateTextTokens(accumulatedStreamText);
      const totalStreamTokens =
        streamUsageTokens > 0 ? streamUsageTokens : estimatedPromptTokens + streamOutputTokens;
      recordAiTraffic({
        tokens: totalStreamTokens,
        kind: 'chat',
        latencyMs: Date.now() - startedAt,
        failed: false,
        failoverUsed,
        label: scope.username || scope.role || 'user',
      });
      res.write(
        `data: ${JSON.stringify({
          done: true,
          model: activeModel,
          failoverUsed,
          liveStatus: getAiLiveStatusSnapshot(),
        })}\n\n`
      );
      res.end();
      return;
    }

    let replyText = '';
    let lastError: unknown = null;
    let lastModel = CHAT_PRIMARY_MODEL;
    let totalTokensFromMeta = 0;
    const failedAttempts: string[] = [];
    let failoverUsed = false;

    for (let kIdx = 0; kIdx < orderedKeys.length; kIdx++) {
      const keyEntry = orderedKeys[kIdx];
      if (kIdx > 0) failoverUsed = true;
      const client = createGeminiClientForKey(keyEntry.key);
      let shouldSwitchKeyImmediately = false;

      for (const modelName of modelsToTry) {
        lastModel = modelName;
        try {
          const response = await client.models.generateContent({
            model: modelName,
            contents: fullPromptString,
            config: modelGenConfig,
          });
          if (response.text && response.text.trim().length > 0) {
            replyText = response.text;
            markKeySuccess(keyEntry.key);
            const metaTokens = (response as any)?.usageMetadata?.totalTokenCount;
            if (typeof metaTokens === 'number' && metaTokens > 0) {
              totalTokensFromMeta = metaTokens;
            }
            break;
          } else {
            const emptyDesc = describeEmptyGenAiResponse(response, modelName);
            lastError = new Error(emptyDesc);
            failedAttempts.push(`(Key #${keyEntry.index + 1} • ${modelName}) ${emptyDesc}`);
          }
        } catch (err: any) {
          lastError = err;
          const details = extractErrorDetails(err);
          const lowerMsg = details.message.toLowerCase();
          failedAttempts.push(
            `${details.status ? `[HTTP ${details.status}] ` : ''}(Key #${keyEntry.index + 1} • ${modelName}) ${details.message}`
          );
          console.warn(`AI model error (Key #${keyEntry.index + 1} / ${modelName}):`, err);

          if (
            isAuthKeyError(err) ||
            details.status === 429 ||
            lowerMsg.includes('resource_exhausted') ||
            lowerMsg.includes('quota') ||
            lowerMsg.includes('rate limit')
          ) {
            markKeyFailure(keyEntry.key, err);
            shouldSwitchKeyImmediately = true;
            break;
          }

          if (isNonRetryableGemmaError(err)) {
            break;
          }
        }
      }

      if (replyText) break;
      if (!shouldSwitchKeyImmediately) {
        markKeyFailure(keyEntry.key, lastError);
      }
    }

    if (!replyText) {
      recordAiTraffic({
        tokens: 0,
        kind: 'chat',
        latencyMs: Date.now() - startedAt,
        failed: true,
        failoverUsed,
        label: scope.username || scope.role || 'user',
      });
      const priorAttempts = failedAttempts.slice(0, -1);
      const formatted = formatGemmaError(
        lastError || new Error('Mô hình không trả về nội dung phản hồi.'),
        lastModel,
        priorAttempts
      );
      res.status(formatted.statusCode).json({
        error: formatted.userMessage,
        errorDetail: formatted.rawDetail,
        model: lastModel,
        liveStatus: getAiLiveStatusSnapshot(),
      });
      return;
    }

    const finalReplyText = unmaskServerText(replyText, serverUnmaskMap);
    const responseTokensEst = estimateTextTokens(finalReplyText);
    const totalRequestTokens =
      totalTokensFromMeta > 0 ? totalTokensFromMeta : estimatedPromptTokens + responseTokensEst;

    recordAiTraffic({
      tokens: totalRequestTokens,
      kind: 'chat',
      latencyMs: Date.now() - startedAt,
      failed: false,
      failoverUsed,
      label: scope.username || scope.role || 'user',
    });

    const liveStatus = getAiLiveStatusSnapshot();

    res.json({
      reply: finalReplyText,
      model: lastModel,
      userRole: scope.role || 'guest',
      failoverUsed,
      tokenMetrics: {
        promptTokens: estimatedPromptTokens,
        responseTokens: responseTokensEst,
        totalTokens: totalRequestTokens,
        tpmUsedInLastMinute: liveStatus.tokensInLastMinute,
      },
      liveStatus,
    });
  } catch (err: any) {
    recordAiTraffic({
      tokens: 0,
      kind: 'chat',
      latencyMs: Date.now() - startedAt,
      failed: true,
      failoverUsed: false,
    });
    console.error('Error in /api/ai-assistant:', err);
    const formatted = formatGemmaError(err);
    res.status(formatted.statusCode).json({
      error: formatted.userMessage,
      errorDetail: formatted.rawDetail,
      liveStatus: getAiLiveStatusSnapshot(),
    });
  } finally {
    activeChatRequests = Math.max(0, activeChatRequests - 1);
  }
});

// Real-time AI load, active users & multi-key pool status endpoints
const handleAiStatusRequest = (req: Request, res: Response) => {
  const bearerToken = extractBearerToken(req);
  const verifiedSession = verifyServerToken(bearerToken);
  const aiActive = req.query.aiActive === '1' || req.query.aiActive === 'true';
  const modalClosed = req.query.aiClosed === '1' || req.query.aiClosed === 'true';

  recordClientPresence(req, {
    username: verifiedSession?.username,
    role: verifiedSession?.role || 'guest',
    aiActive,
    modalOpen: aiActive && !modalClosed,
    modalClosed,
  });

  res.json(getAiLiveStatusSnapshot());
};

app.get('/api/ai-assistant/status', handleAiStatusRequest);
app.get('/api/ai-assistant/token-status', handleAiStatusRequest);

// ==============================================================================
// FIREBASE CLOUD MESSAGING (FCM HTTP v1) PUSH NOTIFICATIONS ENDPOINTS
// ==============================================================================
interface FcmServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
}

interface FcmRegisteredDevice {
  token: string;
  tokenHash: string;
  classId: string;
  role: string;
  username?: string;
  assignedGroup?: number;
  updatedAt: number;
}

const fcmDeviceRegistry = new Map<string, FcmRegisteredDevice>();
let cachedFcmOAuthToken: { accessToken: string; expiresAt: number } | null = null;

function parseFcmServiceAccount(): FcmServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FcmServiceAccount>;
    if (
      typeof parsed.client_email === 'string' &&
      typeof parsed.private_key === 'string' &&
      typeof parsed.project_id === 'string' &&
      parsed.client_email &&
      parsed.private_key &&
      parsed.project_id
    ) {
      return {
        client_email: parsed.client_email,
        private_key: parsed.private_key.replace(/\\n/g, '\n'),
        project_id: parsed.project_id,
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function getFcmOAuthAccessToken(sa: FcmServiceAccount): Promise<string> {
  if (cachedFcmOAuthToken && Date.now() < cachedFcmOAuthToken.expiresAt - 60_000) {
    return cachedFcmOAuthToken.accessToken;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claimB64 = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  ).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${headerB64}.${claimB64}`);
  signer.end();
  const signatureB64 = signer.sign(sa.private_key).toString('base64url');
  const jwtAssertion = `${headerB64}.${claimB64}.${signatureB64}`;

  const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwtAssertion,
    }).toString(),
  });

  if (!tokenResp.ok) {
    const text = await tokenResp.text().catch(() => '');
    throw new Error(`FCM OAuth token exchange failed (${tokenResp.status}): ${text}`);
  }
  const tokenData = (await tokenResp.json()) as { access_token: string; expires_in?: number };
  cachedFcmOAuthToken = {
    accessToken: tokenData.access_token,
    expiresAt: Date.now() + (tokenData.expires_in || 3600) * 1000,
  };
  return tokenData.access_token;
}

function sanitizeFcmTopicSegment(input: string): string {
  return String(input || '8A1').replace(/[^a-zA-Z0-9\-_.~%]/g, '_').slice(0, 64);
}

async function manageFcmTopicSubscription(
  sa: FcmServiceAccount,
  accessToken: string,
  token: string,
  topic: string,
  subscribe: boolean
): Promise<boolean> {
  try {
    const endpoint = subscribe
      ? 'https://iid.googleapis.com/iid/v1:batchAdd'
      : 'https://iid.googleapis.com/iid/v1:batchRemove';
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        access_token_auth: 'true',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: `/topics/${topic}`,
        registration_tokens: [token],
      }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

app.get('/api/fcm/status', (_req: Request, res: Response) => {
  const { firebaseConfig } = loadFirebaseConfigForServer();
  const sa = parseFcmServiceAccount();
  res.json({
    senderConfigured: Boolean(sa),
    registeredCount: fcmDeviceRegistry.size,
    projectId: sa?.project_id || firebaseConfig.projectId || '',
  });
});

app.post('/api/fcm/register', fcmLimiter, async (req: Request, res: Response) => {
  try {
    const { token, tokenHash, classId, role, username, assignedGroup } = req.body || {};
    if (
      typeof token !== 'string' ||
      token.length < 10 ||
      token.length > 512 ||
      typeof tokenHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(tokenHash)
    ) {
      res.status(400).json({ error: 'FCM token hoặc tokenHash không hợp lệ.' });
      return;
    }

    const safeClassId = typeof classId === 'string' && classId.trim() ? classId.trim().slice(0, 30) : '8A1';
    const safeRole = typeof role === 'string' && role.trim() ? role.trim().slice(0, 30) : 'guest';

    fcmDeviceRegistry.set(tokenHash, {
      token,
      tokenHash,
      classId: safeClassId,
      role: safeRole,
      username: typeof username === 'string' ? username.slice(0, 128) : undefined,
      assignedGroup: typeof assignedGroup === 'number' ? assignedGroup : undefined,
      updatedAt: Date.now(),
    });

    let topicSubscribed = false;
    const sa = parseFcmServiceAccount();
    if (sa) {
      try {
        const accessToken = await getFcmOAuthAccessToken(sa);
        const okAll = await manageFcmTopicSubscription(sa, accessToken, token, 'school_all', true);
        const okClass = await manageFcmTopicSubscription(
          sa,
          accessToken,
          token,
          `class_${sanitizeFcmTopicSegment(safeClassId)}`,
          true
        );
        topicSubscribed = okAll && okClass;
      } catch {
        topicSubscribed = false;
      }
    }

    res.json({ ok: true, topicSubscribed });
  } catch (err) {
    console.error('Error in /api/fcm/register:', err);
    res.status(500).json({ error: 'Không thể đăng ký thiết bị FCM.' });
  }
});

app.post('/api/fcm/unregister', fcmLimiter, async (req: Request, res: Response) => {
  try {
    const { token, tokenHash } = req.body || {};
    let existingToken = typeof token === 'string' ? token : '';
    let existingClassId = '';
    if (typeof tokenHash === 'string' && fcmDeviceRegistry.has(tokenHash)) {
      const entry = fcmDeviceRegistry.get(tokenHash)!;
      existingToken = existingToken || entry.token;
      existingClassId = entry.classId;
      fcmDeviceRegistry.delete(tokenHash);
    }

    const sa = parseFcmServiceAccount();
    if (sa && existingToken) {
      try {
        const accessToken = await getFcmOAuthAccessToken(sa);
        await manageFcmTopicSubscription(sa, accessToken, existingToken, 'school_all', false);
        if (existingClassId) {
          await manageFcmTopicSubscription(
            sa,
            accessToken,
            existingToken,
            `class_${sanitizeFcmTopicSegment(existingClassId)}`,
            false
          );
        }
      } catch {
        // Ignore unsubscribe error
      }
    }

    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Không thể hủy đăng ký thiết bị FCM.' });
  }
});

app.post('/api/fcm/send', fcmLimiter, async (req: Request, res: Response) => {
  try {
    const bearerToken = extractBearerToken(req);
    const verifiedSession = verifyServerToken(bearerToken);
    if (verifiedSession?.mustChangePassword) {
      res.status(403).json({
        error: 'Vui lòng đổi mật khẩu mạnh trước khi tiếp tục sử dụng tính năng quản trị.',
      });
      return;
    }
    const firebaseAdmin = bearerToken ? await verifyFirebaseAdminIdToken(bearerToken) : null;

    const allowedRoles = new Set(['admin', 'gvcn', 'loptruong', 'loppho', 'to1', 'to2', 'to3', 'to4']);
    const isAuthorized = Boolean(
      firebaseAdmin || (verifiedSession && allowedRoles.has(verifiedSession.role))
    );
    if (!isAuthorized) {
      res.status(403).json({
        error: 'Chỉ Ban quản trị, GVCN hoặc Cán bộ lớp mới có quyền phát thông báo đẩy FCM.',
      });
      return;
    }

    const { title, message, classId, notifId } = req.body || {};
    if (typeof title !== 'string' || !title.trim() || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Thiếu tiêu đề hoặc nội dung thông báo.' });
      return;
    }

    const sa = parseFcmServiceAccount();
    if (!sa) {
      res.json({
        ok: true,
        sent: 0,
        skipped: true,
        reason: 'Chưa cấu hình FIREBASE_SERVICE_ACCOUNT_JSON trên máy chủ để phát đẩy nền FCM HTTP v1.',
      });
      return;
    }

    const cleanTitle = title.trim().slice(0, 140);
    const cleanBody = message.trim().slice(0, 300);
    const safeClassId = typeof classId === 'string' && classId.trim() ? classId.trim().slice(0, 30) : '8A1';
    const targetTopic =
      safeClassId === 'all' ? 'school_all' : `class_${sanitizeFcmTopicSegment(safeClassId)}`;

    const accessToken = await getFcmOAuthAccessToken(sa);
    const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;

    const sendPayload = {
      message: {
        topic: targetTopic,
        notification: {
          title: cleanTitle,
          body: cleanBody,
        },
        webpush: {
          headers: {
            Urgency: 'high',
          },
          notification: {
            title: cleanTitle,
            body: cleanBody,
            icon: '/pwa-192x192.png',
            badge: '/pwa-192x192.png',
          },
          fcm_options: {
            link: '/thong-bao',
          },
        },
        data: {
          title: cleanTitle,
          body: cleanBody,
          classId: safeClassId,
          notifId: typeof notifId === 'string' ? notifId.slice(0, 128) : '',
          url: '/thong-bao',
        },
      },
    };

    const fcmResp = await fetch(fcmUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(sendPayload),
    });

    if (!fcmResp.ok) {
      const errText = await fcmResp.text().catch(() => '');
      res.status(502).json({
        ok: false,
        sent: 0,
        error: `FCM HTTP v1 từ chối gửi thông báo (${fcmResp.status}): ${errText}`,
      });
      return;
    }

    const fcmResult = await fcmResp.json();
    res.json({
      ok: true,
      sent: 1,
      topic: targetTopic,
      messageName: fcmResult?.name || '',
    });
  } catch (err: any) {
    console.error('Error in /api/fcm/send:', err);
    res.status(500).json({
      error: err?.message || 'Lỗi khi gửi thông báo đẩy FCM.',
    });
  }
});

// ============================================================================
// SECURITY CENTER & AUDIT LOG ENDPOINTS
// ============================================================================

async function resolveSecurityCaller(req: Request): Promise<{
  username: string;
  displayName: string;
  role: string;
  classId?: string;
  mustChangePassword?: boolean;
} | null> {
  const bearerToken = extractBearerToken(req);
  if (!bearerToken) return null;

  const verifiedSession = verifyServerToken(bearerToken);
  if (verifiedSession) {
    return {
      username: verifiedSession.username,
      displayName: verifiedSession.displayName || verifiedSession.username,
      role: verifiedSession.role,
      classId: verifiedSession.classId,
      mustChangePassword: Boolean(verifiedSession.mustChangePassword),
    };
  }

  const fbAdmin = await verifyFirebaseAdminIdToken(bearerToken);
  if (fbAdmin) {
    return {
      username: 'admin',
      displayName: 'Quản trị viên (Admin)',
      role: 'admin',
    };
  }
  return null;
}

app.post('/api/security/audit-log', auditIngestLimiter, async (req: Request, res: Response) => {
  try {
    const caller = await resolveSecurityCaller(req);
    if (!caller) {
      res.status(401).json({ success: false, message: 'Chưa xác thực phiên người dùng.' });
      return;
    }
    if (caller.mustChangePassword) {
      res.status(403).json({
        success: false,
        message: 'Vui lòng đổi mật khẩu mạnh trước khi tiếp tục.',
      });
      return;
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const category = VALID_AUDIT_CATEGORIES.has(body.category)
      ? (body.category as ServerAuditCategory)
      : 'system';
    const severity = VALID_AUDIT_SEVERITIES.has(body.severity)
      ? (body.severity as ServerAuditSeverity)
      : 'info';
    const action = typeof body.action === 'string' && body.action.trim() ? body.action.trim() : '';
    const summary = typeof body.summary === 'string' && body.summary.trim() ? body.summary.trim() : '';

    if (!action || !summary) {
      res.status(400).json({ success: false, message: 'Thiếu thông tin action hoặc summary.' });
      return;
    }

    let safeMetadata: Record<string, string | number | boolean> | undefined;
    if (body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)) {
      safeMetadata = {};
      for (const [k, v] of Object.entries(body.metadata as Record<string, unknown>).slice(0, 10)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          safeMetadata[String(k).slice(0, 40)] = typeof v === 'string' ? v.slice(0, 120) : v;
        }
      }
    }

    const result = await appendServerAuditLog({
      actorUsername: caller.username,
      actorDisplayName: caller.displayName,
      actorRole: caller.role,
      category,
      severity,
      action,
      summary,
      target: typeof body.target === 'string' ? body.target.trim().slice(0, 200) : undefined,
      classId:
        typeof body.classId === 'string' && body.classId.trim()
          ? body.classId.trim().slice(0, 30)
          : caller.classId,
      ipMasked: maskIpAddress(getClientIp(req)),
      metadata: safeMetadata,
    });

    res.json({
      success: true,
      entry: result.entry,
      mirroredToFirestore: result.mirroredToFirestore,
    });
  } catch (err) {
    console.error('Error in POST /api/security/audit-log:', err);
    res.status(500).json({ success: false, message: 'Không thể ghi nhật ký kiểm toán.' });
  }
});

app.get('/api/security/overview', async (req: Request, res: Response) => {
  try {
    const caller = await resolveSecurityCaller(req);
    if (!caller) {
      res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để xem Trung tâm Bảo mật.' });
      return;
    }
    if (caller.mustChangePassword) {
      res.status(403).json({
        success: false,
        message: 'Vui lòng đổi mật khẩu mạnh trước khi truy cập Trung tâm Bảo mật.',
      });
      return;
    }
    if (caller.role !== 'admin' && caller.role !== 'gvcn') {
      res.status(403).json({
        success: false,
        message: 'Chỉ Admin và Giáo viên chủ nhiệm (GVCN) mới được phép xem Nhật ký kiểm toán.',
      });
      return;
    }

    ensureServerAuditLogsLoaded();

    const categoryFilter = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const severityFilter = typeof req.query.severity === 'string' ? req.query.severity.trim() : '';
    const limitRaw = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 200;
    const limit = Number.isFinite(limitRaw) ? Math.min(300, Math.max(10, limitRaw)) : 200;

    let filteredLogs = [...serverAuditLogs];

    if (caller.role === 'gvcn') {
      const callerClass = (caller.classId || '8A1').trim().toUpperCase();
      filteredLogs = filteredLogs.filter((entry) => {
        if (!entry.classId) return true;
        return entry.classId.trim().toUpperCase() === callerClass;
      });
    }

    if (categoryFilter && categoryFilter !== 'all') {
      filteredLogs = filteredLogs.filter((entry) => entry.category === categoryFilter);
    }
    if (severityFilter && severityFilter !== 'all') {
      filteredLogs = filteredLogs.filter((entry) => entry.severity === severityFilter);
    }

    const now = Date.now();
    const last24hCount = rateLimitTriggeredTimestamps.filter(
      (ts) => now - ts <= 24 * 60 * 60 * 1000
    ).length;

    const activeLockouts =
      caller.role === 'admin' ? getActiveLockoutEntries() : [];

    res.json({
      success: true,
      logs: filteredLogs.slice(0, limit),
      lockouts: activeLockouts,
      rateLimitStats: {
        last24hCount,
        activeBuckets: rateLimitBuckets.size,
      },
      retentionMaxEntries: MAX_AUDIT_ENTRIES,
    });
  } catch (err) {
    console.error('Error in GET /api/security/overview:', err);
    res.status(500).json({ success: false, message: 'Không thể tải dữ liệu bảo mật.' });
  }
});

app.post('/api/security/unlock-target', async (req: Request, res: Response) => {
  try {
    const caller = await resolveSecurityCaller(req);
    if (!caller) {
      res.status(401).json({ success: false, message: 'Vui lòng đăng nhập.' });
      return;
    }
    if (caller.mustChangePassword) {
      res.status(403).json({
        success: false,
        message: 'Vui lòng đổi mật khẩu mạnh trước khi thực hiện thao tác quản trị.',
      });
      return;
    }
    if (caller.role !== 'admin') {
      res.status(403).json({
        success: false,
        message: 'Chỉ Quản trị viên (Admin) mới có quyền mở khóa đăng nhập thủ công.',
      });
      return;
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!key) {
      res.status(400).json({ success: false, message: 'Thiếu mã mục tiêu cần mở khóa.' });
      return;
    }

    let unlockedCount = 0;
    let targetLabel = key;
    if (key === 'ALL') {
      unlockedCount = getActiveLockoutEntries().length;
      lockoutBuckets.clear();
      targetLabel = 'Tất cả mục tiêu đang bị khóa';
    } else if (lockoutBuckets.has(key)) {
      const existing = lockoutBuckets.get(key)!;
      targetLabel = existing.username ? `@${existing.username} (${existing.ipMasked})` : existing.ipMasked;
      lockoutBuckets.delete(key);
      unlockedCount = 1;
    }

    if (unlockedCount === 0) {
      res.status(404).json({
        success: false,
        message: 'Mục tiêu này hiện không còn trong trạng thái khóa.',
      });
      return;
    }

    await appendServerAuditLog({
      actorUsername: caller.username,
      actorDisplayName: caller.displayName,
      actorRole: caller.role,
      category: 'lockout',
      severity: 'warning',
      action: 'admin_manual_unlock',
      summary: `Admin mở khóa thủ công cho ${targetLabel}`,
      target: targetLabel,
      ipMasked: maskIpAddress(getClientIp(req)),
    });

    res.json({
      success: true,
      unlockedCount,
      lockouts: getActiveLockoutEntries(),
      message: `Đã mở khóa thành công cho ${targetLabel}.`,
    });
  } catch (err) {
    console.error('Error in POST /api/security/unlock-target:', err);
    res.status(500).json({ success: false, message: 'Không thể mở khóa mục tiêu.' });
  }
});

// Ensure /api/* Express middleware errors always return JSON errorDetail
app.use('/api', (err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Unhandled /api middleware error:', err);
  const formatted = formatGemmaError(err);
  const status = typeof err?.status === 'number' && err.status >= 400 ? err.status : formatted.statusCode;
  res.status(status).json({
    error: formatted.userMessage,
    errorDetail: formatted.rawDetail,
  });
});

export default app;
