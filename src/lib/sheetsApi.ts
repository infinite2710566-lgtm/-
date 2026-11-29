import { SpreadsheetMeta, SyncException, SyncExceptionCode } from '../types/todo';
import { SHEET_HEADERS } from './validation';

const SHEETS_BASE_URL = 'https://sheets.googleapis.com/v4/spreadsheets';
const DEFAULT_TAB_TITLE = 'Tasks';

export class SheetsApiError extends Error {
  public readonly code: SyncExceptionCode;
  public readonly status?: number;
  public readonly detail?: string;

  constructor(
    code: SyncExceptionCode,
    message: string,
    status?: number,
    detail?: string
  ) {
    super(message);
    this.name = 'SheetsApiError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }

  toSyncException(): SyncException {
    return {
      code: this.code,
      message: this.message,
      detail: this.detail,
    };
  }
}

function escapeSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

async function sheetsFetch<T>(
  url: string,
  accessToken: string,
  init?: RequestInit
): Promise<T> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new SheetsApiError(
      'OFFLINE',
      '目前處於離線狀態，變更已安全暫存於本機。恢復網路連線後請手動點擊「同步至試算表」。'
    );
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    throw new SheetsApiError(
      'OFFLINE',
      '無法連線至 Google Sheets API，變更已保留在本機暫存佇列。',
      undefined,
      err instanceof Error ? err.message : undefined
    );
  }

  if (!response.ok) {
    let apiMessage = '';
    try {
      const errorBody = await response.json();
      apiMessage = errorBody?.error?.message ?? '';
    } catch {
      // Ignore JSON parse errors on error payload
    }

    if (response.status === 401) {
      throw new SheetsApiError(
        'AUTH_EXPIRED',
        'Google 登入憑證已過期或失效，本機變更已暫存，請重新登入後再手動同步。',
        401,
        apiMessage
      );
    }
    if (response.status === 404) {
      throw new SheetsApiError(
        'SHEET_NOT_FOUND',
        '找不到原本連接的 Google 試算表（可能已在 Google Drive 被刪除或移至垃圾桶）。',
        404,
        apiMessage
      );
    }
    if (response.status === 403) {
      throw new SheetsApiError(
        'PERMISSION_DENIED',
        '目前帳號沒有編輯此試算表的權限，或尚未授予 Google Sheets 存取權。',
        403,
        apiMessage
      );
    }
    if (response.status === 429) {
      throw new SheetsApiError(
        'RATE_LIMITED',
        'Google Sheets API 存取頻率暫時達上限，變更已暫存於本機，請稍後再手動同步。',
        429,
        apiMessage
      );
    }

    throw new SheetsApiError(
      'API_ERROR',
      `Google Sheets API 發生錯誤（HTTP ${response.status}），變更已保留於本機。`,
      response.status,
      apiMessage
    );
  }

  return (await response.json()) as T;
}

const USERS_HEADERS = [
  'username',
  'passwordHash',
  'displayName',
  'role',
  'status',
  'createdAt',
] as const;

/**
 * Creates a brand-new standard Google Spreadsheet configured with the Tasks sheet
 * and (when studentId is provided) the ${StudentId}_users authentication tab.
 */
