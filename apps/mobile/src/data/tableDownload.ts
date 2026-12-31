import type { ExportFormat } from './roleProfiles';
import { tableCsv, workbook, type ExportTable } from './workbook';

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.download = name;
  anchor.href = url;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
export async function downloadTable(table: ExportTable, format: ExportFormat, demo: boolean, stillCurrent: () => boolean) {
  const file = (demo ? 'sample-' : '') + 'nforce-' + new Date().toISOString().slice(0, 10) + '.' + format;
  const blob =
    format === 'xlsx'
      ? new Blob([workbook(table)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      : format === 'pdf'
        ? new Blob([(await import('./tablePdf')).tablePdf(table, demo)], { type: 'application/pdf' })
        : new Blob([tableCsv(table)], { type: 'text/csv;charset=utf-8' });
  if (!stillCurrent()) throw new Error('session changed');
  downloadBlob(file, blob);
}
