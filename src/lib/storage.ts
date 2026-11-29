import { LocalWorkspaceState } from '../types/todo';

const STORAGE_PREFIX = 'sheettask_workspace_v1_';

export const EMPTY_WORKSPACE_STATE: LocalWorkspaceState = {
  tasks: [],
  pendingHardDeletes: [],
  spreadsheet: null,
  quarantinedRows: [],
  lastSyncedAt: null,
};

function getStorageKey(userEmail: string): string {
  return `${STORAGE_PREFIX}${userEmail.trim().toLowerCase()}`;
}

export function loadWorkspaceState(userEmail: string): LocalWorkspaceState {
  try {
    const raw = window.localStorage.getItem(getStorageKey(userEmail));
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
      lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
    };
  } catch {
    return { ...EMPTY_WORKSPACE_STATE };
  }
}

export function saveWorkspaceState(
  userEmail: string,
  state: LocalWorkspaceState
): void {
  try {
    window.localStorage.setItem(getStorageKey(userEmail), JSON.stringify(state));
  } catch (err) {
    console.error('Failed to persist offline workspace state:', err);
  }
}
