/**
 * Minimal RFC 4180 CSV parser: quoted fields, escaped quotes, embedded
 * commas and newlines, CRLF or LF endings. Returns each record with the
 * 1-based physical line it starts on and its raw text as received — both are
 * provenance inputs (the payload hash and the evidence ref are computed over
 * the raw record, not a re-serialization).
 */
export interface CsvRecord {
  /** 1-based physical line number where this record starts. */
  lineNumber: number;
  /** The record's raw text as received, without the line terminator. */
  raw: string;
  fields: string[];
}

export function parseCsv(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let raw = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let i = 0;

  const endRecord = () => {
    fields.push(field);
    records.push({ lineNumber: recordLine, raw, fields });
    fields = [];
    field = "";
    raw = "";
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          raw += '""';
          i += 2;
          continue;
        }
        inQuotes = false;
        raw += ch;
        i += 1;
        continue;
      }
      if (ch === "\n") line += 1;
      field += ch;
      raw += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      raw += ch;
      i += 1;
      continue;
    }
    if (ch === ",") {
      fields.push(field);
      field = "";
      raw += ch;
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      // Consume CRLF as one terminator.
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      i += 1;
      line += 1;
      endRecord();
      recordLine = line;
      continue;
    }
    field += ch;
    raw += ch;
    i += 1;
  }
  // Trailing record without a final newline.
  if (field !== "" || fields.length > 0 || raw !== "") endRecord();
  return records;
}
