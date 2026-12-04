/**
 * Client-side CSV download for data a screen has already fetched.
 * Every cell is quoted when it contains a comma, quote or newline, and
 * embedded quotes are doubled, per RFC 4180.
 */
export type CsvCell = string | number | boolean | null | undefined;

function escapeCell(cell: CsvCell): string {
  const text = cell === null || cell === undefined ? '' : String(cell);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function downloadCsv(filename: string, headers: string[], rows: CsvCell[][]): void {
  const lines = [headers, ...rows].map((row) => row.map(escapeCell).join(','));
  // BOM so Excel reads the naira sign and other UTF-8 correctly.
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** `orders-2026-12-04.csv`-style dated filename stem. */
export function datedCsvName(stem: string): string {
  return `${stem}-${new Date().toISOString().slice(0, 10)}.csv`;
}
