import { LocalWorkspaceState, SpreadsheetMeta } from '../types/todo';

const WORKSPACE_PREFIX = 'sheettask_workspace_v2_';
const PREFS_PREFIX = 'sheettask_conn_prefs_v1_';

export const EMPTY_WORKSPACE_STATE: LocalWorkspaceState = {
  tasks: [],
  pendingHardDeletes: [],
  spreadsheet: null,
  quarantinedRows: [],
  lastSyncedAt: null,
};

export interface AuthConnectionPrefs {
  studentId: string;
  spreadsheet: SpreadsheetMeta | null;
}

function getWorkspaceKey(scopeKey: string): string {
  return `${WORKSPACE_PREFIX}${scopeKey.trim().toLowerCase()}`;
}

function getPrefsKey(googleEmail: string): string {
  return `${PREFS_PREFIX}${googleEmail.trim().toLowerCase()}`;
}

export function buildUserWorkspaceScopeKey(params: {
  spreadsheetId: string;
  studentId: string;
  username: string;
}): string {
  return `${params.spreadsheetId}__${params.studentId}__${params.username}`;
}

export function loadWorkspaceState(scopeKey: string): LocalWorkspaceState {
  try {
    const raw = window.localStorage.getItem(getWorkspaceKey(scopeKey));
    if (!raw) {
      return { ...EMPTY_WORKSPACE_STATE };
    }
    const parsed = JSON.parse(raw) as Partial<LocalWorkspaceState>;
    return {
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      pendingHardDeletes: Array.isArray(parsed.pendingHardDeletes)
        ? parsed.pendingHardDeletes
        : [],
      spreadsheet: parsed.spreadsheet ?? null,
      quarantinedRows: Array.isArray(parsed.quarantinedRows)
        ? parsed.quarantinedRows
        : [],
      lastSyncedAt:
        typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
    };
  } catch {
    return { ...EMPTY_WORKSPACE_STATE };
  }
}

export function saveWorkspaceState(
  scopeKey: string,
  state: LocalWorkspaceState
): void {
  try {
    window.localStorage.setItem(
      getWorkspaceKey(scopeKey),
      JSON.stringify(state)
    );
  } catch (err) {
    console.error('Failed to persist offline workspace state:', err);
  }
}

export function loadAuthConnectionPrefs(
  googleEmail: string
): AuthConnectionPrefs {
  const defaultStudentId =
    (import.meta.env.VITE_STUDENT_ID as string | undefined)?.trim() ?? '';
  try {
    const raw = window.localStorage.getItem(getPrefsKey(googleEmail));
    if (!raw) {
      return { studentId: defaultStudentId, spreadsheet: null };
    }
    const parsed = JSON.parse(raw) as Partial<AuthConnectionPrefs>;
    return {
      studentId:
        typeof parsed.studentId === 'string'
          ? parsed.studentId
          : defaultStudentId,
      spreadsheet: parsed.spreadsheet ?? null,
    };
  } catch {
    return { studentId: defaultStudentId, spreadsheet: null };
  }
}

export function saveAuthConnectionPrefs(
  googleEmail: string,
  prefs: AuthConnectionPrefs
): void {
  try {
    window.localStorage.setItem(getPrefsKey(googleEmail), JSON.stringify(prefs));
  } catch (err) {
    console.error('Failed to save spreadsheet connection preferences:', err);
  }
}
