import React, { useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { Priority, Task, TaskFormValues } from '../types/todo';
import {
  ALLOWED_PRIORITIES,
  DEFAULT_CATEGORIES,
  getTodayDateString,
  TaskValidationErrors,
  validateTaskForm,
} from '../lib/validation';

interface TaskFormModalProps {
  open: boolean;
  editingTask: Task | null;
  existingTasks: Task[];
  customCategories: string[];
  onClose: () => void;
  onSubmit: (values: TaskFormValues) => void;
}

export const TaskFormModal: React.FC<TaskFormModalProps> = ({
  open,
  editingTask,
  existingTasks,
  customCategories,
  onClose,
  onSubmit,
}) => {
  const today = getTodayDateString();
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<Priority>('中');
  const [dueDate, setDueDate] = useState(today);
  const [category, setCategory] = useState('工作');
  const [customCategory, setCustomCategory] = useState('');
  const [isCustomCategory, setIsCustomCategory] = useState(false);
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<TaskValidationErrors>({});
  const [submittedOnce, setSubmittedOnce] = useState(false);

  const allCategoryOptions = Array.from(
    new Set([...DEFAULT_CATEGORIES, ...customCategories])
  );

  useEffect(() => {
    if (!open) return;
    setSubmittedOnce(false);
    setErrors({});
    if (editingTask) {
      setTitle(editingTask.title);
      setPriority(editingTask.priority);
      setDueDate(editingTask.dueDate);
      if (allCategoryOptions.includes(editingTask.category)) {
        setCategory(editingTask.category);
        setIsCustomCategory(false);
        setCustomCategory('');
      } else {
        setIsCustomCategory(true);
        setCustomCategory(editingTask.category);
      }
      setNotes(editingTask.notes);
    } else {
      setTitle('');
      setPriority('中');
      setDueDate(getTodayDateString());
      setCategory('工作');
      setIsCustomCategory(false);
      setCustomCategory('');
      setNotes('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editingTask]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const resolvedCategory = isCustomCategory ? customCategory.trim() : category;

  const runValidation = (nextValues: TaskFormValues) => {
    const nextErrors = validateTaskForm(
      nextValues,
      existingTasks,
      editingTask?.id
    );
    setErrors(nextErrors);
    return nextErrors;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittedOnce(true);

    const payload: TaskFormValues = {
      title: title.trim(),
      priority,
      dueDate,
      category: resolvedCategory,
      notes: notes.trim(),
    };

    const validationErrors = runValidation(payload);
    if (Object.keys(validationErrors).length > 0) {
      return;
    }

    onSubmit(payload);
  };

  const handleFieldChange = (patch: Partial<TaskFormValues>) => {
    const nextPayload: TaskFormValues = {
      title: patch.title ?? title,
      priority: patch.priority ?? priority,
      dueDate: patch.dueDate ?? dueDate,
      category: patch.category ?? resolvedCategory,
      notes: patch.notes ?? notes,
    };
    if (submittedOnce) {
      runValidation(nextPayload);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="task-form-title"
    >
      <div className="w-full max-w-xl rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <h2 id="task-form-title" className="text-base font-semibold text-slate-900">
            {editingTask ? '編輯待辦事項' : '新增待辦事項'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            aria-label="關閉視窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="space-y-5 px-6 py-5">
            {/* Title */}
            <div>
              <label
                htmlFor="task-title"
                className="mb-1.5 block text-sm font-medium text-slate-800"
              >
                標題 <span className="text-red-600">*</span>
              </label>
              <input
                id="task-title"
                type="text"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  handleFieldChange({ title: e.target.value });
                }}
                placeholder="例如：提交第三季財務對帳表"
                maxLength={120}
                autoFocus
                className={`h-10 w-full rounded-md border bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 transition-colors ${
                  errors.title
                    ? 'border-red-500 bg-red-50/40'
                    : 'border-slate-300 hover:border-slate-400'
                }`}
              />
              {errors.title && (
                <p className="mt-1.5 flex items-start gap-1.5 text-xs text-red-700">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{errors.title}</span>
                </p>
              )}
            </div>

            {/* Priority & Due Date */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <span className="mb-1.5 block text-sm font-medium text-slate-800">
                  優先度 <span className="text-red-600">*</span>
                </span>
                <div className="grid grid-cols-3 gap-1 rounded-md border border-slate-200 bg-slate-100 p-1">
                  {ALLOWED_PRIORITIES.map((level) => {
                    const active = priority === level;
                    return (
                      <button
                        key={level}
                        type="button"
                        onClick={() => {
                          setPriority(level);
                          handleFieldChange({ priority: level });
                        }}
                        className={`h-8 rounded text-sm font-medium transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {level}
                      </button>
                    );
                  })}
                </div>
                {errors.priority && (
                  <p className="mt-1.5 flex items-start gap-1.5 text-xs text-red-700">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{errors.priority}</span>
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="task-due-date"
                  className="mb-1.5 block text-sm font-medium text-slate-800"
                >
                  到期日 <span className="text-red-600">*</span>
                </label>
                <input
                  id="task-due-date"
                  type="date"
                  min={today}
                  value={dueDate}
                  onChange={(e) => {
                    setDueDate(e.target.value);
                    handleFieldChange({ dueDate: e.target.value });
                  }}
                  className={`h-10 w-full rounded-md border bg-white px-3 font-mono text-sm tabular-nums text-slate-900 transition-colors ${
                    errors.dueDate
                      ? 'border-red-500 bg-red-50/40'
                      : 'border-slate-300 hover:border-slate-400'
                  }`}
                />
                {errors.dueDate && (
                  <p className="mt-1.5 flex items-start gap-1.5 text-xs text-red-700">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{errors.dueDate}</span>
                  </p>
                )}
              </div>
            </div>

            {/* Category */}
            <div>
              <label
                htmlFor="task-category"
                className="mb-1.5 block text-sm font-medium text-slate-800"
              >
                分類標籤 <span className="text-red-600">*</span>
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <select
                  id="task-category"
                  value={isCustomCategory ? '__custom__' : category}
                  onChange={(e) => {
                    if (e.target.value === '__custom__') {
                      setIsCustomCategory(true);
                      handleFieldChange({ category: customCategory });
                    } else {
                      setIsCustomCategory(false);
                      setCategory(e.target.value);
                      handleFieldChange({ category: e.target.value });
                    }
                  }}
                  className="h-10 flex-1 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 hover:border-slate-400"
                >
                  {allCategoryOptions.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                  <option value="__custom__">+ 自訂分類...</option>
                </select>

                {isCustomCategory && (
                  <input
                    type="text"
                    value={customCategory}
                    onChange={(e) => {
                      setCustomCategory(e.target.value);
                      handleFieldChange({ category: e.target.value });
                    }}
                    placeholder="輸入分類名稱"
                    maxLength={24}
                    className={`h-10 flex-1 rounded-md border bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 ${
                      errors.category
                        ? 'border-red-500 bg-red-50/40'
                        : 'border-slate-300 hover:border-slate-400'
                    }`}
                  />
                )}
              </div>
              {errors.category && (
                <p className="mt-1.5 flex items-start gap-1.5 text-xs text-red-700">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{errors.category}</span>
                </p>
              )}
            </div>

            {/* Notes */}
            <div>
              <label
                htmlFor="task-notes"
                className="mb-1.5 block text-sm font-medium text-slate-800"
              >
                備註
              </label>
              <textarea
                id="task-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="補充說明、交辦細節或參考連結（選填）"
                maxLength={600}
                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 transition-colors hover:border-slate-400"
              />
            </div>

            <p className="text-xs leading-relaxed text-slate-500">
              驗證規則：系統會自動攔截空白標題、與進行中項目重複的標題，以及早於今日（
              <span className="font-mono tabular-nums">{today}</span>
              ）的到期日。儲存後將先暫存於本機，點擊「同步至試算表」即可寫入 Google Sheets。
            </p>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 px-6 py-4">
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-md border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              取消
            </button>
            <button
              type="submit"
              className="h-10 rounded-md bg-teal-700 px-4 text-sm font-medium text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              {editingTask ? '儲存變更' : '建立事項'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
