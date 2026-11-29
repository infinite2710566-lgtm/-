import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertCircle,
  AlertTriangle,
  ArchiveRestore,
  Calendar,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Inbox,
  LogOut,
  Menu,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import {
  AppUserSession,
  LocalWorkspaceState,
  NavView,
  Priority,
  QuarantinedRow,
  SortOption,
  SpreadsheetMeta,
  SyncException,
  SyncSummary,
  Task,
  TaskFormValues,
} from './types/todo';
import {
  clearAccessToken,
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
} from './lib/googleAuth';
import {
  createStandardSpreadsheet,
  deleteRowsByNumbers,
  SheetsApiError,
} from './lib/sheetsApi';
import {
  executeLastWriteWinsSync,
  getPendingMutationStats,
} from './lib/syncEngine';
import {
  buildUserWorkspaceScopeKey,
  EMPTY_WORKSPACE_STATE,
  loadAuthConnectionPrefs,
  loadWorkspaceState,
  saveAuthConnectionPrefs,
  saveWorkspaceState,
} from './lib/storage';
import {
  checkDuplicateActiveTitle,
  getTodayDateString,
} from './lib/validation';
import {
  AppAuthError,
  logoutAppSession,
  verifyAppSession,
} from './lib/appAuthApi';
import { downloadProjectPlanMarkdown } from './lib/exportPlanMarkdown';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { ConfirmDialog } from './components/ConfirmDialog';
import { TaskFormModal } from './components/TaskFormModal';
import { QuarantineView } from './components/QuarantineView';
import { UserLoginGate } from './components/UserLoginGate';

type PendingDialog =
  | { kind: 'create-sheet'; isRecreate: boolean }
  | { kind: 'sync-write'; upserts: number; hardDeletes: number }
  | { kind: 'hard-delete-single'; task: Task }
  | { kind: 'empty-trash'; tasks: Task[] }
  | { kind: 'delete-quarantine-row'; row: QuarantinedRow };

interface ToastMessage {
  id: string;
  tone: 'success' | 'error' | 'info';
  text: string;
  undoTaskId?: string;
}