export async function createStandardSpreadsheet(
  accessToken: string,
  title = 'SheetTask 待辦事項清單',
  studentId?: string
): Promise<SpreadsheetMeta> {
  const cleanStudentId = studentId?.trim();
  const usersTabTitle = cleanStudentId ? `${cleanStudentId}_users` : null;

  const sheetsSpec = [
    {
      properties: {
        title: DEFAULT_TAB_TITLE,
        gridProperties: {
          frozenRowCount: 1,
        },
      },
    },
    ...(usersTabTitle
      ? [
          {
            properties: {
              title: usersTabTitle,
              gridProperties: {
                frozenRowCount: 1,
              },
            },
          },
        ]
      : []),
  ];

  const created = await sheetsFetch<{
    spreadsheetId: string;
    spreadsheetUrl: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  }>(SHEETS_BASE_URL, accessToken, {
    method: 'POST',
    body: JSON.stringify({
      properties: {
        title,
      },
      sheets: sheetsSpec,
    }),
  });

  const tasksSheet =
    created.sheets?.find((s) => s.properties?.title === DEFAULT_TAB_TITLE)
      ?.properties ?? created.sheets?.[0]?.properties;
  const usersSheet = usersTabTitle
    ? created.sheets?.find((s) => s.properties?.title === usersTabTitle)
        ?.properties
    : undefined;

  const sheetId = tasksSheet?.sheetId ?? 0;
  const sheetTitle = tasksSheet?.title ?? DEFAULT_TAB_TITLE;

  const meta: SpreadsheetMeta = {
    spreadsheetId: created.spreadsheetId,
    spreadsheetUrl: created.spreadsheetUrl,
    spreadsheetTitle: created.properties?.title ?? title,
    sheetTitle,
    sheetId,
  };

  // Write standardized Tasks header row A1:I1
  await writeHeaderRow(accessToken, meta);

  // If ${StudentId}_users tab was created, write its header row A1:F1
  if (usersTabTitle) {
    const usersRange = encodeURIComponent(
      `${escapeSheetTitle(usersTabTitle)}!A1:F1`
    );
    await sheetsFetch(
      `${SHEETS_BASE_URL}/${encodeURIComponent(
        meta.spreadsheetId
      )}/values/${usersRange}?valueInputOption=RAW`,
      accessToken,
      {
        method: 'PUT',
        body: JSON.stringify({
          range: `${escapeSheetTitle(usersTabTitle)}!A1:F1`,
          majorDimension: 'ROWS',
          values: [[...USERS_HEADERS]],
        }),
      }
    );
  }

  // Format header rows bold + light background
  const formatRequests: Array<Record<string, unknown>> = [
    {
      repeatCell: {
        range: {
          sheetId: meta.sheetId,
          startRowIndex: 0,
          endRowIndex: 1,
          startColumnIndex: 0,
          endColumnIndex: SHEET_HEADERS.length,
        },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: 0.94, green: 0.97, blue: 0.97 },
            textFormat: { bold: true },
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat)',
      },
    },
  ];

  if (usersSheet?.sheetId !== undefined) {
    formatRequests.push({
      repeatCell: {
        range: {
          sheetId: usersSheet.sheetId,
          startRowIndex: 0,
          endRowIndex: 1,
          startColumnIndex: 0,
          endColumnIndex: USERS_HEADERS.length,
        },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: 0.94, green: 0.97, blue: 0.97 },
            textFormat: { bold: true },
          },
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat)',
      },
    });
  }

  await sheetsFetch(
    `${SHEETS_BASE_URL}/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        requests: formatRequests,
      }),
    }
  );

  return meta;
}

/**
 * Fetches live spreadsheet metadata so we never assume a hardcoded tab name or sheetId.
 */
export async function fetchSpreadsheetMetadata(
  accessToken: string,
  spreadsheetId: string,
  preferredTabTitle?: string
): Promise<SpreadsheetMeta> {
  const data = await sheetsFetch<{
    spreadsheetId: string;
    spreadsheetUrl: string;
    properties?: { title?: string };
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  }>(
    `${SHEETS_BASE_URL}/${encodeURIComponent(
      spreadsheetId
    )}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title)`,
    accessToken
  );

  const sheets = data.sheets ?? [];
  const matched =
    sheets.find((s) => s.properties?.title === preferredTabTitle) ??
    sheets.find((s) => s.properties?.title === DEFAULT_TAB_TITLE) ??
    sheets[0];

  if (!matched?.properties || matched.properties.sheetId === undefined) {
    throw new SheetsApiError(
      'API_ERROR',
      '試算表中沒有可用的工作表分頁。'
    );
  }

  return {
    spreadsheetId: data.spreadsheetId,
    spreadsheetUrl: data.spreadsheetUrl,
    spreadsheetTitle: data.properties?.title ?? 'SheetTask 待辦事項清單',
    sheetTitle: matched.properties.title ?? DEFAULT_TAB_TITLE,
    sheetId: matched.properties.sheetId,
  };
}

/**
 * Reads all rows (A1:I) from the target tab.
 */
export async function fetchAllSheetValues(
  accessToken: string,
  meta: SpreadsheetMeta
): Promise<string[][]> {
  const range = encodeURIComponent(`${escapeSheetTitle(meta.sheetTitle)}!A1:I`);
  const data = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_BASE_URL}/${encodeURIComponent(
      meta.spreadsheetId
    )}/values/${range}?majorDimension=ROWS`,
    accessToken
  );
  return data.values ?? [];
}

