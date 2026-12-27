/**
 * Neutralizes CSV / spreadsheet formula injection (Excel, LibreOffice, Google Sheets).
 * Any cell beginning with =, +, -, @, tab, or carriage return is prefixed with a single quote.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const needsFormulaNeutralization = /^[=+\-@\t\r]/.test(raw);
  const safe = needsFormulaNeutralization ? `'${raw}` : raw;

  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsvDocument(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>
): string {
  const lines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) => row.map(escapeCsvCell).join(",")),
  ];
  // UTF-8 BOM helps Excel open ₹ and IST timestamps cleanly
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
