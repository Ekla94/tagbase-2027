import { describe, expect, it } from "vitest";
import { buildCsvDocument, escapeCsvCell } from "@/lib/csv";

describe("Phase 6 CSV formula-injection neutralization", () => {
  it("neutralizes cells starting with =, +, -, @, tab, or CR", () => {
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("+1+1")).toBe("'+1+1");
    expect(escapeCsvCell("-2+3")).toBe("'-2+3");
    expect(escapeCsvCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(escapeCsvCell("\t=1")).toBe("'\t=1");
    expect(escapeCsvCell("\r=1")).toBe("\"'\\r=1\"".replace("\\r", "\r"));
  });

  it("escapes quotes, commas, and newlines per RFC 4180", () => {
    expect(escapeCsvCell('Hello, "Tagbase"')).toBe('"Hello, ""Tagbase"""');
    expect(escapeCsvCell("=SUM(1,2)")).toBe('"\'=SUM(1,2)"');
  });

  it("builds UTF-8 BOM CSV documents safely", () => {
    const csv = buildCsvDocument(["Name", "Formula"], [["Alice", "=1+1"]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("Alice,'=1+1");
  });
});