const PRIORITY_WEIGHT: Record<Priority, number> = {
  高: 0,
  中: 1,
  低: 2,
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '尚未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '尚未同步';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

function createTaskId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `task_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // App-level authentication verified against ${StudentId}_users (token kept strictly in memory)
  const [appUser, setAppUser] = useState<AppUserSession | null>(null);
  const [appSessionToken, setAppSessionToken] = useState<string | null>(null);
  const [studentIdPref, setStudentIdPref] = useState<string>(
    (import.meta.env.VITE_STUDENT_ID as string | undefined)?.trim() ?? ''
  );
  const [preferredSpreadsheet, setPreferredSpreadsheet] =
    useState<SpreadsheetMeta | null>(null);

  const [workspace, setWorkspace] = useState<LocalWorkspaceState>(
    EMPTY_WORKSPACE_STATE
  );
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const [activeView, setActiveView] = useState<NavView>('active');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | Priority>('ALL');
  const [sortBy, setSortBy] = useState<SortOption>('dueDate');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyPendingFilter, setOnlyPendingFilter] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [pendingDialog, setPendingDialog] = useState<PendingDialog | null>(null);

  const [isSyncing, setIsSyncing] = useState(false);
  const [isSheetBusy, setIsSheetBusy] = useState(false);
  const [syncException, setSyncException] = useState<SyncException | null>(null);
  const [lastSyncSummary, setLastSyncSummary] = useState<SyncSummary | null>(
    null
  );
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const userEmail = user?.email ?? '';
  const workspaceScopeKey = useMemo(() => {
    if (!appUser) return '';
    return buildUserWorkspaceScopeKey({
      spreadsheetId: appUser.spreadsheetId,
      studentId: appUser.studentId,
      username: appUser.username,
    });
  }, [appUser]);
  const today = getTodayDateString();

  const showToast = useCallback(
    (
      tone: ToastMessage['tone'],
      text: string,
      undoTaskId?: string
    ) => {
      setToast({
        id: `${Date.now()}`,
        tone,
        text,
        undoTaskId,
      });
    },
    []
  );

  // Auto-dismiss non-undo info/success toast after 5s
  useEffect(() => {
    if (!toast) return;
    const duration = toast.undoTaskId ? 6500 : 4800;
    const timer = window.setTimeout(() => setToast(null), duration);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Network connectivity listener
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setSyncException((prev) => (prev?.code === 'OFFLINE' ? null : prev));
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Initialize Firebase Auth listener
  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, token) => {
        setUser(signedInUser);
        setAccessToken(token);
        if (signedInUser.email) {
          const prefs = loadAuthConnectionPrefs(signedInUser.email);
          setStudentIdPref(prefs.studentId);
          setPreferredSpreadsheet(prefs.spreadsheet);
        }
        setAuthReady(true);
      },
      (existingUser) => {
        setUser(existingUser);
        setAccessToken(null);
        if (existingUser?.email) {
          const prefs = loadAuthConnectionPrefs(existingUser.email);
          setStudentIdPref(prefs.studentId);
          setPreferredSpreadsheet(prefs.spreadsheet);
        } else {
          setAppUser(null);
          setAppSessionToken(null);
          setPreferredSpreadsheet(null);
          setWorkspace(EMPTY_WORKSPACE_STATE);
        }
        setAuthReady(true);
      }
    );
    return () => unsubscribe();
  }, []);

  // Persist workspace to localStorage scoped strictly by authenticated app user
  const updateWorkspace = useCallback(
    (updater: (prev: LocalWorkspaceState) => LocalWorkspaceState) => {
      setWorkspace((prev) => {
        const next = updater(prev);
        if (workspaceScopeKey) {
          saveWorkspaceState(workspaceScopeKey, next);
        }
        return next;
      });
    },
    [workspaceScopeKey]
  );

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof SheetsApiError) {
        if (err.code === 'AUTH_EXPIRED') {
          clearAccessToken();
          setAccessToken(null);
        }
        setSyncException(err.toSyncException());
        showToast('error', err.message);
      } else {
        const message =
          err instanceof Error ? err.message : '同步時發生未知錯誤，變更已暫存於本機。';
        setSyncException({
          code: 'API_ERROR',
          message,
        });
        showToast('error', message);
      }
    },
    [showToast]
  );

  const handleLogin = async () => {
    setIsLoggingIn(true);
    setAuthError(null);
    try {
      const result = await googleSignIn();
      if (result) {
        setUser(result.user);
        setAccessToken(result.accessToken);
        setSyncException((prev) =>
          prev?.code === 'AUTH_EXPIRED' || prev?.code === 'PERMISSION_DENIED'
            ? null
            : prev
        );
        if (result.user.email) {
          const prefs = loadAuthConnectionPrefs(result.user.email);
          setStudentIdPref(prefs.studentId);
          setPreferredSpreadsheet(prefs.spreadsheet);
          showToast('success', `已連線 Google 帳號：${result.user.email}`);
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Google 登入失敗，請確認已允許彈出視窗並重試。';
      setAuthError(msg);
      showToast('error', msg);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleAppUserLogout = async () => {
    if (appSessionToken) {
      try {
        await logoutAppSession(appSessionToken);
      } catch {
        // Ignore network errors on logout; clear client memory state unconditionally
      }
    }
    setAppUser(null);
    setAppSessionToken(null);
    setWorkspace(EMPTY_WORKSPACE_STATE);
    setSyncException(null);
    setLastSyncSummary(null);
    setActiveView('active');
    setSelectedCategory('ALL');
    setSearchQuery('');
    showToast('info', '已登出使用者帳號，請重新登入以存取待辦事項。');
  };

  const handleLogout = async () => {
    if (appSessionToken) {
      try {
        await logoutAppSession(appSessionToken);
      } catch {
        // Ignore network errors on logout
      }
    }
    await logout();
    setUser(null);
    setAccessToken(null);
    setAppUser(null);
    setAppSessionToken(null);
    setPreferredSpreadsheet(null);
    setWorkspace(EMPTY_WORKSPACE_STATE);
    setSyncException(null);
    setLastSyncSummary(null);
    setActiveView('active');
    showToast('info', '已中斷 Google 帳號連線。');
  };

  const handleConnectionChange = useCallback(
    (nextStudentId: string, nextSpreadsheet: SpreadsheetMeta | null) => {
      setStudentIdPref(nextStudentId);
      setPreferredSpreadsheet(nextSpreadsheet);
      if (userEmail) {
        saveAuthConnectionPrefs(userEmail, {
          studentId: nextStudentId,
          spreadsheet: nextSpreadsheet,
        });
      }
    },
    [userEmail]
  );

  const handleAppAuthenticated = useCallback(
    (params: {
      sessionToken: string;
      appUser: AppUserSession;
      spreadsheet: SpreadsheetMeta;
      studentId: string;
    }) => {
      setAppSessionToken(params.sessionToken);
      setAppUser(params.appUser);
      setStudentIdPref(params.studentId);
      setPreferredSpreadsheet(params.spreadsheet);

      if (userEmail) {
        saveAuthConnectionPrefs(userEmail, {
          studentId: params.studentId,
          spreadsheet: params.spreadsheet,
        });
      }

      const scopeKey = buildUserWorkspaceScopeKey({
        spreadsheetId: params.spreadsheet.spreadsheetId,
        studentId: params.studentId,
        username: params.appUser.username,
      });
      const loaded = loadWorkspaceState(scopeKey);
      const hydrated: LocalWorkspaceState = {
        ...loaded,
        spreadsheet: params.spreadsheet,
      };
      setWorkspace(hydrated);
      saveWorkspaceState(scopeKey, hydrated);
      setSyncException(null);
      setLastSyncSummary(null);
      showToast(
        'success',
        `歡迎回來，${params.appUser.displayName}（已通過 ${params.appUser.usersTabTitle} 驗證）。`
      );
    },
    [showToast, userEmail]
  );

  // Run actual Last-Write-Wins sync with Google Sheets
  const performSyncNow = useCallback(
    async (
      options: {
        allowRemoteWrites: boolean;
        overrideState?: LocalWorkspaceState;
      }
    ) => {
      const targetState = options.overrideState ?? workspace;
      const token = getAccessToken() ?? accessToken;

      if (!isOnline) {
        const offlineErr: SyncException = {
          code: 'OFFLINE',
          message:
            '目前處於離線狀態，所有變更已安全暫存於本機。恢復網路後請再手動點擊「同步至試算表」。',
        };
        setSyncException(offlineErr);
        showToast('error', offlineErr.message);
        return;
      }

      if (!token) {
        setSyncException({
          code: 'AUTH_EXPIRED',
          message:
            '目前尚未取得有效的 Google Sheets 授權（例如重新整理頁面或憑證過期），請重新登入後再手動同步。',
        });
        return;
      }

      if (!appSessionToken || !appUser) {
        showToast('error', '請先登入驗證帳號後再進行同步。');
        return;
      }

      if (!targetState.spreadsheet) {
        setPendingDialog({ kind: 'create-sheet', isRecreate: false });
        return;
      }

      setIsSyncing(true);
      setSyncException(null);

      try {
        // Verify active app session token on the server before syncing with Google Sheets
        await verifyAppSession(appSessionToken);

        const result = await executeLastWriteWinsSync({
          accessToken: token,
          spreadsheet: targetState.spreadsheet,
          localTasks: targetState.tasks,
          pendingHardDeletes: targetState.pendingHardDeletes,
          allowRemoteWrites: options.allowRemoteWrites,
        });

        updateWorkspace(() => ({
          tasks: result.tasks,
          pendingHardDeletes: options.allowRemoteWrites
            ? []
            : targetState.pendingHardDeletes,
          spreadsheet: result.spreadsheet,
          quarantinedRows: result.quarantinedRows,
          lastSyncedAt: result.summary.syncedAt,
        }));

        setLastSyncSummary(result.summary);

        const parts: string[] = [];
        if (result.summary.pushedCreates > 0) {
          parts.push(`新增 ${result.summary.pushedCreates} 筆`);
        }
        if (result.summary.pushedUpdates > 0) {
          parts.push(`更新 ${result.summary.pushedUpdates} 筆`);
        }
        if (result.summary.hardDeleted > 0) {
          parts.push(`永久刪除 ${result.summary.hardDeleted} 列`);
        }
        if (result.summary.adoptedRemote > 0) {
          parts.push(`採用遠端較新版本 ${result.summary.adoptedRemote} 筆`);
        }
        if (result.summary.pulledNew > 0) {
          parts.push(`匯入試算表新事項 ${result.summary.pulledNew} 筆`);
        }
        if (result.summary.removedExternally > 0) {
          parts.push(`同步遠端已移除 ${result.summary.removedExternally} 筆`);
        }
        if (result.summary.quarantinedCount > 0) {
          parts.push(`隔離 ${result.summary.quarantinedCount} 列異常資料`);
        }

        showToast(
          result.summary.quarantinedCount > 0 ? 'info' : 'success',
          parts.length > 0
            ? `同步完成：${parts.join('、')}。`
            : '同步完成，目前本機與 Google 試算表資料完全一致。'
        );
      } catch (err) {
        if (err instanceof AppAuthError && err.status === 401) {
          setAppUser(null);
          setAppSessionToken(null);
          showToast('error', '登入工作階段已逾期，請重新登入。');
        } else {
          handleApiError(err);
        }
      } finally {
        setIsSyncing(false);
      }
    },
    [
      accessToken,
      appSessionToken,
      appUser,
      handleApiError,
      isOnline,
      showToast,
      updateWorkspace,
      workspace,
    ]
  );

  // Trigger manual sync button click (prompts confirmation if writes/deletes will happen)
  const handleManualSyncClick = () => {
    const token = getAccessToken() ?? accessToken;
    if (!isOnline) {
      setSyncException({
        code: 'OFFLINE',
        message:
          '目前為離線狀態，變更已暫存於本機。請於連網後再次點擊「同步至試算表」。',
      });
      return;
    }
    if (!token) {
      setSyncException({
        code: 'AUTH_EXPIRED',
        message: 'Google 授權已過期或尚未授權，請點擊「重新登入 Google」後再執行同步。',
      });
      return;
    }
    if (!workspace.spreadsheet) {
      setPendingDialog({ kind: 'create-sheet', isRecreate: false });
      return;
    }

    const stats = getPendingMutationStats(
      workspace.tasks,
      workspace.pendingHardDeletes
    );

    const hasHeaderCorruption = workspace.quarantinedRows.some(
      (q) => q.rowNumber === 1
    );

    if (stats.totalMutations > 0 || hasHeaderCorruption) {
      setPendingDialog({
        kind: 'sync-write',
        upserts: stats.pendingUpserts,
        hardDeletes: stats.pendingHardDeletes,
      });
    } else {
      void performSyncNow({ allowRemoteWrites: false });
    }
  };

  // Create or recreate a standard Google Spreadsheet
  const executeCreateSpreadsheet = async (isRecreate: boolean) => {
    const token = getAccessToken() ?? accessToken;
    if (!token) {
      setPendingDialog(null);
      setSyncException({
        code: 'AUTH_EXPIRED',
        message: '請先重新登入 Google 帳號以建立試算表。',
      });
      return;
    }

    setIsSheetBusy(true);
    try {
      const targetStudentId = appUser?.studentId || studentIdPref || undefined;
      const meta = await createStandardSpreadsheet(
        token,
        'SheetTask 待辦事項清單',
        targetStudentId
      );
      if (userEmail) {
        saveAuthConnectionPrefs(userEmail, {
          studentId: targetStudentId ?? '',
          spreadsheet: meta,
        });
      }
      setPreferredSpreadsheet(meta);
      updateWorkspace((prev) => ({
        ...prev,
        spreadsheet: meta,
        quarantinedRows: [],
        pendingHardDeletes: [],
        tasks: isRecreate
          ? prev.tasks.map((t) => ({ ...t, pendingSync: true }))
          : prev.tasks,
      }));
      setSyncException(null);
      setPendingDialog(null);
      showToast(
        'success',
        isRecreate
          ? `已建立全新試算表「${meta.spreadsheetTitle}」，本機資料已標記待同步，請點擊同步寫入。`
          : `已自動建立標準試算表「${meta.spreadsheetTitle}」（分頁：${meta.sheetTitle}）。`
      );
    } catch (err) {
      setPendingDialog(null);
      handleApiError(err);
    } finally {
      setIsSheetBusy(false);
    }
  };

  // Task CRUD operations (staged locally with pendingSync = true)
  const handleSaveTask = (values: TaskFormValues) => {
    const nowIso = new Date().toISOString();

    if (editingTask) {
      updateWorkspace((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) =>
          t.id === editingTask.id
            ? {
                ...t,
                title: values.title,
                priority: values.priority,
                dueDate: values.dueDate,
                category: values.category,
                notes: values.notes,
                updatedAt: nowIso,
                pendingSync: true,
              }
            : t
        ),
      }));
      showToast('success', `已更新「${values.title}」（待同步至試算表）。`);
    } else {
      const newTask: Task = {
        id: createTaskId(),
        title: values.title,
        priority: values.priority,
        dueDate: values.dueDate,
        category: values.category,
        notes: values.notes,
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
        pendingSync: true,
      };
      updateWorkspace((prev) => ({
        ...prev,
        tasks: [newTask, ...prev.tasks],
      }));
      showToast('success', `已新增「${values.title}」（待同步至試算表）。`);
    }

    setFormModalOpen(false);
    setEditingTask(null);
  };

  const handleToggleComplete = (task: Task) => {
    if (task.status === 'completed') {
      const duplicate = checkDuplicateActiveTitle(task, workspace.tasks);
      if (duplicate) {
        showToast(
          'error',
          `無法重新開啟：進行中清單已存在同名事項「${duplicate.title}」。`
        );
        return;
      }
    }

    const nextStatus = task.status === 'completed' ? 'active' : 'completed';
    const nowIso = new Date().toISOString();
    updateWorkspace((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) =>
        t.id === task.id
          ? {
              ...t,
              status: nextStatus,
              updatedAt: nowIso,
              pendingSync: true,
            }
          : t
      ),
    }));
  };

  const handleSoftDelete = (task: Task) => {
    const nowIso = new Date().toISOString();
    updateWorkspace((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) =>
        t.id === task.id
          ? {
              ...t,
              status: 'deleted',
              updatedAt: nowIso,
              pendingSync: true,
            }
          : t
      ),
    }));
    showToast(
      'info',
      `已將「${task.title}」移至回收桶（可隨時還原）。`,
      task.id
    );
  };

  const handleRestoreTask = (task: Task) => {
    const duplicate = checkDuplicateActiveTitle(task, workspace.tasks);
    if (duplicate) {
      showToast(
        'error',
        `還原受阻：進行中清單已有相同標題「${duplicate.title}」，請先編輯或完成原項目。`
      );
      return;
    }

    const nowIso = new Date().toISOString();
    updateWorkspace((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) =>
        t.id === task.id
          ? {
              ...t,
              status: 'active',
              updatedAt: nowIso,
              pendingSync: true,
            }
          : t
      ),
    }));
    showToast('success', `已還原「${task.title}」至進行中清單。`);
  };

  const handleUndoSoftDelete = (taskId: string) => {
    const target = workspace.tasks.find((t) => t.id === taskId);
    if (!target) return;
    handleRestoreTask(target);
    setToast(null);
  };

  // Confirmed physical hard delete (single or empty trash)
  const executeConfirmedHardDelete = async (targetTasks: Task[]) => {
    const targetIds = new Set(targetTasks.map((t) => t.id));
    const nextState: LocalWorkspaceState = {
      ...workspace,
      tasks: workspace.tasks.filter((t) => !targetIds.has(t.id)),
      pendingHardDeletes: Array.from(
        new Set([...workspace.pendingHardDeletes, ...targetIds])
      ),
    };

    updateWorkspace(() => nextState);
    setPendingDialog(null);

    const token = getAccessToken() ?? accessToken;
    if (isOnline && token && nextState.spreadsheet) {
      await performSyncNow({
        allowRemoteWrites: true,
        overrideState: nextState,
      });
    } else {
      showToast(
        'info',
        `已將 ${targetTasks.length} 筆項目排入永久刪除佇列，恢復連線並授權後點擊「同步至試算表」即會從試算表移除整列。`
      );
    }
  };

  // Confirmed deletion of a single malformed row from Google Sheets
  const executeDeleteQuarantinedRow = async (row: QuarantinedRow) => {
    const token = getAccessToken() ?? accessToken;
    if (!token || !workspace.spreadsheet) {
      setPendingDialog(null);
      setSyncException({
        code: 'AUTH_EXPIRED',
        message: '請先重新登入 Google 帳號才能從試算表移除異常列。',
      });
      return;
    }

    setIsSyncing(true);
    try {
      await deleteRowsByNumbers(token, workspace.spreadsheet, [row.rowNumber]);
      setPendingDialog(null);
      showToast('success', `已從 Google 試算表永久移除第 ${row.rowNumber} 列異常資料。`);
      await performSyncNow({ allowRemoteWrites: false });
    } catch (err) {
      setPendingDialog(null);
      handleApiError(err);
    } finally {
      setIsSyncing(false);
    }
  };

  // Derived metrics & filters
  const activeTasks = useMemo(
    () => workspace.tasks.filter((t) => t.status === 'active'),
    [workspace.tasks]
  );
  const completedTasks = useMemo(
    () => workspace.tasks.filter((t) => t.status === 'completed'),
    [workspace.tasks]
  );
  const trashedTasks = useMemo(
    () => workspace.tasks.filter((t) => t.status === 'deleted'),
    [workspace.tasks]
  );
  const todayOrOverdueTasks = useMemo(
    () => activeTasks.filter((t) => t.dueDate <= today),
    [activeTasks, today]
  );
  const highPriorityActiveCount = useMemo(
    () => activeTasks.filter((t) => t.priority === '高').length,
    [activeTasks]
  );

  const pendingStats = useMemo(
    () =>
      getPendingMutationStats(workspace.tasks, workspace.pendingHardDeletes),
    [workspace.tasks, workspace.pendingHardDeletes]
  );

  const allCategories = useMemo(() => {
    const set = new Set<string>();
    workspace.tasks.forEach((t) => {
      if (t.status !== 'deleted' && t.category.trim()) {
        set.add(t.category.trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  }, [workspace.tasks]);

  const filteredTasks = useMemo(() => {
    let base: Task[] = [];
    if (activeView === 'active') base = activeTasks;
    else if (activeView === 'today') base = todayOrOverdueTasks;
    else if (activeView === 'completed') base = completedTasks;
    else if (activeView === 'trash') base = trashedTasks;

    const query = searchQuery.trim().toLowerCase();
    return base
      .filter((t) => {
        if (selectedCategory !== 'ALL' && t.category !== selectedCategory) {
          return false;
        }
        if (priorityFilter !== 'ALL' && t.priority !== priorityFilter) {
          return false;
        }
        if (onlyPendingFilter && !t.pendingSync) {
          return false;
        }
        if (query) {
          const hay = `${t.title} ${t.category} ${t.notes}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'dueDate') {
          const dateCmp = a.dueDate.localeCompare(b.dueDate);
          if (dateCmp !== 0) return dateCmp;
          return PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
        }
        if (sortBy === 'priority') {
          const prioCmp =
            PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
          if (prioCmp !== 0) return prioCmp;
          return a.dueDate.localeCompare(b.dueDate);
        }
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
  }, [
    activeTasks,
    activeView,
    completedTasks,
    onlyPendingFilter,
    priorityFilter,
    searchQuery,
    selectedCategory,
    sortBy,
    todayOrOverdueTasks,
    trashedTasks,
  ]);

  const viewTitleMap: Record<NavView, string> = {
    active: '進行中待辦事項',
    today: '今日與逾期事項',
    completed: '已完成事項',
    trash: '回收桶',
    quarantine: '異常資料隔離區',
  };

  // Loading auth initialization
  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="flex items-center gap-3 text-sm text-slate-600">
          <RefreshCw className="h-4 w-4 animate-spin text-teal-700" />
          <span>正在初始化 SheetTask 工作區...</span>
        </div>
      </div>
    );
  }

  // Unauthenticated Welcome & Google Sign-In Screen
  if (!user) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900">
        <header className="border-b border-slate-200 bg-white">
          <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-6">
            <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              SheetTask
            </span>
            <button
              type="button"
              onClick={() => {
                downloadProjectPlanMarkdown({
                  studentId: studentIdPref,
                  spreadsheet: preferredSpreadsheet,
                });
                showToast('success', '已開始下載計畫案 Markdown 檔案（UTF-8）。');
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4" />
              <span>下載計畫案 (.md)</span>
            </button>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-6 py-16 lg:py-24">
          <div className="grid grid-cols-1 items-start gap-12 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <h1 className="text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance] sm:text-4xl lg:leading-[1.2]">
                把待辦清單直接存進您的 Google 試算表，每一個例外都有清楚防線
              </h1>
              <p className="mt-5 max-w-2xl text-base leading-relaxed text-slate-600">
                先連線 Google 試算表後，系統將以試算表的{' '}
                <code className="font-mono text-sm font-medium text-slate-900">
                  {'${StudentId}_users'}
                </code>{' '}
                分頁進行使用者身份驗證，僅限已登入的使用者可使用待辦事項清單。
              </p>

              <div className="mt-8 flex flex-col items-start gap-4">
                <GoogleSignInButton
                  onClick={handleLogin}
                  disabled={isLoggingIn}
                  label={isLoggingIn ? '正在連線 Google...' : '連線 Google 試算表'}
                />
                {authError && (
                  <p className="flex items-start gap-2 text-sm text-red-700">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{authError}</span>
                  </p>
                )}
                <p className="text-xs leading-relaxed text-slate-500">
                  應用程式僅在您明確授權後存取 Google Sheets，並於每次寫入或永久刪除試算表資料前顯示確認視窗。
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white lg:col-span-5">
              <div className="border-b border-slate-200 px-6 py-4">
                <h2 className="text-sm font-semibold text-slate-900">
                  內建五大例外保護機制
                </h2>
              </div>
              <dl className="divide-y divide-slate-200 text-sm">
                <div className="px-6 py-4">
                  <dt className="font-medium text-slate-900">
                    01. 自動建立標準試算表
                  </dt>
                  <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                    自動建立含固定標題列的專屬試算表，避免格式不符與欄位缺失。
                  </dd>
                </div>
                <div className="px-6 py-4">
                  <dt className="font-medium text-slate-900">
                    02. 嚴格輸入驗證
                  </dt>
                  <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                    阻擋空白標題、重複的進行中事項，以及早於今天的到期日。
                  </dd>
                </div>
                <div className="px-6 py-4">
                  <dt className="font-medium text-slate-900">
                    03. 軟刪除回收桶 + 永久清空
                  </dt>
                  <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                    一般刪除先移入可還原回收桶；於回收桶確認永久刪除才會從試算表實體移除整列。
                  </dd>
                </div>
                <div className="px-6 py-4">
                  <dt className="font-medium text-slate-900">
                    04. 離線暫存佇列與手動同步
                  </dt>
                  <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                    斷線或憑證過期時自動保留本機變更並標記待同步，恢復連線後手動寫回。
                  </dd>
                </div>
                <div className="px-6 py-4">
                  <dt className="font-medium text-slate-900">
                    05. 最後更新時間合併與異常隔離
                  </dt>
                  <dd className="mt-1 text-xs leading-relaxed text-slate-600">
                    同步時以最新修改時間自動合併，若有人在試算表改壞格式則自動隔離提示。
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Hard authentication gate: ONLY users verified against ${StudentId}_users can access the to-do app
  if (!appUser || !appSessionToken) {
    return (
      <UserLoginGate
        googleEmail={user.email ?? ''}
        googleAccessToken={accessToken}
        isLoggingInGoogle={isLoggingIn}
        initialStudentId={studentIdPref}
        initialSpreadsheet={preferredSpreadsheet}
        onReauthGoogle={handleLogin}
        onDisconnectGoogle={handleLogout}
        onConnectionChange={handleConnectionChange}
        onAuthenticated={handleAppAuthenticated}
      />
    );
  }

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-white">
      <div>
        <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            SheetTask
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="flex h-9 w-9 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="關閉側邊選單"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="space-y-1 p-3" aria-label="主要導覽">
          {[
            {
              id: 'active' as NavView,
              label: '全部進行中',
              count: activeTasks.length,
              icon: Inbox,
              alert: false,
            },
            {
              id: 'today' as NavView,
              label: '今日與逾期',
              count: todayOrOverdueTasks.length,
              icon: Calendar,
              alert: false,
            },
            {
              id: 'completed' as NavView,
              label: '已完成',
              count: completedTasks.length,
              icon: CheckCircle2,
              alert: false,
            },
            {
              id: 'trash' as NavView,
              label: '回收桶',
              count: trashedTasks.length,
              icon: Trash2,
              alert: false,
            },
            {
              id: 'quarantine' as NavView,
              label: '異常資料隔離區',
              count: workspace.quarantinedRows.length,
              icon: ShieldAlert,
              alert: workspace.quarantinedRows.length > 0,
            },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveView(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex h-10 w-full items-center justify-between rounded-md px-3 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-slate-900 text-white'
                    : item.alert
                    ? 'text-amber-800 hover:bg-amber-50'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                <span
                  className={`font-mono text-xs tabular-nums ${
                    active
                      ? 'text-slate-200'
                      : item.alert
                      ? 'font-semibold text-amber-700'
                      : 'text-slate-500'
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Category Filter */}
        {allCategories.length > 0 && activeView !== 'quarantine' && (
          <div className="border-t border-slate-200 px-3 py-4">
            <div className="mb-2 px-3 text-xs font-medium text-slate-500">
              分類篩選
            </div>
            <div className="space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('ALL');
                  setMobileMenuOpen(false);
                }}
                className={`flex h-9 w-full items-center justify-between rounded-md px-3 text-sm transition-colors ${
                  selectedCategory === 'ALL'
                    ? 'bg-slate-100 font-medium text-slate-900'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="truncate">所有分類</span>
              </button>
              {allCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(cat);
                    setMobileMenuOpen(false);
                  }}
                  className={`flex h-9 w-full items-center justify-between rounded-md px-3 text-sm transition-colors ${
                    selectedCategory === cat
                      ? 'bg-slate-100 font-medium text-slate-900'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <span className="truncate">{cat}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Spreadsheet & Account Footer */}
      <div className="border-t border-slate-200 p-4 space-y-4">
        <div className="space-y-1.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-slate-800">
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-teal-700" />
            <span className="truncate">
              {workspace.spreadsheet
                ? workspace.spreadsheet.spreadsheetTitle
                : '尚未建立試算表'}
            </span>
          </div>
          <div className="text-slate-500">
            上次同步：
            <span className="font-mono tabular-nums">
              {formatDateTime(workspace.lastSyncedAt)}
            </span>
          </div>
          {workspace.spreadsheet && (
            <a
              href={workspace.spreadsheet.spreadsheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 pt-0.5 font-medium text-teal-700 hover:text-teal-900 hover:underline"
            >
              <span>開啟 Google 試算表</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <div className="pt-2">
            <button
              type="button"
              onClick={() => {
                downloadProjectPlanMarkdown({
                  studentId: appUser.studentId,
                  appUser,
                  spreadsheet: workspace.spreadsheet,
                  tasks: workspace.tasks,
                  quarantinedRows: workspace.quarantinedRows,
                  lastSyncedAt: workspace.lastSyncedAt,
                });
                showToast('success', '已下載完整計畫案 Markdown 檔案（UTF-8）。');
              }}
              className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>下載計畫案 (.md)</span>
            </button>
          </div>
        </div>

        <div className="space-y-2.5 border-t border-slate-200 pt-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-slate-900">
                {appUser.displayName}
              </p>
              <p className="truncate font-mono text-[11px] text-slate-500">
                @{appUser.username} · {appUser.usersTabTitle}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleAppUserLogout()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
              title="登出使用者"
              aria-label="登出使用者"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
            <span className="truncate">{user.email}</span>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="shrink-0 font-medium text-slate-600 hover:text-slate-900 hover:underline"
            >
              中斷連線
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:block">
        <div className="sticky top-0 h-screen overflow-y-auto">
          {sidebarContent}
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-72 max-w-[85vw] border-r border-slate-200 bg-white shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar Contract: Breadcrumb / View title on left, max 2 concise actions on right */}
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex h-10 w-10 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="開啟選單"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden text-slate-400 sm:inline">工作區</span>
              <span className="hidden text-slate-300 sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="truncate text-base font-semibold text-slate-900">
                {viewTitleMap[activeView]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleManualSyncClick}
              disabled={isSyncing || isSheetBusy}
              className={`inline-flex h-10 items-center gap-2 rounded-md border px-3.5 text-sm font-medium transition-colors disabled:opacity-60 whitespace-nowrap shrink-0 ${
                pendingStats.totalMutations > 0
                  ? 'border-teal-700 bg-teal-50 text-teal-900 hover:bg-teal-100'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <RefreshCw
                className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`}
              />
              <span>
                {isSyncing
                  ? '同步中...'
                  : pendingStats.totalMutations > 0
                  ? `同步至試算表 (${pendingStats.totalMutations})`
                  : '從試算表同步'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setEditingTask(null);
                setFormModalOpen(true);
              }}
              className="inline-flex h-10 items-center gap-1.5 rounded-md bg-teal-700 px-4 text-sm font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              <span>新增事項</span>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-6 sm:px-6">
          {/* Exception & Connectivity Banners */}
          {!isOnline && (
            <div className="flex flex-col justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-5 py-3.5 text-sm text-amber-950 sm:flex-row sm:items-center">
              <div className="flex items-start gap-2.5">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  目前處於離線模式：您仍可正常新增、編輯與刪除待辦事項，所有變更已暫存於本機並標示為「待同步」。
                </span>
              </div>
            </div>
          )}

          {!accessToken && isOnline && (
            <div className="flex flex-col justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-5 py-3.5 text-sm text-amber-950 sm:flex-row sm:items-center">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  目前尚未取得 Google Sheets 存取權杖（重新整理或憑證逾時後需重新授權）。本機資料已保留，請重新登入後再手動同步。
                </span>
              </div>
              <GoogleSignInButton
                onClick={handleLogin}
                disabled={isLoggingIn}
                label={isLoggingIn ? '授權中...' : '重新授權 Google'}
                className="shrink-0"
              />
            </div>
          )}

          {syncException && (
            <div className="flex flex-col justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-5 py-3.5 text-sm text-red-950 sm:flex-row sm:items-center">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                <div>
                  <p className="font-medium">{syncException.message}</p>
                  {syncException.detail && (
                    <p className="mt-0.5 text-xs text-red-800/80">
                      詳細訊息：{syncException.detail}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {syncException.code === 'SHEET_NOT_FOUND' && (
                  <button
                    type="button"
                    onClick={() =>
                      setPendingDialog({
                        kind: 'create-sheet',
                        isRecreate: true,
                      })
                    }
                    className="h-9 rounded-md bg-red-700 px-3.5 text-xs font-medium text-white hover:bg-red-800 whitespace-nowrap"
                  >
                    建立新試算表並接續使用
                  </button>
                )}
                {(syncException.code === 'AUTH_EXPIRED' ||
                  syncException.code === 'PERMISSION_DENIED') && (
                  <button
                    type="button"
                    onClick={handleLogin}
                    className="h-9 rounded-md bg-red-700 px-3.5 text-xs font-medium text-white hover:bg-red-800 whitespace-nowrap"
                  >
                    重新登入 Google
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSyncException(null)}
                  className="flex h-9 w-9 items-center justify-center rounded-md text-red-700 hover:bg-red-100"
                  aria-label="關閉錯誤提示"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* First-time Spreadsheet Auto-Creation Onboarding */}
          {accessToken && !workspace.spreadsheet && (
            <section className="flex flex-col justify-between gap-4 rounded-lg border border-teal-200 bg-white px-6 py-5 sm:flex-row sm:items-center">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-900">
                  步驟一：自動建立您的專屬 Google 試算表
                </h2>
                <p className="text-sm text-slate-600">
                  系統將自動建立「SheetTask 待辦事項清單」試算表與標準 9 欄標題列，之後所有同步皆會寫入此試算表。
                </p>
              </div>
              <button
                type="button"
                disabled={isSheetBusy}
                onClick={() =>
                  setPendingDialog({ kind: 'create-sheet', isRecreate: false })
                }
                className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-teal-700 px-4 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="h-4 w-4" />
                <span>{isSheetBusy ? '建立中...' : '立即建立標準試算表'}</span>
              </button>
            </section>
          )}

          {/* Last Sync Summary strip (only when just synced and had activity) */}
          {lastSyncSummary && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-5 py-3 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-slate-900">最近一次同步摘要</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {formatDateTime(lastSyncSummary.syncedAt)}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  新增{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {lastSyncSummary.pushedCreates}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  更新{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {lastSyncSummary.pushedUpdates}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  永久刪除{' '}
                  <strong className="font-mono tabular-nums text-slate-900">
                    {lastSyncSummary.hardDeleted}
                  </strong>
                </span>
                {lastSyncSummary.adoptedRemote > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      遠端較新覆蓋{' '}
                      <strong className="font-mono tabular-nums text-slate-900">
                        {lastSyncSummary.adoptedRemote}
                      </strong>
                    </span>
                  </>
                )}
                {lastSyncSummary.quarantinedCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => setActiveView('quarantine')}
                      className="font-medium text-amber-800 underline underline-offset-2 hover:text-amber-950"
                    >
                      已隔離 {lastSyncSummary.quarantinedCount} 列異常資料（點擊檢視）
                    </button>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLastSyncSummary(null)}
                className="text-slate-400 hover:text-slate-700"
                aria-label="關閉同步摘要"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Flat Single-Elevation KPI Strip */}
          <section
            aria-label="待辦總覽指標"
            className="grid grid-cols-2 divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0"
          >
            <div className="px-5 py-4">
              <p className="text-xs text-slate-500">進行中事項</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                {activeTasks.length}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-slate-500">高優先度待辦</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-red-700">
                {highPriorityActiveCount}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-slate-500">已完成事項</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-700">
                {completedTasks.length}
              </p>
            </div>
            <div className="px-5 py-4">
              <p className="text-xs text-slate-500">待同步變更</p>
              <p
                className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                  pendingStats.totalMutations > 0
                    ? 'text-amber-700'
                    : 'text-slate-900'
                }`}
              >
                {pendingStats.totalMutations}
              </p>
            </div>
          </section>

          {/* Main View Content */}
          {activeView === 'quarantine' ? (
            <QuarantineView
              rows={workspace.quarantinedRows}
              spreadsheet={workspace.spreadsheet}
              isSyncing={isSyncing}
              onRequestDeleteRow={(row) =>
                setPendingDialog({ kind: 'delete-quarantine-row', row })
              }
              onResync={handleManualSyncClick}
            />
          ) : (
            <section className="space-y-4">
              {/* Trash Header Action Bar */}
              {activeView === 'trash' && trashedTasks.length > 0 && (
                <div className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-white px-5 py-3.5 sm:flex-row sm:items-center">
                  <p className="text-sm text-slate-600">
                    回收桶中的事項仍保留在 Google 試算表中（狀態標記為 deleted），您可以隨時還原，或確認永久清空以實體刪除整列。
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingDialog({
                        kind: 'empty-trash',
                        tasks: trashedTasks,
                      })
                    }
                    className="inline-flex h-10 items-center gap-1.5 rounded-md border border-red-300 bg-white px-4 text-sm font-medium text-red-700 transition-colors hover:bg-red-50 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>清空回收桶 ({trashedTasks.length})</span>
                  </button>
                </div>
              )}

              {/* Search, Priority Filter & Sort Toolbar */}
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="relative flex-1 lg:max-w-sm">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜尋標題、分類或備註..."
                    className="h-10 w-full rounded-md border border-slate-300 bg-white pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {/* Priority segmented control */}
                  <div
                    className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-slate-100 p-1"
                    role="group"
                    aria-label="依優先度篩選"
                  >
                    {(['ALL', '高', '中', '低'] as const).map((level) => {
                      const active = priorityFilter === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          onClick={() => setPriorityFilter(level)}
                          className={`h-8 rounded px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                            active
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {level === 'ALL' ? '全部優先度' : `${level}優先`}
                        </button>
                      );
                    })}
                  </div>

                  {/* Pending-only filter */}
                  {pendingStats.pendingUpserts > 0 && (
                    <button
                      type="button"
                      onClick={() => setOnlyPendingFilter((v) => !v)}
                      className={`h-10 rounded-md border px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                        onlyPendingFilter
                          ? 'border-amber-400 bg-amber-50 text-amber-900'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      僅看待同步 ({pendingStats.pendingUpserts})
                    </button>
                  )}

                  {/* Sort selector */}
                  <select
                    aria-label="排序方式"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortOption)}
                    className="h-10 rounded-md border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:border-slate-400"
                  >
                    <option value="dueDate">排序：到期日優先</option>
                    <option value="priority">排序：優先度高至低</option>
                    <option value="updatedAt">排序：最後更新時間</option>
                  </select>
                </div>
              </div>

              {/* High-Density Task List Table */}
              {filteredTasks.length === 0 ? (
                <div className="rounded-lg border border-slate-200 bg-white px-6 py-16 text-center">
                  <h3 className="text-base font-semibold text-slate-900">
                    {searchQuery || priorityFilter !== 'ALL' || selectedCategory !== 'ALL' || onlyPendingFilter
                      ? '找不到符合條件的待辦事項'
                      : activeView === 'trash'
                      ? '回收桶目前是空的'
                      : activeView === 'completed'
                      ? '尚未有已完成的事項'
                      : activeView === 'today'
                      ? '今日沒有到期或逾期的待辦事項'
                      : '尚無待辦事項'}
                  </h3>
                  <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
                    {searchQuery || priorityFilter !== 'ALL' || selectedCategory !== 'ALL' || onlyPendingFilter
                      ? '請嘗試清除搜尋關鍵字或放寬篩選條件。'
                      : activeView === 'trash'
                      ? '刪除的項目會先移至這裡保留，確認永久刪除後才會從 Google 試算表移除。'
                      : '點擊下方按鈕新增第一筆待辦事項，系統會自動檢查空白、重複與日期規則。'}
                  </p>
                  {activeView !== 'trash' &&
                    activeView !== 'completed' &&
                    !searchQuery &&
                    priorityFilter === 'ALL' &&
                    selectedCategory === 'ALL' && (
                      <div className="mt-6">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTask(null);
                            setFormModalOpen(true);
                          }}
                          className="inline-flex h-10 items-center gap-1.5 rounded-md bg-teal-700 px-4 text-sm font-medium text-white hover:bg-teal-800 whitespace-nowrap"
                        >
                          <Plus className="h-4 w-4" />
                          <span>新增第一筆待辦</span>
                        </button>
                      </div>
                    )}
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
                  <div className="hidden grid-cols-[minmax(0,1fr)_96px_112px_124px_108px] items-center gap-4 border-b border-slate-200 bg-slate-50 px-5 py-2.5 text-xs font-medium text-slate-500 md:grid">
                    <span>事項內容</span>
                    <span>分類</span>
                    <span>優先度</span>
                    <span>到期日</span>
                    <span className="text-right">操作</span>
                  </div>

                  <ul className="divide-y divide-slate-200">
                    {filteredTasks.map((task) => {
                      const isOverdue =
                        task.status === 'active' && task.dueDate < today;
                      const isDueToday =
                        task.status === 'active' && task.dueDate === today;
                      const isCompleted = task.status === 'completed';
                      const isDeleted = task.status === 'deleted';

                      return (
                        <li
                          key={task.id}
                          className="grid grid-cols-1 items-start gap-3 px-5 py-3.5 transition-colors hover:bg-slate-50/80 md:grid-cols-[minmax(0,1fr)_96px_112px_124px_108px] md:items-center md:gap-4"
                        >
                          {/* Title & Notes */}
                          <div className="flex min-w-0 items-start gap-3">
                            {!isDeleted && (
                              <button
                                type="button"
                                onClick={() => handleToggleComplete(task)}
                                aria-label={
                                  isCompleted
                                    ? `將「${task.title}」標記為未完成`
                                    : `將「${task.title}」標記為已完成`
                                }
                                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
                                  isCompleted
                                    ? 'border-emerald-600 bg-emerald-600 text-white'
                                    : 'border-slate-300 bg-white hover:border-teal-700'
                                }`}
                              >
                                {isCompleted && <Check className="h-3.5 w-3.5" />}
                              </button>
                            )}

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                <span
                                  className={`text-sm font-medium break-words ${
                                    isCompleted
                                      ? 'text-slate-400 line-through'
                                      : 'text-slate-900'
                                  }`}
                                >
                                  {task.title}
                                </span>
                                {task.pendingSync && (
                                  <span className="text-xs font-medium text-amber-700 whitespace-nowrap">
                                    · 待同步
                                  </span>
                                )}
                              </div>

                              {task.notes && (
                                <p className="mt-1 text-xs leading-relaxed text-slate-600 break-words">
                                  {task.notes}
                                </p>
                              )}

                              {/* Mobile unboxed inline metadata */}
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 md:hidden">
                                <span>{task.category}</span>
                                <span aria-hidden="true">·</span>
                                <span
                                  className={
                                    task.priority === '高'
                                      ? 'font-medium text-red-700'
                                      : task.priority === '中'
                                      ? 'font-medium text-amber-700'
                                      : 'text-slate-600'
                                  }
                                >
                                  {task.priority}優先
                                </span>
                                <span aria-hidden="true">·</span>
                                <span
                                  className={`font-mono tabular-nums ${
                                    isOverdue
                                      ? 'font-medium text-red-700'
                                      : isDueToday
                                      ? 'font-medium text-amber-700'
                                      : ''
                                  }`}
                                >
                                  {task.dueDate}
                                  {isOverdue ? '（已逾期）' : isDueToday ? '（今日）' : ''}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Desktop Category */}
                          <div className="hidden truncate text-xs text-slate-700 md:block">
                            {task.category}
                          </div>

                          {/* Desktop Priority (unboxed semantic text) */}
                          <div className="hidden text-xs md:block">
                            <span
                              className={
                                task.priority === '高'
                                  ? 'font-semibold text-red-700'
                                  : task.priority === '中'
                                  ? 'font-medium text-amber-700'
                                  : 'text-slate-600'
                              }
                            >
                              {task.priority}優先
                            </span>
                          </div>

                          {/* Desktop Due Date */}
                          <div className="hidden md:block">
                            <div
                              className={`font-mono text-xs tabular-nums ${
                                isOverdue
                                  ? 'font-semibold text-red-700'
                                  : isDueToday
                                  ? 'font-semibold text-amber-700'
                                  : 'text-slate-700'
                              }`}
                            >
                              {task.dueDate}
                            </div>
                            {isOverdue && (
                              <div className="text-[11px] font-medium text-red-700">
                                已逾期
                              </div>
                            )}
                            {isDueToday && (
                              <div className="text-[11px] font-medium text-amber-700">
                                今日到期
                              </div>
                            )}
                          </div>

                          {/* Row Actions */}
                          <div className="flex items-center justify-end gap-1">
                            {isDeleted ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleRestoreTask(task)}
                                  className="inline-flex h-9 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-50 whitespace-nowrap"
                                  title="還原至進行中"
                                >
                                  <ArchiveRestore className="h-3.5 w-3.5" />
                                  <span>還原</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPendingDialog({
                                      kind: 'hard-delete-single',
                                      task,
                                    })
                                  }
                                  className="inline-flex h-9 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-red-700 transition-colors hover:bg-red-50 whitespace-nowrap"
                                  title="永久刪除"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  <span>永久刪除</span>
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingTask(task);
                                    setFormModalOpen(true);
                                  }}
                                  className="flex h-9 w-9 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                                  title="編輯事項"
                                  aria-label={`編輯「${task.title}」`}
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleSoftDelete(task)}
                                  className="flex h-9 w-9 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-red-50 hover:text-red-700"
                                  title="移至回收桶"
                                  aria-label={`將「${task.title}」移至回收桶`}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </section>
          )}
        </main>
      </div>

      {/* Create / Edit Task Modal */}
      <TaskFormModal
        open={formModalOpen}
        editingTask={editingTask}
        existingTasks={workspace.tasks}
        customCategories={allCategories}
        onClose={() => {
          setFormModalOpen(false);
          setEditingTask(null);
        }}
        onSubmit={handleSaveTask}
      />

      {/* Explicit Confirmation Modal for ALL Google Sheets Mutations / Deletions */}
      <ConfirmDialog
        open={pendingDialog !== null}
        title={
          pendingDialog?.kind === 'create-sheet'
            ? pendingDialog.isRecreate
              ? '確認建立全新 Google 試算表？'
              : '確認自動建立專屬 Google 試算表？'
            : pendingDialog?.kind === 'sync-write'
            ? '確認將變更同步寫入 Google Sheets？'
            : pendingDialog?.kind === 'hard-delete-single'
            ? '確認永久刪除這筆待辦事項？'
            : pendingDialog?.kind === 'empty-trash'
            ? `確認永久清空回收桶（共 ${pendingDialog.tasks.length} 筆）？`
            : pendingDialog?.kind === 'delete-quarantine-row'
            ? `確認從試算表移除第 ${pendingDialog.row.rowNumber} 列異常資料？`
            : ''
        }
        description={
          pendingDialog?.kind === 'create-sheet'
            ? pendingDialog.isRecreate
              ? '系統將在您的 Google 帳號中建立一份全新的標準試算表，並將現有本機待辦事項標記為待同步，以便您重新寫入。'
              : '系統將在您的 Google 帳號中自動建立一份名為「SheetTask 待辦事項清單」的標準試算表（含 Tasks 分頁與 9 欄標題列）。'
            : pendingDialog?.kind === 'sync-write'
            ? '本次同步會先讀取 Google 試算表最新狀態，依「最後更新時間」自動合併衝突並隔離格式異常列，再將以下本機變更寫入 Google Sheets：'
            : pendingDialog?.kind === 'hard-delete-single'
            ? `確定要永久刪除「${pendingDialog.task.title}」嗎？此操作將會從 Google 試算表實體移除對應資料列，刪除後無法復原。`
            : pendingDialog?.kind === 'empty-trash'
            ? `確定要永久清空回收桶中的全部 ${pendingDialog.tasks.length} 筆事項嗎？這些項目將會從 Google 試算表實體移除整列，且無法復原。`
            : pendingDialog?.kind === 'delete-quarantine-row'
            ? `確定要從 Google 試算表實體刪除第 ${pendingDialog.row.rowNumber} 列嗎？此操作無法復原。`
            : ''
        }
        details={
          pendingDialog?.kind === 'sync-write'
            ? [
                `• 待新增或更新至試算表：${pendingDialog.upserts} 筆`,
                `• 待從試算表實體刪除整列：${pendingDialog.hardDeletes} 筆`,
                `• 目標試算表：${workspace.spreadsheet?.spreadsheetTitle ?? ''}`,
              ]
            : pendingDialog?.kind === 'empty-trash'
            ? pendingDialog.tasks
                .slice(0, 6)
                .map((t) => `• ${t.title}（到期日 ${t.dueDate}）`)
                .concat(
                  pendingDialog.tasks.length > 6
                    ? [`• 以及其餘 ${pendingDialog.tasks.length - 6} 筆事項`]
                    : []
                )
            : pendingDialog?.kind === 'delete-quarantine-row'
            ? pendingDialog.row.reasons.map((r) => `• ${r}`)
            : undefined
        }
        confirmLabel={
          pendingDialog?.kind === 'create-sheet'
            ? '確認建立試算表'
            : pendingDialog?.kind === 'sync-write'
            ? '確認寫入並同步'
            : '確認永久刪除'
        }
        tone={
          pendingDialog?.kind === 'hard-delete-single' ||
          pendingDialog?.kind === 'empty-trash' ||
          pendingDialog?.kind === 'delete-quarantine-row'
            ? 'danger'
            : 'primary'
        }
        loading={isSyncing || isSheetBusy}
        onCancel={() => setPendingDialog(null)}
        onConfirm={() => {
          if (!pendingDialog) return;
          if (pendingDialog.kind === 'create-sheet') {
            void executeCreateSpreadsheet(pendingDialog.isRecreate);
          } else if (pendingDialog.kind === 'sync-write') {
            setPendingDialog(null);
            void performSyncNow({ allowRemoteWrites: true });
          } else if (pendingDialog.kind === 'hard-delete-single') {
            void executeConfirmedHardDelete([pendingDialog.task]);
          } else if (pendingDialog.kind === 'empty-trash') {
            void executeConfirmedHardDelete(pendingDialog.tasks);
          } else if (pendingDialog.kind === 'delete-quarantine-row') {
            void executeDeleteQuarantinedRow(pendingDialog.row);
          }
        }}
      />

      {/* Floating Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-4 z-50 flex max-w-md items-center gap-3 rounded-lg border border-slate-200 bg-slate-900 px-4 py-3 text-sm text-white shadow-lg"
        >
          <span className="leading-snug">{toast.text}</span>
          {toast.undoTaskId && (
            <button
              type="button"
              onClick={() => handleUndoSoftDelete(toast.undoTaskId!)}
              className="rounded px-2 py-1 text-xs font-semibold text-teal-300 hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              復原
            </button>
          )}
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white shrink-0"
            aria-label="關閉通知"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}
