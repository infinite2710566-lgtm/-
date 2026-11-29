import {
  QuarantinedRow,
  SpreadsheetMeta,
  SyncSummary,
  Task,
} from '../types/todo';
import {
  appendRows,
  batchUpdateRows,
  deleteRowsByNumbers,
  fetchAllSheetValues,
  fetchSpreadsheetMetadata,
  writeHeaderRow,
} from './sheetsApi';
import {
  isHeaderRowValid,
  parseSheetRow,
  taskToSheetRow,
} from './validation';

export interface SyncExecutionResult {
  tasks: Task[];
  quarantinedRows: QuarantinedRow[];
  spreadsheet: SpreadsheetMeta;
  summary: SyncSummary;
}

export interface PendingMutationStats {
  pendingUpserts: number;
  pendingHardDeletes: number;
  totalMutations: number;
}

export function getPendingMutationStats(
  tasks: Task[],
  pendingHardDeletes: string[]
): PendingMutationStats {
  const pendingUpserts = tasks.filter((t) => t.pendingSync).length;
  const hardDeletes = pendingHardDeletes.length;
  return {
    pendingUpserts,
    pendingHardDeletes: hardDeletes,
    totalMutations: pendingUpserts + hardDeletes,
  };
}

/**
 * Last-Write-Wins sync engine (Q5 = 3) with Quarantine Isolation & Physical Hard Deletes (Q3 = 3).
 *
 * 1. Fetches live metadata (actual tab name + sheetId) and all cell values.
 * 2. Checks header row; repairs A1:I1 if missing or altered externally.
 * 3. Validates every data row (row 2..N). Malformed rows or duplicate IDs are isolated
 *    into quarantinedRows without crashing or altering valid records.
 * 4. Applies pending hard deletes (physical deleteDimension in descending order).
 * 5. Merges local vs remote by updatedAt (Last-Write-Wins):
 *    - Remote strictly newer -> adopt remote
 *    - Local newer/equal & pendingSync -> push update to Google Sheets
 *    - Local-only & pendingSync -> append new row to Google Sheets
 *    - Local-only & NOT pendingSync -> row was deleted externally in Sheets, drop locally
 *    - Remote-only -> pull new externally-added task into local state
 */
