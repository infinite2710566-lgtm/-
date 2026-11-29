import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const SHEETS_BASE_URL = 'https://sheets.googleapis.com/v4/spreadsheets';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const USERS_HEADERS = [
  'username',
  'passwordHash',
  'displayName',
  'role',
  'status',
  'createdAt',
];

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const revokedTokens = new Map<string, number>();

interface AppSessionPayload {
  username: string;
  displayName: string;
  role: string;
  studentId: string;
  spreadsheetId: string;
  exp: number;
}

const STUDENT_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SPREADSHEET_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;
const USERNAME_RE = /^[A-Za-z0-9._@-]{2,64}$/;
const FORMULA_PREFIX_RE = /^[=+\-@]/;

function sanitizeFormulaCell(value: string): string {
  const trimmed = value.trim();
  return FORMULA_PREFIX_RE.test(trimmed) ? `'${trimmed}` : trimmed;
}

function escapeSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

function getUsersTabName(studentId: string): string {
  return `${studentId}_users`;
}

function validateStudentId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return STUDENT_ID_RE.test(trimmed) ? trimmed : null;
}

function validateSpreadsheetId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{10,120})/);
  const candidate = urlMatch ? urlMatch[1] : trimmed;
  return SPREADSHEET_ID_RE.test(candidate) ? candidate : null;
}

function getGoogleTokenFromRequest(req: Request): string | null {
  const header = req.header('X-Google-Access-Token');
  if (!header || typeof header !== 'string' || header.trim().length < 10) {
    return null;
  }
  return header.trim();
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password: string, storedValue: string): boolean {
  const stored = storedValue.trim();
  if (!stored) return false;

  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hashHex] = parts;
    if (!salt || !hashHex) return false;
    try {
      const expected = Buffer.from(hashHex, 'hex');
      const actual = crypto.scryptSync(password, salt, expected.length);
      return (
        expected.length === actual.length &&
        crypto.timingSafeEqual(expected, actual)
      );
    } catch {
      return false;
    }
  }

  // Constant-time comparison for legacy plaintext entries manually typed in Google Sheets
  const actualDigest = crypto.createHash('sha256').update(password).digest();
  const expectedDigest = crypto.createHash('sha256').update(stored).digest();
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

function signSessionToken(payload: AppSessionPayload): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url'
  );
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

function verifySessionToken(token: string): AppSessionPayload | null {
  const now = Date.now();
  // Prune expired revocations opportunistically
  for (const [revoked, expiry] of revokedTokens.entries()) {
    if (expiry <= now) revokedTokens.delete(revoked);
  }
  if (revokedTokens.has(token)) return null;

  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, sig] = parts;
  if (!encodedPayload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    ) as AppSessionPayload;
    if (!decoded || typeof decoded.exp !== 'number' || decoded.exp <= now) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

interface SheetsMetadataResponse {
  spreadsheetId: string;
  spreadsheetUrl: string;
  properties?: { title?: string };
  sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
}

async function callSheetsApi<T>(
  url: string,
  googleToken: string,
  init?: RequestInit
): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string }> {
  let response: globalThis.Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${googleToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    return {
      ok: false,
      status: 503,
      message: '無法連線至 Google Sheets API，請確認網路連線。',
    };
  }

  if (!response.ok) {
    let apiMessage = '';
    try {
      const errBody = (await response.json()) as {
        error?: { message?: string };
      };
      apiMessage = errBody?.error?.message ?? '';
    } catch {
      // ignore parse failure
    }
    if (response.status === 401) {
      return {
        ok: false,
        status: 401,
        message: 'Google 存取授權已過期，請重新登入 Google 帳號。',
      };
    }
    if (response.status === 403) {
      return {
        ok: false,
        status: 403,
        message: '目前 Google 帳號沒有權限存取此試算表。',
      };
    }
    if (response.status === 404) {
      return {
        ok: false,
        status: 404,
        message: '找不到指定的 Google 試算表，請確認試算表 ID 是否正確。',
      };
    }
    return {
      ok: false,
      status: response.status,
      message: apiMessage || `Google Sheets API 錯誤（HTTP ${response.status}）`,
    };
  }

  const data = (await response.json()) as T;
  return { ok: true, data };
}

