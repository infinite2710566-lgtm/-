import {
  AppUserSession,
  QuarantinedRow,
  SpreadsheetMeta,
  Task,
} from '../types/todo';
import { getTodayDateString } from './validation';

export interface PlanExportContext {
  studentId?: string;
  appUser?: AppUserSession | null;
  spreadsheet?: SpreadsheetMeta | null;
  tasks?: Task[];
  quarantinedRows?: QuarantinedRow[];
  lastSyncedAt?: string | null;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function buildProjectPlanMarkdown(ctx: PlanExportContext = {}): string {
  const today = getTodayDateString();
  const generatedAt = new Date().toLocaleString('zh-TW', { hour12: false });
  const studentIdLabel =
    ctx.appUser?.studentId || ctx.studentId?.trim() || '${StudentId}';
  const usersTabLabel = `${studentIdLabel}_users`;

  const tasks = ctx.tasks ?? [];
  const activeTasks = tasks.filter((t) => t.status === 'active');
  const completedTasks = tasks.filter((t) => t.status === 'completed');
  const trashedTasks = tasks.filter((t) => t.status === 'deleted');
  const pendingCount = tasks.filter((t) => t.pendingSync).length;
  const quarantined = ctx.quarantinedRows ?? [];

  const lines: string[] = [
    '# SheetTask — Google Sheets 待辦事項清單專案計畫案',
    '',
    `- **產出日期**：${generatedAt}`,
    '- **開發環境**：Google AI Studio + Google Sheets API v4 + React / TypeScript + Express',
    `- **使用者驗證來源分頁**：\`${usersTabLabel}\``,
    ...(ctx.spreadsheet
      ? [
          `- **目前連結試算表**：${ctx.spreadsheet.spreadsheetTitle}（ID: \`${ctx.spreadsheet.spreadsheetId}\`）`,
          `- **待辦分頁名稱**：\`${ctx.spreadsheet.sheetTitle}\``,
        ]
      : ['- **試算表模式**：系統自動建立標準試算表（含 `Tasks` 與 `${StudentId}_users` 分頁）']),
    ...(ctx.appUser
      ? [
          `- **目前登入使用者**：${ctx.appUser.displayName}（\`@${ctx.appUser.username}\`，角色：${ctx.appUser.role}）`,
        ]
      : []),
    '',
    '---',
    '',
    '## 1. 專案目標與核心架構',
    '',
    '本專案旨在打造一套串接 Google Sheets API 的嚴謹待辦事項管理應用程式（SheetTask）。所有資料皆直接保存於使用者的 Google 試算表中，並在介面與同步層完整處理輸入驗證、軟刪除／永久刪除、離線暫存佇列、衝突合併、異常格式隔離，以及 `${StudentId}_users` 使用者登入權限控管。',
    '',
    '### 系統分層設計',
    '',
    '1. **Google Workspace 授權層（前端 Firebase Auth）**：僅請求最小必要權限（Google Sheets 讀寫），存取權杖僅保留於記憶體中，不寫入 `localStorage` 或 `sessionStorage`。',
    '2. **使用者驗證閘道（Express 後端 `/api/auth/*`）**：以試算表 `${StudentId}_users` 分頁作為唯一驗證來源；新帳號密碼於伺服器端採用 `scrypt` 加鹽雜湊加密，並核發具時效性的記憶體 Bearer Session 權杖。只有完成登入驗證的使用者才能進入待辦事項應用程式。',
    '3. **離線暫存與最後更新時間同步引擎（Last-Write-Wins）**：本機操作先寫入依帳號隔離的本機暫存佇列並標記「待同步」，由使用者手動觸發同步並經確認視窗後才寫回 Google Sheets。',
    '',
    '---',
    '',
    '## 2. 五項核心需求與例外處理規格',
    '',
    '| 編號 | 設計面向 | 確認採用方案 | 例外處理方式 |',
    '| --- | --- | --- | --- |',
    '| 01 | Google 試算表來源 | 自動建立專屬標準試算表（亦支援登入時連結既有試算表） | 自動建立 `Tasks` 與 `${StudentId}_users` 分頁及標題列；若標題列遭外部修改，隔離提示並於確認同步時自動修復 |',
    '| 02 | 欄位與輸入驗證 | 完整欄位：標題、優先度（高/中/低）、到期日、分類標籤、備註、完成狀態 | 嚴格阻擋：空白／全空格標題、與進行中項目重複的標題、早於今天的到期日 |',
    '| 03 | 刪除與誤刪保護 | 軟刪除移入回收桶（可還原）＋ 回收桶內手動確認「永久刪除／清空」 | 一般刪除僅更新狀態為 `deleted`；確認永久刪除後，由列號大至小依序呼叫 `deleteDimension` 實體移除整列 |',
    '| 04 | API 與離線例外 | 離線暫存佇列 ＋ 恢復連線後手動確認同步 | 遇斷線、401 憑證過期、403 權限不足、404 試算表被刪、429 速率上限時保留本機變更，並顯示對應恢復引導 |',
    '| 05 | 外部手動編輯衝突 | 依 `updatedAt` 最後更新時間自動合併（較新者勝出） | 若試算表某列欄位格式被改壞或 ID 重複，自動隔離至「異常資料隔離區」提示列號與錯誤原因，不影響主清單 |',
    '',
    '---',
    '',
    '## 3. Google Sheets 資料結構設計',
    '',
    '### 3.1 待辦事項分頁（`Tasks`）',
    '',
    '| 欄位 | 類型／允許值 | 說明 |',
    '| --- | --- | --- |',
    '| `id` | UUID 字串 | 任務唯一識別碼 |',
    '| `title` | 非空字串 | 事項標題（進行中項目不可重複） |',
    '| `priority` | `高` / `中` / `低` | 優先度等級 |',
    '| `dueDate` | `YYYY-MM-DD` | 到期日（新增／修改不可早於今日） |',
    '| `category` | 字串 | 分類標籤（支援預設與自訂分類） |',
    '| `notes` | 字串（選填） | 補充備註說明 |',
    '| `status` | `active` / `completed` / `deleted` | 任務狀態（軟刪除為 `deleted`） |',
    '| `createdAt` | ISO 8601 時間戳 | 建立時間 |',
    '| `updatedAt` | ISO 8601 時間戳 | 最後更新時間（作為同步合併依據） |',
    '',
    `### 3.2 使用者驗證分頁（\`${usersTabLabel}\`）`,
    '',
    '| 欄位 | 類型／說明 |',
    '| --- | --- |',
    '| `username` | 登入帳號（2–64 字元，大小寫不重複） |',
    '| `passwordHash` | 伺服器端 `scrypt` 隨機加鹽雜湊密碼（支援相容手動輸入列並於伺服器端常數時間比對） |',
    '| `displayName` | 使用者顯示名稱 |',
    '| `role` | 角色（首位註冊者為 `admin`，其餘為 `member`） |',
    '| `status` | 帳號狀態（`active` 啟用；`disabled` / `inactive` / `停用` 則禁止登入） |',
    '| `createdAt` | 建立時間（ISO 8601） |',
    '',
    '---',
    '',
    '## 4. 安全防護與操作確認機制',
    '',
    '- **存取閘道保護**：未完成 `${StudentId}_users` 驗證前，無法瀏覽或操作任何待辦事項資料；每次同步前皆於伺服器重新驗證工作階段權杖。',
    '- **寫入／刪除二次確認**：凡涉及對 Google Sheets 寫入或刪除的操作（自動建立試算表、建立 `${StudentId}_users` 分頁、註冊寫入新使用者、同步寫入變更、永久刪除／清空回收桶、移除異常列），皆必須經由明確的確認視窗核准後才會執行。',
    '- **防注入與輸入淨化**：嚴格驗證學號、試算表 ID 與帳號格式，並於寫入試算表時採用 `RAW` 模式避免試算表公式注入。',
    '',
    '---',
    '',
    '## 5. 例外情境對應表',
    '',
    '1. **輸入空白標題／重複進行中標題／早於今日之到期日**：表單即時攔截並顯示明確錯誤提示，不允許送出。',
    '2. **從回收桶還原或重新開啟已完成事項時發生標題重複**：系統阻擋操作並提示衝突項目名稱。',
    '3. **網路離線或 Google Sheets API 429／5xx 錯誤**：操作安全保留於本機佇列並標記「待同步」，連網後手動同步即可補寫。',
    '4. **Google 存取權杖過期（401）**：保留所有本機暫存變更，顯示一鍵重新授權按鈕。',
    '5. **試算表於 Google Drive 被刪除（404）**：保留所有本機資料，提供確認後重建新試算表並重新寫入流程。',
    '6. **試算表遭外部手動改壞欄位或重複 ID**：自動隔離至「異常資料隔離區」，清楚列出試算表列號、原始欄位與異常原因。',
    '7. **找不到 `${StudentId}_users` 分頁或帳號停用**：登入介面明確提示錯誤原因，並提供確認後一鍵建立標準 `${StudentId}_users` 分頁功能。',
  ];

  if (ctx.appUser || tasks.length > 0 || quarantined.length > 0) {
    lines.push(
      '',
      '---',
      '',
      '## 6. 目前工作區資料快照',
      '',
      `- **快照日期**：${today}`,
      `- **上次同步時間**：${ctx.lastSyncedAt ?? '尚未同步'}`,
      `- **進行中事項**：${activeTasks.length} 筆`,
      `- **已完成事項**：${completedTasks.length} 筆`,
      `- **回收桶事項**：${trashedTasks.length} 筆`,
      `- **待同步本機變更**：${pendingCount} 筆`,
      `- **隔離異常列**：${quarantined.length} 列`
    );

    if (tasks.length > 0) {
      lines.push(
        '',
        '### 待辦事項明細',
        '',
        '| 狀態 | 優先度 | 標題 | 分類 | 到期日 | 備註 | 同步狀態 |',
        '| --- | --- | --- | --- | --- | --- | --- |'
      );
      const statusText: Record<Task['status'], string> = {
        active: '進行中',
        completed: '已完成',
        deleted: '回收桶',
      };
      for (const task of tasks) {
        lines.push(
          `| ${statusText[task.status]} | ${task.priority} | ${escapeMarkdownCell(task.title)} | ${escapeMarkdownCell(task.category)} | ${task.dueDate} | ${escapeMarkdownCell(task.notes || '—')} | ${task.pendingSync ? '待同步' : '已同步'} |`
        );
      }
    }

    if (quarantined.length > 0) {
      lines.push('', '### 異常資料隔離清單', '');
      for (const q of quarantined) {
        lines.push(`- **第 ${q.rowNumber} 列**：${q.reasons.join('；')}`);
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function downloadProjectPlanMarkdown(ctx: PlanExportContext = {}): void {
  const markdown = buildProjectPlanMarkdown(ctx);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const dateStamp = getTodayDateString().replace(/-/g, '');
  const link = document.createElement('a');
  link.href = url;
  link.download = `SheetTask-待辦事項計畫案-${dateStamp}.md`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
