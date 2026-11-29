import React from 'react';
import { AlertTriangle, ExternalLink, RefreshCw, Trash2 } from 'lucide-react';
import { QuarantinedRow, SpreadsheetMeta } from '../types/todo';
import { SHEET_HEADERS } from '../lib/validation';

interface QuarantineViewProps {
  rows: QuarantinedRow[];
  spreadsheet: SpreadsheetMeta | null;
  isSyncing: boolean;
  onRequestDeleteRow: (row: QuarantinedRow) => void;
  onResync: () => void;
}

export const QuarantineView: React.FC<QuarantineViewProps> = ({
  rows,
  spreadsheet,
  isSyncing,
  onRequestDeleteRow,
  onResync,
}) => {
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white px-6 py-14 text-center">
        <h3 className="text-base font-semibold text-slate-900">
          目前沒有異常資料列
        </h3>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          所有在 Google 試算表中的紀錄皆符合欄位規格。若未來有人直接在試算表改壞格式，異常列會自動隔離於此，不影響正常待辦清單。
        </p>
        <div className="mt-6">
          <button
            type="button"
            onClick={onResync}
            disabled={isSyncing}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>重新檢查試算表</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50/70 px-5 py-4 sm:flex-row sm:items-center">
        <div className="flex items-start gap-3">
          <AlertTriangle
            className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"
            aria-hidden="true"
          />
          <div className="text-sm text-amber-950">
            <p className="font-medium">
              偵測到{' '}
              <span className="font-mono tabular-nums">{rows.length}</span>{' '}
              列格式異常的試算表資料，已自動隔離
            </p>
            <p className="mt-1 text-xs leading-relaxed text-amber-900/90">
              這些列在 Google Sheets 中遭到手動修改或欄位缺失，系統已跳過載入以免破壞主清單。您可以直接開啟試算表修正欄位後再重新同步，或在此確認移除異常列。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {spreadsheet && (
            <a
              href={spreadsheet.spreadsheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-amber-300 bg-white px-3.5 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-100/60 whitespace-nowrap"
            >
              <span>開啟試算表修正</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
          <button
            type="button"
            onClick={onResync}
            disabled={isSyncing}
            className="inline-flex h-10 items-center gap-1.5 rounded-md bg-slate-900 px-3.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>修正後重新同步</span>
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="divide-y divide-slate-200">
          {rows.map((row) => (
            <div key={row.rowNumber} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <span className="font-mono tabular-nums">
                      第 {row.rowNumber} 列
                    </span>
                    <span className="text-slate-300" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-xs font-medium text-red-700">
                      共 {row.reasons.length} 項格式例外
                    </span>
                  </div>
                  <ul className="mt-2 space-y-1 text-sm text-red-800">
                    {row.reasons.map((reason, idx) => (
                      <li key={idx}>• {reason}</li>
                    ))}
                  </ul>
                </div>

                {row.rowNumber === 1 ? (
                  <button
                    type="button"
                    onClick={onResync}
                    disabled={isSyncing}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md border border-teal-300 bg-white px-3 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>同步並修復標題列</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onRequestDeleteRow(row)}
                    disabled={isSyncing}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md border border-red-200 bg-white px-3 text-xs font-medium text-red-700 transition-colors hover:bg-red-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>從試算表移除此列</span>
                  </button>
                )}
              </div>

              <div className="mt-4 overflow-x-auto rounded border border-slate-200 bg-slate-50">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      {SHEET_HEADERS.map((header) => (
                        <th
                          key={header}
                          className="px-3 py-2 font-mono font-medium whitespace-nowrap"
                        >
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="text-slate-800">
                      {SHEET_HEADERS.map((header, i) => (
                        <td
                          key={header}
                          className="max-w-[180px] truncate px-3 py-2 font-mono"
                          title={row.rawValues[i] || '(空)'}
                        >
                          {row.rawValues[i] ? (
                            row.rawValues[i]
                          ) : (
                            <span className="text-slate-400">(空)</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
