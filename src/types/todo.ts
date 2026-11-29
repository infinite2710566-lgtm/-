export type Priority = '高' | '中' | '低';

export type TaskStatus = 'active' | 'completed' | 'deleted';

export interface Task {
  id: string;
  title: string;
  priority: Priority;
  dueDate: string; // YYYY-MM-DD
  category: string;
  notes: string;
  status: TaskStatus;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  pendingSync?: boolean;
}

export interface TaskFormValues {
  title: string;
  priority: Priority;
  dueDate: string;
  category: string;
  notes: string;
}

export interface QuarantinedRow {
  rowNumber: number; // 1-based Google Sheet row index
  rawValues: string[];
  reasons: string[];
}

export interface SpreadsheetMeta {
  spreadsheetId: string;
  spreadsheetUrl: string;
  spreadsheetTitle: string;
  sheetTitle: string;
  sheetId: number;
}

export type SyncExceptionCode =
  | 'OFFLINE'
  | 'AUTH_EXPIRED'
  | 'SHEET_NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'RATE_LIMITED'
  | 'API_ERROR';

export interface SyncException {
  code: SyncExceptionCode;
  message: string;
  detail?: string;
}

export interface SyncSummary {
  syncedAt: string;
  pushedCreates: number;
  pushedUpdates: number;
  hardDeleted: number;
  adoptedRemote: number;
  pulledNew: number;
  removedExternally: number;
  quarantinedCount: number;
  headerRepaired: boolean;
}

export interface LocalWorkspaceState {
  tasks: Task[];
  pendingHardDeletes: string[];
  spreadsheet: SpreadsheetMeta | null;
  quarantinedRows: QuarantinedRow[];
  lastSyncedAt: string | null;
}

export interface AppUserSession {
  username: string;
  displayName: string;
  role: string;
  studentId: string;
  spreadsheetId: string;
  usersTabTitle: string;
}

export type NavView = 'active' | 'today' | 'completed' | 'trash' | 'quarantine';

export type SortOption = 'dueDate' | 'priority' | 'updatedAt';
