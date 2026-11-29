import { AppUserSession, SpreadsheetMeta } from '../types/todo';

export interface UsersTabInspection {
  exists: boolean;
  usersTabTitle: string;
  userCount: number;
  spreadsheet: SpreadsheetMeta;
}

export interface AuthResponse {
  sessionToken: string;
  appUser: AppUserSession;
}

export class AppAuthError extends Error {
  public readonly status: number;
  public readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'AppAuthError';
    this.status = status;
    this.code = code;
  }
}

async function parseApiResponse<T>(res: Response): Promise<T> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // ignore non-JSON payload
  }
  if (!res.ok) {
    const message =
      typeof body.error === 'string'
        ? body.error
        : `驗證服務發生錯誤（HTTP ${res.status}）`;
    const code = typeof body.code === 'string' ? body.code : undefined;
    throw new AppAuthError(message, res.status, code);
  }
  return body as T;
}

export async function inspectUsersTab(params: {
  googleAccessToken: string;
  spreadsheetId: string;
  studentId: string;
}): Promise<UsersTabInspection> {
  const res = await fetch('/api/auth/inspect-users-tab', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Google-Access-Token': params.googleAccessToken,
    },
    body: JSON.stringify({
      spreadsheetId: params.spreadsheetId,
      studentId: params.studentId,
    }),
  });
  return parseApiResponse<UsersTabInspection>(res);
}

export async function initUsersTab(params: {
  googleAccessToken: string;
  spreadsheetId: string;
  studentId: string;
}): Promise<{ ok: boolean; usersTabTitle: string }> {
  const res = await fetch('/api/auth/init-users-tab', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Google-Access-Token': params.googleAccessToken,
    },
    body: JSON.stringify({
      spreadsheetId: params.spreadsheetId,
      studentId: params.studentId,
    }),
  });
  return parseApiResponse<{ ok: boolean; usersTabTitle: string }>(res);
}

export async function loginAppUser(params: {
  googleAccessToken: string;
  spreadsheetId: string;
  studentId: string;
  username: string;
  password: string;
}): Promise<AuthResponse> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Google-Access-Token': params.googleAccessToken,
    },
    body: JSON.stringify({
      spreadsheetId: params.spreadsheetId,
      studentId: params.studentId,
      username: params.username,
      password: params.password,
    }),
  });
  return parseApiResponse<AuthResponse>(res);
}

export async function registerAppUser(params: {
  googleAccessToken: string;
  spreadsheetId: string;
  studentId: string;
  username: string;
  displayName: string;
  password: string;
}): Promise<AuthResponse> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Google-Access-Token': params.googleAccessToken,
    },
    body: JSON.stringify({
      spreadsheetId: params.spreadsheetId,
      studentId: params.studentId,
      username: params.username,
      displayName: params.displayName,
      password: params.password,
    }),
  });
  return parseApiResponse<AuthResponse>(res);
}

export async function verifyAppSession(
  sessionToken: string
): Promise<{ appUser: AppUserSession }> {
  const res = await fetch('/api/auth/me', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
  });
  return parseApiResponse<{ appUser: AppUserSession }>(res);
}

export async function logoutAppSession(sessionToken: string): Promise<void> {
  await fetch('/api/auth/logout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
  });
}
