/**
 * Minimal RFC 4180 CSV parser: quoted fields, escaped quotes, embedded
 * commas and newlines, CRLF or LF endings. Returns each record with the
 * 1-based physical line it starts on and its raw text as received — both are
 * provenance inputs (the payload hash and the evidence ref are computed over
 * the raw record, not a re-serialization).
 *
 * Fail closed: input that ends inside a quoted field (a truncated file) is
 * rejected with an error. Emitting the partial record would hand callers a
 * row whose remaining columns are silently absent.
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
  // EOF inside a quoted field means the input was truncated mid-record:
  // reject the whole input rather than emitting a partial record.
  if (inQuotes) {
    throw new Error(
      `CSV parse error: unterminated quoted field in the record starting at line ${recordLine} (end of input reached inside a quoted field)`,
    );
  }
  // Trailing record without a final newline.
  if (field !== "" || fields.length > 0 || raw !== "") endRecord();
  return records;
}