interface ParsedUserRow {
  username: string;
  passwordValue: string;
  displayName: string;
  role: string;
  status: string;
}

function parseUsersSheetRows(rawRows: string[][]): ParsedUserRow[] {
  if (rawRows.length === 0) return [];

  const firstRow = rawRows[0].map((c) => (c ?? '').trim().toLowerCase());
  const findCol = (candidates: string[], fallback: number): number => {
    const idx = firstRow.findIndex((h) => candidates.includes(h));
    return idx >= 0 ? idx : fallback;
  };

  const hasHeader =
    firstRow.some((h) =>
      ['username', 'account', 'user', 'email', '帳號', '使用者名稱'].includes(h)
    ) ||
    firstRow.some((h) =>
      ['password', 'passwordhash', 'password_hash', 'pwd', '密碼'].includes(h)
    );

  const usernameCol = hasHeader
    ? findCol(['username', 'account', 'user', 'email', '帳號', '使用者名稱'], 0)
    : 0;
  const passwordCol = hasHeader
    ? findCol(['passwordhash', 'password_hash', 'password', 'pwd', '密碼'], 1)
    : 1;
  const displayNameCol = hasHeader
    ? findCol(['displayname', 'display_name', 'name', '姓名', '顯示名稱'], 2)
    : 2;
  const roleCol = hasHeader ? findCol(['role', '角色', '權限'], 3) : 3;
  const statusCol = hasHeader ? findCol(['status', '狀態'], 4) : 4;

  const startIdx = hasHeader ? 1 : 0;
  const users: ParsedUserRow[] = [];

  for (let i = startIdx; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (!row || row.every((c) => !c || !c.trim())) continue;
    const username = (row[usernameCol] ?? '').trim();
    const passwordValue = (row[passwordCol] ?? '').trim();
    if (!username || !passwordValue) continue;

    users.push({
      username,
      passwordValue,
      displayName: (row[displayNameCol] ?? '').trim() || username,
      role: (row[roleCol] ?? '').trim() || 'member',
      status: (row[statusCol] ?? '').trim().toLowerCase() || 'active',
    });
  }

  return users;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Inspect spreadsheet & verify whether ${StudentId}_users tab exists
  app.post('/api/auth/inspect-users-tab', async (req: Request, res: Response) => {
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      res.status(401).json({ error: '缺少 Google Sheets 存取權杖，請先登入 Google。' });
      return;
    }

    const studentId = validateStudentId(req.body?.studentId);
    if (!studentId) {
      res.status(400).json({
        error: '學號格式無效，僅允許英數字、底線與連字號（1–32 字元）。',
      });
      return;
    }

    const spreadsheetId = validateSpreadsheetId(req.body?.spreadsheetId);
    if (!spreadsheetId) {
      res.status(400).json({ error: '試算表 ID 或網址格式無效。' });
      return;
    }

    const metaResult = await callSheetsApi<SheetsMetadataResponse>(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title)`,
      googleToken
    );

    if (!metaResult.ok) {
      res.status(metaResult.status).json({ error: metaResult.message });
      return;
    }

    const targetTabTitle = getUsersTabName(studentId);
    const sheets = metaResult.data.sheets ?? [];
    const usersSheet = sheets.find(
      (s) => s.properties?.title === targetTabTitle
    );
    const tasksSheet =
      sheets.find((s) => s.properties?.title === 'Tasks') ??
      sheets.find((s) => s.properties?.title !== targetTabTitle) ??
      sheets[0];

    let userCount = 0;
    if (usersSheet?.properties?.title) {
      const range = encodeURIComponent(
        `${escapeSheetTitle(targetTabTitle)}!A1:F`
      );
      const valuesRes = await callSheetsApi<{ values?: string[][] }>(
        `${SHEETS_BASE_URL}/${encodeURIComponent(
          spreadsheetId
        )}/values/${range}?majorDimension=ROWS`,
        googleToken
      );
      if (valuesRes.ok) {
        userCount = parseUsersSheetRows(valuesRes.data.values ?? []).length;
      }
    }

    res.json({
      exists: Boolean(usersSheet),
      usersTabTitle: targetTabTitle,
      userCount,
      spreadsheet: {
        spreadsheetId: metaResult.data.spreadsheetId,
        spreadsheetUrl: metaResult.data.spreadsheetUrl,
        spreadsheetTitle:
          metaResult.data.properties?.title ?? 'SheetTask 待辦事項清單',
        sheetTitle: tasksSheet?.properties?.title ?? 'Tasks',
        sheetId: tasksSheet?.properties?.sheetId ?? 0,
      },
    });
  });

  // Create ${StudentId}_users tab with standardized headers (called only after user confirmation)
  app.post('/api/auth/init-users-tab', async (req: Request, res: Response) => {
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      res.status(401).json({ error: '缺少 Google Sheets 存取權杖。' });
      return;
    }

    const studentId = validateStudentId(req.body?.studentId);
    if (!studentId) {
      res.status(400).json({ error: '學號格式無效。' });
      return;
    }

    const spreadsheetId = validateSpreadsheetId(req.body?.spreadsheetId);
    if (!spreadsheetId) {
      res.status(400).json({ error: '試算表 ID 無效。' });
      return;
    }

    const targetTabTitle = getUsersTabName(studentId);

    const metaResult = await callSheetsApi<SheetsMetadataResponse>(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}?fields=spreadsheetId,sheets.properties(sheetId,title)`,
      googleToken
    );

    if (!metaResult.ok) {
      res.status(metaResult.status).json({ error: metaResult.message });
      return;
    }

    const existing = (metaResult.data.sheets ?? []).find(
      (s) => s.properties?.title === targetTabTitle
    );

    if (!existing) {
      const addRes = await callSheetsApi(
        `${SHEETS_BASE_URL}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
        googleToken,
        {
          method: 'POST',
          body: JSON.stringify({
            requests: [
              {
                addSheet: {
                  properties: {
                    title: targetTabTitle,
                    gridProperties: { frozenRowCount: 1 },
                  },
                },
              },
            ],
          }),
        }
      );

      if (!addRes.ok) {
        res.status(addRes.status).json({ error: addRes.message });
        return;
      }
    }

    const headerRange = encodeURIComponent(
      `${escapeSheetTitle(targetTabTitle)}!A1:F1`
    );
    const headerRes = await callSheetsApi(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}/values/${headerRange}?valueInputOption=RAW`,
      googleToken,
      {
        method: 'PUT',
        body: JSON.stringify({
          range: `${escapeSheetTitle(targetTabTitle)}!A1:F1`,
          majorDimension: 'ROWS',
          values: [USERS_HEADERS],
        }),
      }
    );

    if (!headerRes.ok) {
      res.status(headerRes.status).json({ error: headerRes.message });
      return;
    }

    res.json({ ok: true, usersTabTitle: targetTabTitle });
  });

  // Register a new app user in ${StudentId}_users with salted scrypt password hash
  app.post('/api/auth/register', async (req: Request, res: Response) => {
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      res.status(401).json({ error: '缺少 Google Sheets 存取權杖。' });
      return;
    }

    const studentId = validateStudentId(req.body?.studentId);
    const spreadsheetId = validateSpreadsheetId(req.body?.spreadsheetId);
    const rawUsername =
      typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const rawPassword =
      typeof req.body?.password === 'string' ? req.body.password : '';
    const rawDisplayName =
      typeof req.body?.displayName === 'string'
        ? req.body.displayName.trim()
        : '';

    if (!studentId) {
      res.status(400).json({ error: '學號格式無效。' });
      return;
    }
    if (!spreadsheetId) {
      res.status(400).json({ error: '試算表 ID 無效。' });
      return;
    }
    if (!USERNAME_RE.test(rawUsername) || FORMULA_PREFIX_RE.test(rawUsername)) {
      res.status(400).json({
        error: '帳號需為 2–64 字元，僅支援英數字與 . _ @ -，且不可為特殊公式字元開頭。',
      });
      return;
    }
    if (rawPassword.length < 6 || rawPassword.length > 128) {
      res.status(400).json({ error: '密碼長度需為 6 至 128 個字元。' });
      return;
    }

    const targetTabTitle = getUsersTabName(studentId);
    const metaResult = await callSheetsApi<SheetsMetadataResponse>(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}?fields=spreadsheetId,sheets.properties(sheetId,title)`,
      googleToken
    );

    if (!metaResult.ok) {
      res.status(metaResult.status).json({ error: metaResult.message });
      return;
    }

    const tabExists = (metaResult.data.sheets ?? []).some(
      (s) => s.properties?.title === targetTabTitle
    );
    if (!tabExists) {
      res.status(404).json({
        code: 'USERS_TAB_NOT_FOUND',
        error: `試算表中找不到「${targetTabTitle}」分頁，請先初始化使用者分頁。`,
      });
      return;
    }

    const readRange = encodeURIComponent(
      `${escapeSheetTitle(targetTabTitle)}!A1:F`
    );
    const valuesRes = await callSheetsApi<{ values?: string[][] }>(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}/values/${readRange}?majorDimension=ROWS`,
      googleToken
    );

    if (!valuesRes.ok) {
      res.status(valuesRes.status).json({ error: valuesRes.message });
      return;
    }

    const rawRows = valuesRes.data.values ?? [];
    const existingUsers = parseUsersSheetRows(rawRows);
    const duplicate = existingUsers.find(
      (u) => u.username.toLowerCase() === rawUsername.toLowerCase()
    );
    if (duplicate) {
      res.status(409).json({
        error: `帳號「${rawUsername}」已存在於 ${targetTabTitle} 分頁中，請改用其他帳號或直接登入。`,
      });
      return;
    }

    if (rawRows.length === 0) {
      const headerRange = encodeURIComponent(
        `${escapeSheetTitle(targetTabTitle)}!A1:F1`
      );
      await callSheetsApi(
        `${SHEETS_BASE_URL}/${encodeURIComponent(
          spreadsheetId
        )}/values/${headerRange}?valueInputOption=RAW`,
        googleToken,
        {
          method: 'PUT',
          body: JSON.stringify({
            range: `${escapeSheetTitle(targetTabTitle)}!A1:F1`,
            majorDimension: 'ROWS',
            values: [USERS_HEADERS],
          }),
        }
      );
    }

    const displayName = sanitizeFormulaCell(rawDisplayName || rawUsername);
    const role = existingUsers.length === 0 ? 'admin' : 'member';
    const passwordHash = hashPassword(rawPassword);
    const createdAt = new Date().toISOString();

    const appendRange = encodeURIComponent(
      `${escapeSheetTitle(targetTabTitle)}!A:F`
    );
    const appendRes = await callSheetsApi(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}/values/${appendRange}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      googleToken,
      {
        method: 'POST',
        body: JSON.stringify({
          majorDimension: 'ROWS',
          values: [
            [rawUsername, passwordHash, displayName, role, 'active', createdAt],
          ],
        }),
      }
    );

    if (!appendRes.ok) {
      res.status(appendRes.status).json({ error: appendRes.message });
      return;
    }

    const payload: AppSessionPayload = {
      username: rawUsername,
      displayName,
      role,
      studentId,
      spreadsheetId,
      exp: Date.now() + SESSION_TTL_MS,
    };

    res.status(201).json({
      sessionToken: signSessionToken(payload),
      appUser: {
        username: payload.username,
        displayName: payload.displayName,
        role: payload.role,
        studentId: payload.studentId,
        spreadsheetId: payload.spreadsheetId,
        usersTabTitle: targetTabTitle,
      },
    });
  });

  // Authenticate app user against ${StudentId}_users tab on the server
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const googleToken = getGoogleTokenFromRequest(req);
    if (!googleToken) {
      res.status(401).json({ error: '缺少 Google Sheets 存取權杖，請先登入 Google。' });
      return;
    }

    const studentId = validateStudentId(req.body?.studentId);
    const spreadsheetId = validateSpreadsheetId(req.body?.spreadsheetId);
    const rawUsername =
      typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const rawPassword =
      typeof req.body?.password === 'string' ? req.body.password : '';

    if (!studentId) {
      res.status(400).json({ error: '學號格式無效，請輸入正確的 StudentId。' });
      return;
    }
    if (!spreadsheetId) {
      res.status(400).json({ error: '試算表 ID 無效，請先連結或建立試算表。' });
      return;
    }
    if (!rawUsername || !rawPassword) {
      res.status(400).json({ error: '請輸入帳號與密碼。' });
      return;
    }

    const targetTabTitle = getUsersTabName(studentId);
    const metaResult = await callSheetsApi<SheetsMetadataResponse>(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}?fields=spreadsheetId,sheets.properties(sheetId,title)`,
      googleToken
    );

    if (!metaResult.ok) {
      res.status(metaResult.status).json({ error: metaResult.message });
      return;
    }

    const tabExists = (metaResult.data.sheets ?? []).some(
      (s) => s.properties?.title === targetTabTitle
    );
    if (!tabExists) {
      res.status(404).json({
        code: 'USERS_TAB_NOT_FOUND',
        error: `試算表中找不到「${targetTabTitle}」分頁，請確認學號是否正確或建立該分頁。`,
      });
      return;
    }

    const readRange = encodeURIComponent(
      `${escapeSheetTitle(targetTabTitle)}!A1:F`
    );
    const valuesRes = await callSheetsApi<{ values?: string[][] }>(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        spreadsheetId
      )}/values/${readRange}?majorDimension=ROWS`,
      googleToken
    );

    if (!valuesRes.ok) {
      res.status(valuesRes.status).json({ error: valuesRes.message });
      return;
    }

    const users = parseUsersSheetRows(valuesRes.data.values ?? []);
    const matchedUser = users.find(
      (u) => u.username.toLowerCase() === rawUsername.toLowerCase()
    );

    if (!matchedUser || !verifyPassword(rawPassword, matchedUser.passwordValue)) {
      res.status(401).json({
        error: `帳號或密碼不正確（驗證來源：${targetTabTitle} 分頁）。`,
      });
      return;
    }

    if (
      matchedUser.status === 'disabled' ||
      matchedUser.status === 'inactive' ||
      matchedUser.status === '停用'
    ) {
      res.status(403).json({
        error: '此帳號目前已被停用，請聯繫管理員。',
      });
      return;
    }

    const payload: AppSessionPayload = {
      username: matchedUser.username,
      displayName: matchedUser.displayName,
      role: matchedUser.role,
      studentId,
      spreadsheetId,
      exp: Date.now() + SESSION_TTL_MS,
    };

    res.json({
      sessionToken: signSessionToken(payload),
      appUser: {
        username: payload.username,
        displayName: payload.displayName,
        role: payload.role,
        studentId: payload.studentId,
        spreadsheetId: payload.spreadsheetId,
        usersTabTitle: targetTabTitle,
      },
    });
  });

  // Verify active app session Bearer token
  app.get('/api/auth/me', (req: Request, res: Response) => {
    const authHeader = req.header('Authorization') ?? '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const payload = token ? verifySessionToken(token) : null;
    if (!payload) {
      res.status(401).json({ error: '登入工作階段已失效，請重新登入。' });
      return;
    }
    res.json({
      appUser: {
        username: payload.username,
        displayName: payload.displayName,
        role: payload.role,
        studentId: payload.studentId,
        spreadsheetId: payload.spreadsheetId,
        usersTabTitle: getUsersTabName(payload.studentId),
      },
    });
  });

  // Logout & revoke active app session token
  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const authHeader = req.header('Authorization') ?? '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    if (token) {
      const payload = verifySessionToken(token);
      if (payload) {
        revokedTokens.set(token, payload.exp);
      }
    }
    res.json({ ok: true });
  });

  // Mount Vite middleware in development, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SheetTask server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