export async function executeLastWriteWinsSync(params: {
  accessToken: string;
  spreadsheet: SpreadsheetMeta;
  localTasks: Task[];
  pendingHardDeletes: string[];
  allowRemoteWrites: boolean;
}): Promise<SyncExecutionResult> {
  const { accessToken, localTasks, pendingHardDeletes, allowRemoteWrites } =
    params;

  const liveMeta = await fetchSpreadsheetMetadata(
    accessToken,
    params.spreadsheet.spreadsheetId,
    params.spreadsheet.sheetTitle
  );

  const rawRows = await fetchAllSheetValues(accessToken, liveMeta);
  const headerValid = isHeaderRowValid(rawRows[0]);
  let headerRepaired = false;
  const quarantinedRows: QuarantinedRow[] = [];

  if (!headerValid) {
    if (allowRemoteWrites) {
      await writeHeaderRow(accessToken, liveMeta);
      headerRepaired = true;
    } else {
      quarantinedRows.push({
        rowNumber: 1,
        rawValues: rawRows[0] ?? [],
        reasons: [
          '第 1 列標題列缺失或遭到外部修改（預期欄位：id, title, priority, dueDate, category, notes, status, createdAt, updatedAt）。請在確認寫入同步時自動修復，或直接於試算表還原。',
        ],
      });
    }
  }

  // Parse remote data rows (1-based row numbers starting at 2)
  const remoteById = new Map<string, { task: Task; rowNumber: number }>();

  for (let idx = 1; idx < rawRows.length; idx++) {
    const rowValues = rawRows[idx];
    // Skip completely empty trailing rows
    if (!rowValues || rowValues.every((cell) => !cell || !cell.trim())) {
      continue;
    }

    const rowNumber = idx + 1;
    const parsed = parseSheetRow(rowValues, rowNumber);

    if ('quarantined' in parsed) {
      quarantinedRows.push(parsed.quarantined);
      continue;
    }

    const existing = remoteById.get(parsed.task.id);
    if (existing) {
      // Duplicate ID in spreadsheet: keep newer updatedAt, quarantine the older duplicate row
      const existingTime = Date.parse(existing.task.updatedAt);
      const incomingTime = Date.parse(parsed.task.updatedAt);
      if (incomingTime > existingTime) {
        quarantinedRows.push({
          rowNumber: existing.rowNumber,
          rawValues: taskToSheetRow(existing.task),
          reasons: [
            `試算表中出現重複的任務識別碼（id: ${existing.task.id}），系統已保留第 ${rowNumber} 列較新版本。`,
          ],
        });
        remoteById.set(parsed.task.id, { task: parsed.task, rowNumber });
      } else {
        quarantinedRows.push({
          rowNumber,
          rawValues: rowValues,
          reasons: [
            `試算表中出現重複的任務識別碼（id: ${parsed.task.id}），系統已保留第 ${existing.rowNumber} 列較新版本。`,
          ],
        });
      }
    } else {
      remoteById.set(parsed.task.id, { task: parsed.task, rowNumber });
    }
  }

  const hardDeleteSet = new Set(pendingHardDeletes);
  const localById = new Map<string, Task>();
  for (const task of localTasks) {
    if (!hardDeleteSet.has(task.id)) {
      localById.set(task.id, task);
    }
  }

  const rowUpdates: Array<{ rowNumber: number; values: string[] }> = [];
  const rowsToAppend: string[][] = [];
  const rowsToDelete: number[] = [];
  const mergedTasks: Task[] = [];

  let pushedCreates = 0;
  let pushedUpdates = 0;
  let hardDeleted = 0;
  let adoptedRemote = 0;
  let pulledNew = 0;
  let removedExternally = 0;

  // 1. Schedule physical deletion for all pending hard deletes present in remote sheet
  for (const deletedId of hardDeleteSet) {
    const remoteEntry = remoteById.get(deletedId);
    if (remoteEntry) {
      rowsToDelete.push(remoteEntry.rowNumber);
      remoteById.delete(deletedId);
      hardDeleted++;
    }
  }

  // 2. Reconcile local tasks against remote entries
  const handledRemoteIds = new Set<string>();

  for (const [id, localTask] of localById.entries()) {
    const remoteEntry = remoteById.get(id);

    if (remoteEntry) {
      handledRemoteIds.add(id);
      const localTime = Date.parse(localTask.updatedAt);
      const remoteTime = Date.parse(remoteEntry.task.updatedAt);

      if (remoteTime > localTime) {
        // Remote is strictly newer -> Last-Write-Wins adopts remote
        mergedTasks.push({ ...remoteEntry.task, pendingSync: false });
        adoptedRemote++;
      } else if (localTask.pendingSync || localTime > remoteTime) {
        // Local is newer or staged for update -> push to Google Sheets
        const cleanTask: Task = { ...localTask, pendingSync: false };
        rowUpdates.push({
          rowNumber: remoteEntry.rowNumber,
          values: taskToSheetRow(cleanTask),
        });
        mergedTasks.push(cleanTask);
        pushedUpdates++;
      } else {
        // Already in sync
        mergedTasks.push({ ...remoteEntry.task, pendingSync: false });
      }
    } else {
      // Not present in remote sheet
      if (localTask.pendingSync) {
        // Created locally while offline/staged -> append to remote sheet
        const cleanTask: Task = { ...localTask, pendingSync: false };
        rowsToAppend.push(taskToSheetRow(cleanTask));
        mergedTasks.push(cleanTask);
        pushedCreates++;
      } else {
        // Previously synced, no longer in remote -> deleted directly in Sheets
        removedExternally++;
      }
    }
  }

  // 3. Pull any remote-only tasks (e.g., added directly in Google Sheets)
  for (const [id, remoteEntry] of remoteById.entries()) {
    if (!handledRemoteIds.has(id)) {
      mergedTasks.push({ ...remoteEntry.task, pendingSync: false });
      pulledNew++;
    }
  }

  // 4. Execute remote mutations only when explicitly confirmed (allowRemoteWrites === true)
  if (allowRemoteWrites) {
    if (rowUpdates.length > 0) {
      await batchUpdateRows(accessToken, liveMeta, rowUpdates);
    }
    if (rowsToDelete.length > 0) {
      await deleteRowsByNumbers(accessToken, liveMeta, rowsToDelete);
    }
    if (rowsToAppend.length > 0) {
      await appendRows(accessToken, liveMeta, rowsToAppend);
    }
  } else {
    pushedCreates = 0;
    pushedUpdates = 0;
    hardDeleted = 0;
  }

  // Re-adjust quarantined row numbers if rows above them were physically deleted
  const adjustedQuarantined = quarantinedRows.map((q) => {
    const deletedAbove = rowsToDelete.filter((delRow) => delRow < q.rowNumber).length;
    return {
      ...q,
      rowNumber: q.rowNumber - deletedAbove,
    };
  });

  const syncedAt = new Date().toISOString();

  return {
    tasks: mergedTasks,
    quarantinedRows: adjustedQuarantined,
    spreadsheet: liveMeta,
    summary: {
      syncedAt,
      pushedCreates,
      pushedUpdates,
      hardDeleted,
      adoptedRemote,
      pulledNew,
      removedExternally,
      quarantinedCount: adjustedQuarantined.length,
      headerRepaired,
    },
  };
}
