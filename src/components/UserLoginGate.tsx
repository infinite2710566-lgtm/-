import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  UserPlus,
} from 'lucide-react';
import { AppUserSession, SpreadsheetMeta } from '../types/todo';
import {
  AppAuthError,
  initUsersTab,
  inspectUsersTab,
  loginAppUser,
  registerAppUser,
  UsersTabInspection,
} from '../lib/appAuthApi';
import { createStandardSpreadsheet, SheetsApiError } from '../lib/sheetsApi';
import { downloadProjectPlanMarkdown } from '../lib/exportPlanMarkdown';
import { GoogleSignInButton } from './GoogleSignInButton';
import { ConfirmDialog } from './ConfirmDialog';

interface UserLoginGateProps {
  googleEmail: string;
  googleAccessToken: string | null;
  isLoggingInGoogle: boolean;
  initialStudentId: string;
  initialSpreadsheet: SpreadsheetMeta | null;
  onReauthGoogle: () => void;
  onDisconnectGoogle: () => void;
  onConnectionChange: (
    studentId: string,
    spreadsheet: SpreadsheetMeta | null
  ) => void;
  onAuthenticated: (params: {
    sessionToken: string;
    appUser: AppUserSession;
    spreadsheet: SpreadsheetMeta;
    studentId: string;
  }) => void;
}

type GateConfirmAction =
  | { kind: 'create-sheet'; studentId: string }
  | { kind: 'init-users-tab'; studentId: string; spreadsheetId: string }
  | {
      kind: 'register-user';
      studentId: string;
      spreadsheetId: string;
      username: string;
      displayName: string;
      password: string;
    };

const STUDENT_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