/**
 * Writes or repairs the header row (A1:I1).
 */
export async function writeHeaderRow(
  accessToken: string,
  meta: SpreadsheetMeta
): Promise<void> {
  const range = encodeURIComponent(`${escapeSheetTitle(meta.sheetTitle)}!A1:I1`);
  await sheetsFetch(
    `${SHEETS_BASE_URL}/${encodeURIComponent(
      meta.spreadsheetId
    )}/values/${range}?valueInputOption=RAW`,
    accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({
        range: `${escapeSheetTitle(meta.sheetTitle)}!A1:I1`,
        majorDimension: 'ROWS',
        values: [[...SHEET_HEADERS]],
      }),
    }
  );
}

/**
 * Batch updates existing rows by 1-based row numbers.
 */
export async function batchUpdateRows(
  accessToken: string,
  meta: SpreadsheetMeta,
  updates: Array<{ rowNumber: number; values: string[] }>
): Promise<void> {
  if (updates.length === 0) return;

  const escapedTitle = escapeSheetTitle(meta.sheetTitle);
  const data = updates.map(({ rowNumber, values }) => ({
    range: `${escapedTitle}!A${rowNumber}:I${rowNumber}`,
    majorDimension: 'ROWS',
    values: [values],
  }));

  await sheetsFetch(
    `${SHEETS_BASE_URL}/${encodeURIComponent(
      meta.spreadsheetId
    )}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data,
      }),
    }
  );
}

/**
 * Appends new task rows to the bottom of the sheet.
 */
export async function appendRows(
  accessToken: string,
  meta: SpreadsheetMeta,
  rows: string[][]
): Promise<void> {
  if (rows.length === 0) return;

  const range = encodeURIComponent(`${escapeSheetTitle(meta.sheetTitle)}!A:I`);
  await sheetsFetch(
    `${SHEETS_BASE_URL}/${encodeURIComponent(
      meta.spreadsheetId
    )}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        majorDimension: 'ROWS',
        values: rows,
      }),
    }
  );
}

/**
 * Physically deletes rows by 1-based row numbers.
 * Sorts strictly descending so lower deletions never shift upper row indices.
 */
export async function deleteRowsByNumbers(
  accessToken: string,
  meta: SpreadsheetMeta,
  rowNumbers: number[]
): Promise<void> {
  const uniqueSortedDesc = Array.from(new Set(rowNumbers))
    .filter((n) => n >= 2) // Never delete header row 1
    .sort((a, b) => b - a);

  if (uniqueSortedDesc.length === 0) return;

  const requests = uniqueSortedDesc.map((rowNumber) => ({
    deleteDimension: {
      range: {
        sheetId: meta.sheetId,
        dimension: 'ROWS',
        startIndex: rowNumber - 1, // 0-based inclusive
        endIndex: rowNumber, // 0-based exclusive
      },
    },
  }));

  await sheetsFetch(
    `${SHEETS_BASE_URL}/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({ requests }),
    }
  );
}
