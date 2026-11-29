import { Priority, QuarantinedRow, Task, TaskFormValues, TaskStatus } from '../types/todo';

export const ALLOWED_PRIORITIES: readonly Priority[] = ['高', '中', '低'] as const;
export const ALLOWED_STATUSES: readonly TaskStatus[] = ['active', 'completed', 'deleted'] as const;
export const DEFAULT_CATEGORIES = ['工作', '個人', '學習', '財務', '專案', '其他'] as const;

export const SHEET_HEADERS = [
  'id',
  'title',
  'priority',
  'dueDate',
  'category',
  'notes',
  'status',
  'createdAt',
  'updatedAt',
] as const;

/**
 * Returns local calendar date formatted as YYYY-MM-DD.
 */
export function getTodayDateString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Validates that a YYYY-MM-DD string represents an actual calendar date.
 */
export function isValidDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return (
    date.getFullYear() === y &&
    date.getMonth() === m - 1 &&
    date.getDate() === d
  );
}

export interface TaskValidationErrors {
  title?: string;
  dueDate?: string;
  category?: string;
  priority?: string;
}

/**
 * Strict validation rules (Q2 = 4):
 * 1. Block empty or whitespace-only title.
 * 2. Block duplicate title among active (incomplete, non-deleted) tasks.
 * 3. Block due dates earlier than today.
 */
export function validateTaskForm(
  values: TaskFormValues,
  existingTasks: Task[],
  editingTaskId?: string
): TaskValidationErrors {
  const errors: TaskValidationErrors = {};
  const trimmedTitle = values.title.trim();

  if (!trimmedTitle) {
    errors.title = '標題不可為空白或僅包含空格。';
  } else {
    const normalized = trimmedTitle.toLowerCase();
    const duplicate = existingTasks.find(
      (task) =>
        task.status === 'active' &&
        task.id !== editingTaskId &&
        task.title.trim().toLowerCase() === normalized
    );
    if (duplicate) {
      errors.title = `已存在相同名稱的未完成事項「${duplicate.title}」，請修改標題或先完成既有項目。`;
    }
  }

  if (!ALLOWED_PRIORITIES.includes(values.priority)) {
    errors.priority = '優先度必須為「高」、「中」或「低」。';
  }

  const today = getTodayDateString();
  if (!values.dueDate || !isValidDateString(values.dueDate)) {
    errors.dueDate = '請選擇有效的到期日期（YYYY-MM-DD）。';
  } else if (values.dueDate < today) {
    errors.dueDate = `到期日不可早於今天（${today}）。`;
  }

  if (!values.category.trim()) {
    errors.category = '請選擇或輸入分類標籤。';
  }

  return errors;
}

/**
 * Checks whether restoring or reopening a task violates the duplicate active title rule.
 */
export function checkDuplicateActiveTitle(
  targetTask: Task,
  existingTasks: Task[]
): Task | null {
  const normalized = targetTask.title.trim().toLowerCase();
  return (
    existingTasks.find(
      (task) =>
        task.status === 'active' &&
        task.id !== targetTask.id &&
        task.title.trim().toLowerCase() === normalized
    ) ?? null
  );
}

/**
 * Validates and parses a single raw row from Google Sheets.
 * Malformed rows are returned as QuarantinedRow instead of throwing.
 */
export function parseSheetRow(
  rowValues: string[],
  rowNumber: number
): { task: Task } | { quarantined: QuarantinedRow } {
  const padded = Array.from({ length: SHEET_HEADERS.length }, (_, i) =>
    typeof rowValues[i] === 'string' ? rowValues[i] : ''
  );

  const [id, title, priority, dueDate, category, notes, status, createdAt, updatedAt] = padded;
  const reasons: string[] = [];

  if (!id.trim()) {
    reasons.push('缺少必要識別碼（id 欄位為空）');
  }

  if (!title.trim()) {
    reasons.push('標題（title）不可為空白');
  }

  if (!ALLOWED_PRIORITIES.includes(priority.trim() as Priority)) {
    reasons.push(
      `優先度「${priority || '空白'}」不合法（僅允許：高、中、低）`
    );
  }

  if (!isValidDateString(dueDate.trim())) {
    reasons.push(
      `到期日「${dueDate || '空白'}」格式錯誤（需為 YYYY-MM-DD）`
    );
  }

  if (!ALLOWED_STATUSES.includes(status.trim() as TaskStatus)) {
    reasons.push(
      `狀態「${status || '空白'}」不合法（僅允許：active、completed、deleted）`
    );
  }

  const parsedUpdated = Date.parse(updatedAt.trim());
  if (!updatedAt.trim() || Number.isNaN(parsedUpdated)) {
    reasons.push(`最後更新時間「${updatedAt || '空白'}」不是有效的 ISO 時間格式`);
  }

  const parsedCreated = Date.parse(createdAt.trim());
  const safeCreatedAt =
    createdAt.trim() && !Number.isNaN(parsedCreated)
      ? new Date(parsedCreated).toISOString()
      : !Number.isNaN(parsedUpdated)
      ? new Date(parsedUpdated).toISOString()
      : '';

  if (reasons.length > 0) {
    return {
      quarantined: {
        rowNumber,
        rawValues: padded,
        reasons,
      },
    };
  }

  return {
    task: {
      id: id.trim(),
      title: title.trim(),
      priority: priority.trim() as Priority,
      dueDate: dueDate.trim(),
      category: category.trim() || '其他',
      notes: notes ?? '',
      status: status.trim() as TaskStatus,
      createdAt: safeCreatedAt,
      updatedAt: new Date(parsedUpdated).toISOString(),
      pendingSync: false,
    },
  };
}

export function taskToSheetRow(task: Task): string[] {
  return [
    task.id,
    task.title,
    task.priority,
    task.dueDate,
    task.category,
    task.notes,
    task.status,
    task.createdAt,
    task.updatedAt,
  ];
}

export function isHeaderRowValid(row: string[] | undefined): boolean {
  if (!row || row.length < SHEET_HEADERS.length) {
    return false;
  }
  return SHEET_HEADERS.every(
    (expected, idx) => (row[idx] ?? '').trim().toLowerCase() === expected.toLowerCase()
  );
}