export const UserLoginGate: React.FC<UserLoginGateProps> = ({
  googleEmail,
  googleAccessToken,
  isLoggingInGoogle,
  initialStudentId,
  initialSpreadsheet,
  onReauthGoogle,
  onDisconnectGoogle,
  onConnectionChange,
  onAuthenticated,
}) => {
  const [studentId, setStudentId] = useState(initialStudentId);
  const [spreadsheet, setSpreadsheet] = useState<SpreadsheetMeta | null>(
    initialSpreadsheet
  );
  const [sheetInput, setSheetInput] = useState(
    initialSpreadsheet?.spreadsheetId ?? ''
  );
  const [showSheetInput, setShowSheetInput] = useState(!initialSpreadsheet);

  const [inspection, setInspection] = useState<UsersTabInspection | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [confirmAction, setConfirmAction] = useState<GateConfirmAction | null>(
    null
  );
  const [confirmLoading, setConfirmLoading] = useState(false);

  const trimmedStudentId = studentId.trim();
  const isStudentIdValid = STUDENT_ID_RE.test(trimmedStudentId);
  const targetTabLabel = trimmedStudentId
    ? `${trimmedStudentId}_users`
    : '${StudentId}_users';

  useEffect(() => {
    setStudentId(initialStudentId);
  }, [initialStudentId]);

  useEffect(() => {
    setSpreadsheet(initialSpreadsheet);
    if (initialSpreadsheet) {
      setSheetInput(initialSpreadsheet.spreadsheetId);
      setShowSheetInput(false);
    }
  }, [initialSpreadsheet]);

  const runInspect = async (
    targetSpreadsheetId: string,
    targetStudentId: string
  ) => {
    if (!googleAccessToken) {
      setConnectionError('請先重新授權 Google 帳號以連線試算表。');
      return;
    }
    if (!STUDENT_ID_RE.test(targetStudentId.trim())) {
      setConnectionError(
        '請先輸入有效的學號（StudentId，僅允許英數字、底線或連字號）。'
      );
      return;
    }
    if (!targetSpreadsheetId.trim()) {
      setConnectionError('請輸入 Google 試算表 ID／網址，或點擊自動建立標準試算表。');
      return;
    }

    setInspecting(true);
    setConnectionError(null);
    setAuthError(null);
    try {
      const result = await inspectUsersTab({
        googleAccessToken,
        spreadsheetId: targetSpreadsheetId.trim(),
        studentId: targetStudentId.trim(),
      });
      setInspection(result);
      setSpreadsheet(result.spreadsheet);
      setSheetInput(result.spreadsheet.spreadsheetId);
      setShowSheetInput(false);
      onConnectionChange(targetStudentId.trim(), result.spreadsheet);
      if (result.exists && result.userCount === 0) {
        setMode('register');
      }
    } catch (err) {
      setInspection(null);
      setConnectionError(
        err instanceof Error ? err.message : '無法檢查試算表分頁狀態。'
      );
    } finally {
      setInspecting(false);
    }
  };

  // Auto-inspect once when both token, studentId, and spreadsheet are ready
  useEffect(() => {
    if (
      googleAccessToken &&
      initialSpreadsheet?.spreadsheetId &&
      STUDENT_ID_RE.test(initialStudentId.trim()) &&
      !inspection &&
      !inspecting
    ) {
      void runInspect(initialSpreadsheet.spreadsheetId, initialStudentId.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [googleAccessToken]);

  const handleRequestCreateSheet = () => {
    setConnectionError(null);
    if (!googleAccessToken) {
      setConnectionError('請先重新授權 Google 帳號。');
      return;
    }
    if (!isStudentIdValid) {
      setConnectionError(
        '請先輸入您的學號（StudentId），系統將同步為您建立 Tasks 與 ${StudentId}_users 分頁。'
      );
      return;
    }
    setConfirmAction({ kind: 'create-sheet', studentId: trimmedStudentId });
  };

  const handleRequestInitUsersTab = () => {
    setConnectionError(null);
    if (!googleAccessToken || !spreadsheet) return;
    if (!isStudentIdValid) {
      setConnectionError('請先輸入有效的學號（StudentId）。');
      return;
    }
    setConfirmAction({
      kind: 'init-users-tab',
      studentId: trimmedStudentId,
      spreadsheetId: spreadsheet.spreadsheetId,
    });
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    if (!googleAccessToken) {
      setAuthError('請先重新授權 Google 帳號以存取試算表。');
      return;
    }
    if (!isStudentIdValid) {
      setAuthError('請先在左側設定有效的學號（StudentId）。');
      return;
    }
    const activeSheetId = spreadsheet?.spreadsheetId || sheetInput.trim();
    if (!activeSheetId) {
      setAuthError('請先連結既有試算表或建立新的標準試算表。');
      return;
    }

    const cleanUsername = username.trim();
    if (!cleanUsername) {
      setAuthError('請輸入使用者帳號。');
      return;
    }
    if (!password) {
      setAuthError('請輸入密碼。');
      return;
    }

    if (mode === 'register') {
      if (password.length < 6) {
        setAuthError('註冊密碼長度至少需要 6 個字元。');
        return;
      }
      if (password !== confirmPassword) {
        setAuthError('兩次輸入的密碼不一致。');
        return;
      }
      setConfirmAction({
        kind: 'register-user',
        studentId: trimmedStudentId,
        spreadsheetId: activeSheetId,
        username: cleanUsername,
        displayName: displayName.trim() || cleanUsername,
        password,
      });
      return;
    }

    // Login mode (read-only verification on server against ${StudentId}_users)
    setSubmitting(true);
    try {
      const targetSheet =
        spreadsheet ??
        (
          await inspectUsersTab({
            googleAccessToken,
            spreadsheetId: activeSheetId,
            studentId: trimmedStudentId,
          })
        ).spreadsheet;

      const res = await loginAppUser({
        googleAccessToken,
        spreadsheetId: targetSheet.spreadsheetId,
        studentId: trimmedStudentId,
        username: cleanUsername,
        password,
      });

      onConnectionChange(trimmedStudentId, targetSheet);
      onAuthenticated({
        sessionToken: res.sessionToken,
        appUser: res.appUser,
        spreadsheet: targetSheet,
        studentId: trimmedStudentId,
      });
    } catch (err) {
      if (err instanceof AppAuthError && err.code === 'USERS_TAB_NOT_FOUND') {
        setInspection((prev) =>
          prev ? { ...prev, exists: false, userCount: 0 } : null
        );
      }
      setAuthError(
        err instanceof Error ? err.message : '登入失敗，請稍後再試。'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction || !googleAccessToken) {
      setConfirmAction(null);
      return;
    }

    setConfirmLoading(true);
    setConnectionError(null);
    setAuthError(null);

    try {
      if (confirmAction.kind === 'create-sheet') {
        const meta = await createStandardSpreadsheet(
          googleAccessToken,
          'SheetTask 待辦事項清單',
          confirmAction.studentId
        );
        setSpreadsheet(meta);
        setSheetInput(meta.spreadsheetId);
        setShowSheetInput(false);
        onConnectionChange(confirmAction.studentId, meta);
        setInspection({
          exists: true,
          usersTabTitle: `${confirmAction.studentId}_users`,
          userCount: 0,
          spreadsheet: meta,
        });
        setMode('register');
        setConfirmAction(null);
      } else if (confirmAction.kind === 'init-users-tab') {
        await initUsersTab({
          googleAccessToken,
          spreadsheetId: confirmAction.spreadsheetId,
          studentId: confirmAction.studentId,
        });
        setConfirmAction(null);
        await runInspect(confirmAction.spreadsheetId, confirmAction.studentId);
        setMode('register');
      } else if (confirmAction.kind === 'register-user') {
        const targetSheet =
          spreadsheet ??
          (
            await inspectUsersTab({
              googleAccessToken,
              spreadsheetId: confirmAction.spreadsheetId,
              studentId: confirmAction.studentId,
            })
          ).spreadsheet;

        const res = await registerAppUser({
          googleAccessToken,
          spreadsheetId: targetSheet.spreadsheetId,
          studentId: confirmAction.studentId,
          username: confirmAction.username,
          displayName: confirmAction.displayName,
          password: confirmAction.password,
        });

        setConfirmAction(null);
        onConnectionChange(confirmAction.studentId, targetSheet);
        onAuthenticated({
          sessionToken: res.sessionToken,
          appUser: res.appUser,
          spreadsheet: targetSheet,
          studentId: confirmAction.studentId,
        });
      }
    } catch (err) {
      setConfirmAction(null);
      const message =
        err instanceof SheetsApiError || err instanceof AppAuthError
          ? err.message
          : err instanceof Error
          ? err.message
          : '操作失敗，請稍後再試。';
      if (confirmAction.kind === 'register-user') {
        setAuthError(message);
      } else {
        setConnectionError(message);
      }
    } finally {
      setConfirmLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-6">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            SheetTask
          </span>

          <div className="flex items-center gap-3 text-xs text-slate-600">
            <span className="hidden truncate md:inline">{googleEmail}</span>
            <button
              type="button"
              onClick={() =>
                downloadProjectPlanMarkdown({
                  studentId: trimmedStudentId,
                  spreadsheet,
                })
              }
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>下載計畫案 (.md)</span>
            </button>
            <button
              type="button"
              onClick={onDisconnectGoogle}
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>切換 Google 帳號</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6 py-10 lg:py-16">
        <div className="mb-8 max-w-2xl">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 [text-wrap:balance] sm:text-3xl">
            使用者登入驗證
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            僅限已通過試算表{' '}
            <code className="font-mono font-medium text-slate-900">
              {targetTabLabel}
            </code>{' '}
            分頁驗證的使用者，才可進入並操作待辦事項應用程式。
          </p>
        </div>

        {!googleAccessToken && (
          <div className="mb-6 flex flex-col justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50 px-5 py-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5 text-sm text-amber-950">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>
                重新整理頁面後需重新授權 Google Sheets 存取權杖，才能連線至試算表驗證帳號。
              </span>
            </div>
            <GoogleSignInButton
              onClick={onReauthGoogle}
              disabled={isLoggingInGoogle}
              label={isLoggingInGoogle ? '授權中...' : '重新授權 Google'}
              className="shrink-0"
            />
          </div>
        )}

        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
          {/* Left Column: StudentId & Spreadsheet Source Configuration */}
          <section className="rounded-lg border border-slate-200 bg-white lg:col-span-5">
            <div className="border-b border-slate-200 px-6 py-4">
              <h2 className="text-sm font-semibold text-slate-900">
                步驟 1：驗證來源設定
              </h2>
            </div>

            <div className="space-y-5 p-6">
              {/* StudentId input */}
              <div>
                <label
                  htmlFor="student-id-input"
                  className="mb-1.5 block text-sm font-medium text-slate-800"
                >
                  學號（StudentId） <span className="text-red-600">*</span>
                </label>
                <input
                  id="student-id-input"
                  type="text"
                  value={studentId}
                  onChange={(e) => {
                    setStudentId(e.target.value);
                    setInspection(null);
                    setConnectionError(null);
                  }}
                  placeholder="例如：S112001 或 A1105501"
                  maxLength={32}
                  className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 hover:border-slate-400"
                />
                <p className="mt-1.5 text-xs text-slate-500">
                  驗證分頁名稱：
                  <span className="font-mono font-medium text-slate-800">
                    {targetTabLabel}
                  </span>
                </p>
              </div>

              {/* Spreadsheet link or create */}
              <div className="space-y-2.5 border-t border-slate-200 pt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-slate-800">
                    Google 試算表來源
                  </span>
                  {spreadsheet && (
                    <button
                      type="button"
                      onClick={() => setShowSheetInput((v) => !v)}
                      className="text-xs font-medium text-teal-700 hover:text-teal-900 hover:underline whitespace-nowrap"
                    >
                      {showSheetInput ? '返回目前試算表' : '更換試算表'}
                    </button>
                  )}
                </div>

                {spreadsheet && !showSheetInput ? (
                  <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                    <div className="flex items-center gap-2 font-medium text-slate-900">
                      <FileSpreadsheet className="h-4 w-4 shrink-0 text-teal-700" />
                      <span className="truncate">
                        {spreadsheet.spreadsheetTitle}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-slate-500">
                      {spreadsheet.spreadsheetId}
                    </p>
                    <a
                      href={spreadsheet.spreadsheetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-flex items-center gap-1 font-medium text-teal-700 hover:underline"
                    >
                      <span>在 Google Sheets 開啟</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={sheetInput}
                      onChange={(e) => {
                        setSheetInput(e.target.value);
                        setInspection(null);
                      }}
                      placeholder="貼上既有 Google 試算表網址或 ID"
                      className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={
                      inspecting ||
                      !googleAccessToken ||
                      !isStudentIdValid ||
                      (!spreadsheet && !sheetInput.trim())
                    }
                    onClick={() =>
                      void runInspect(
                        showSheetInput
                          ? sheetInput.trim()
                          : spreadsheet?.spreadsheetId || sheetInput.trim(),
                        trimmedStudentId
                      )
                    }
                    className="inline-flex h-10 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${inspecting ? 'animate-spin' : ''}`}
                    />
                    <span>檢查分頁狀態</span>
                  </button>

                  <button
                    type="button"
                    disabled={!googleAccessToken || !isStudentIdValid}
                    onClick={handleRequestCreateSheet}
                    className="inline-flex h-10 items-center gap-1.5 rounded-md border border-teal-700 bg-teal-50 px-3.5 text-xs font-medium text-teal-900 transition-colors hover:bg-teal-100 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>自動建立標準試算表</span>
                  </button>
                </div>
              </div>

              {/* Inspection Result */}
              {inspection && (
                <div
                  className={`rounded-md border px-4 py-3 text-xs leading-relaxed ${
                    inspection.exists
                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                      : 'border-amber-200 bg-amber-50/80 text-amber-950'
                  }`}
                >
                  {inspection.exists ? (
                    <div className="flex items-start gap-2">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                      <div>
                        <p className="font-medium">
                          已驗證來源分頁：
                          <span className="font-mono">
                            {inspection.usersTabTitle}
                          </span>
                        </p>
                        <p className="mt-0.5 text-emerald-900/90">
                          目前共有{' '}
                          <span className="font-mono font-semibold tabular-nums">
                            {inspection.userCount}
                          </span>{' '}
                          筆已註冊使用者帳號。
                          {inspection.userCount === 0
                            ? '請先於右側「註冊新帳號」建立首位使用者。'
                            : '請於右側輸入帳號密碼登入。'}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-start gap-2">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                        <div>
                          <p className="font-medium">
                            試算表中尚無{' '}
                            <span className="font-mono">
                              {inspection.usersTabTitle}
                            </span>{' '}
                            分頁
                          </p>
                          <p className="mt-0.5 text-amber-900/90">
                            請確認學號是否正確，或點擊下方按鈕於此試算表建立標準{' '}
                            <span className="font-mono">
                              {inspection.usersTabTitle}
                            </span>{' '}
                            分頁。
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleRequestInitUsersTab}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-slate-900 px-3 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>建立 {inspection.usersTabTitle} 分頁</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {connectionError && (
                <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                  <span>{connectionError}</span>
                </div>
              )}
            </div>
          </section>

          {/* Right Column: Login & Registration Form */}
          <section className="rounded-lg border border-slate-200 bg-white lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
              <h2 className="text-sm font-semibold text-slate-900">
                步驟 2：帳號驗證登入
              </h2>
              <div
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-100 p-1"
                role="tablist"
                aria-label="登入或註冊切換"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => {
                    setMode('login');
                    setAuthError(null);
                  }}
                  className={`inline-flex h-8 items-center gap-1.5 rounded px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === 'login'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>使用者登入</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'register'}
                  onClick={() => {
                    setMode('register');
                    setAuthError(null);
                  }}
                  className={`inline-flex h-8 items-center gap-1.5 rounded px-3 text-xs font-medium transition-colors whitespace-nowrap ${
                    mode === 'register'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>註冊新帳號</span>
                </button>
              </div>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-5 p-6" noValidate>
              <div>
                <label
                  htmlFor="app-username"
                  className="mb-1.5 block text-sm font-medium text-slate-800"
                >
                  帳號（Username） <span className="text-red-600">*</span>
                </label>
                <input
                  id="app-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="輸入使用者帳號（英數字或 Email）"
                  maxLength={64}
                  className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400"
                />
              </div>

              {mode === 'register' && (
                <div>
                  <label
                    htmlFor="app-displayname"
                    className="mb-1.5 block text-sm font-medium text-slate-800"
                  >
                    顯示名稱（選填）
                  </label>
                  <input
                    id="app-displayname"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="例如：王小明"
                    maxLength={40}
                    className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="app-password"
                  className="mb-1.5 block text-sm font-medium text-slate-800"
                >
                  密碼 <span className="text-red-600">*</span>
                </label>
                <input
                  id="app-password"
                  type="password"
                  autoComplete={
                    mode === 'login' ? 'current-password' : 'new-password'
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === 'register'
                      ? '至少 6 個字元（伺服器加鹽雜湊儲存）'
                      : '輸入密碼'
                  }
                  maxLength={128}
                  className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400"
                />
              </div>

              {mode === 'register' && (
                <div>
                  <label
                    htmlFor="app-confirm-password"
                    className="mb-1.5 block text-sm font-medium text-slate-800"
                  >
                    確認密碼 <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="app-confirm-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="再次輸入相同密碼"
                    maxLength={128}
                    className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 hover:border-slate-400"
                  />
                </div>
              )}

              {authError && (
                <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                  <span>{authError}</span>
                </div>
              )}

              <div className="flex flex-col gap-3 pt-1 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-slate-500">
                  驗證分頁：
                  <span className="font-mono text-slate-800">
                    {targetTabLabel}
                  </span>
                </p>
                <button
                  type="submit"
                  disabled={submitting || !googleAccessToken}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-teal-700 px-5 text-sm font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                >
                  {submitting && <RefreshCw className="h-4 w-4 animate-spin" />}
                  <span>
                    {mode === 'login'
                      ? submitting
                        ? '驗證中...'
                        : '登入待辦事項系統'
                      : '註冊並登入'}
                  </span>
                </button>
              </div>
            </form>
          </section>
        </div>
      </main>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.kind === 'create-sheet'
            ? '確認自動建立標準試算表？'
            : confirmAction?.kind === 'init-users-tab'
            ? `確認建立「${confirmAction.studentId}_users」分頁？`
            : confirmAction?.kind === 'register-user'
            ? `確認將帳號「${confirmAction.username}」寫入試算表？`
            : ''
        }
        description={
          confirmAction?.kind === 'create-sheet'
            ? `系統將在您的 Google 帳號中建立一份全新試算表，並自動建立「Tasks」待辦分頁與「${confirmAction.studentId}_users」使用者驗證分頁。`
            : confirmAction?.kind === 'init-users-tab'
            ? `系統將在目前連接的試算表中新增「${confirmAction.studentId}_users」分頁，並寫入標準欄位標題（username, passwordHash, displayName, role, status, createdAt）。`
            : confirmAction?.kind === 'register-user'
            ? `系統將於伺服器端以加鹽雜湊加密密碼後，把新帳號資料新增至試算表的「${confirmAction.studentId}_users」分頁中。`
            : ''
        }
        confirmLabel={
          confirmAction?.kind === 'create-sheet'
            ? '確認建立試算表'
            : confirmAction?.kind === 'init-users-tab'
            ? '確認建立分頁'
            : '確認註冊並寫入'
        }
        loading={confirmLoading}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => void executeConfirmedAction()}
      />
    </div>
  );
};
