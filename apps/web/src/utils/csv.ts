/**
 * CSV files the user downloads (transactions and reports).
 *
 * - Every cell is quoted and inner quotes are doubled, so commas and quotes in bank
 *   descriptions never shift columns.
 * - Text starting with = + - @ gets a leading apostrophe, so a spreadsheet does not run it as a
 *   formula (bank descriptions come from outside). Numbers are written as plain numbers.
 * - A UTF-8 BOM makes Excel read accents correctly.
 * - Amounts are written with toFixed, never with formatCurrency: that one has a thousands
 *   separator and returns "R$ ••••" while values are hidden.
 */
export type CsvCell = string | number | null | undefined;

export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '""';
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCsv(rows: CsvCell[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

export function downloadCsv(filename: string, rows: CsvCell[][]): void {
  const blob = new Blob(['﻿', toCsv(rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Amount with two decimals as a number cell (no currency symbol, no grouping). */
export const csvMoney = (value: number): number => Math.round(value * 100) / 100;
