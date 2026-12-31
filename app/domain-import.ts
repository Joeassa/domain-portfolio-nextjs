export const IMPORT_FIELDS = [
  { key: "domain", label: "Domain", kind: "domain", aliases: ["domain", "domainname", "hostname", "website"] },
  { key: "registrar", label: "Registrar", kind: "text", aliases: ["registrar", "provider"] },
  { key: "expiryDate", label: "Expiry date", kind: "date", aliases: ["expirydate", "expiry", "expirationdate", "expiration"] },
  { key: "renewalPrice", label: "Renewal price", kind: "money", aliases: ["renewalprice", "renewalcost", "renewalfee"] },
  { key: "renewalCurrency", label: "Renewal currency", kind: "currency", aliases: ["renewalcurrency", "currency", "currencycode"] },
  { key: "autoRenew", label: "Auto-renew", kind: "autoRenew", aliases: ["autorenew", "autorenewal"] },
  { key: "purchasePrice", label: "Purchase price", kind: "money", aliases: ["purchaseprice", "acquisitionprice", "buyprice"] },
  { key: "purchaseCurrency", label: "Purchase currency", kind: "currency", aliases: ["purchasecurrency", "acquisitioncurrency"] },
  { key: "askingPrice", label: "Asking price", kind: "money", aliases: ["askingprice", "listprice", "saleaskingprice"] },
  { key: "status", label: "Status", kind: "status", aliases: ["status", "portfoliostatus"] },
  { key: "saleDate", label: "Sale date", kind: "date", aliases: ["saledate", "datesold"] },
  { key: "salePrice", label: "Sale price", kind: "money", aliases: ["saleprice", "soldprice"] },
  { key: "saleCurrency", label: "Sale currency", kind: "currency", aliases: ["salecurrency"] },
  { key: "notes", label: "Notes", kind: "text", aliases: ["notes", "note", "comments"] },
] as const;

export type ImportField = typeof IMPORT_FIELDS[number]["key"];
export type ImportKind = typeof IMPORT_FIELDS[number]["kind"];
export type ImportDateOrder = "" | "day-first" | "month-first";
export type ImportCell = string | number | boolean | Date | null;
export type ColumnMapping = Record<ImportField, string>;
export type ParsedImportValues = Partial<Record<ImportField, string>>;
export type ParsedImportRow = { values: ParsedImportValues; errors: string[] };

export const TEMPLATE_HEADERS = IMPORT_FIELDS.map((field) => field.key);

export function emptyColumnMapping(): ColumnMapping {
  return Object.fromEntries(IMPORT_FIELDS.map(({ key }) => [key, ""])) as ColumnMapping;
}

function normalizedHeader(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function suggestColumnMapping(headers: string[]): ColumnMapping {
  const mapping = emptyColumnMapping();
  for (const field of IMPORT_FIELDS) {
    const aliases: readonly string[] = field.aliases;
    const index = headers.findIndex((header) => aliases.includes(normalizedHeader(header.trim())));
    if (index >= 0) mapping[field.key] = String(index);
  }
  return mapping;
}

function firstCsvRecord(text: string) {
  let quoted = false;
  let result = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        result += '""';
        index += 1;
        continue;
      }
      quoted = !quoted;
    }
    if (!quoted && (character === "\n" || character === "\r")) break;
    result += character;
  }
  return result;
}

function delimiterCount(record: string, delimiter: string) {
  let quoted = false;
  let count = 0;
  for (let index = 0; index < record.length; index += 1) {
    const character = record[index];
    if (character === '"') {
      if (quoted && record[index + 1] === '"') {
        index += 1;
        continue;
      }
      quoted = !quoted;
    } else if (character === delimiter && !quoted) {
      count += 1;
    }
  }
  return count;
}

export function parseCsv(contents: string): string[][] {
  const text = contents.replace(/^\uFEFF/, "");
  const header = firstCsvRecord(text);
  const delimiter = delimiterCount(header, ";") > delimiterCount(header, ",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (quoted || cell.length === 0) {
        quoted = !quoted;
      } else {
        throw new Error("CSV contains a quote inside an unquoted cell.");
      }
    } else if (character === delimiter && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error("CSV has an unclosed quoted cell.");
  if (cell.length || row.length) {
    row.push(cell);
    if (row.some((value) => value.trim() !== "")) rows.push(row);
  }
  if (rows.length < 2) throw new Error("The file must have a header row and at least one domain row.");
  return rows;
}

export function importCellText(value: ImportCell | undefined) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  return String(value).trim();
}

function validDateParts(year: number, month: number, day: number) {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function parseImportDate(value: ImportCell | undefined, dateOrder: ImportDateOrder) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { value: "", error: "Date cell is invalid." };
    return { value: importCellText(value), error: "" };
  }
  const text = importCellText(value);
  if (!text) return { value: "", error: "" };
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) {
    const [, yearText, monthText, dayText] = iso;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    return validDateParts(year, month, day)
      ? { value: `${yearText}-${monthText.padStart(2, "0")}-${dayText.padStart(2, "0")}`, error: "" }
      : { value: "", error: "Date is not a valid calendar date." };
  }
  const slashDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!slashDate) return { value: "", error: "Use YYYY-MM-DD or a slash date such as 03/04/2027." };
  if (!dateOrder) return { value: "", error: "Choose day-first or month-first for slash-formatted dates." };
  const first = Number(slashDate[1]);
  const second = Number(slashDate[2]);
  const year = Number(slashDate[3]);
  const day = dateOrder === "day-first" ? first : second;
  const month = dateOrder === "day-first" ? second : first;
  return validDateParts(year, month, day)
    ? { value: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, error: "" }
    : { value: "", error: "Date does not match the selected date order." };
}

function parseCurrency(value: ImportCell | undefined) {
  const text = importCellText(value);
  if (!text) return { value: "", error: "" };
  if (text === "€") return { value: "EUR", error: "" };
  if (text === "£") return { value: "GBP", error: "" };
  if (text === "$") return { value: "", error: "" };
  const code = /\b([A-Za-z]{3})\b/.exec(text)?.[1];
  if (code) return { value: code.toUpperCase(), error: "" };
  return { value: "", error: "Currency must be a three-letter code (for example USD); ambiguous symbols stay unknown." };
}

function parseMoney(value: ImportCell | undefined) {
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { value: String(value), currency: "", error: "" }
      : { value: "", currency: "", error: "Price is not a finite number." };
  }
  const original = importCellText(value);
  if (!original) return { value: "", currency: "", error: "" };
  let currency = "";
  if (original.includes("€")) currency = "EUR";
  else if (original.includes("£")) currency = "GBP";
  else {
    const currencyCode = /\b([A-Za-z]{3})\b/.exec(original)?.[1];
    if (currencyCode) currency = currencyCode.toUpperCase();
  }
  let number = original.replace(/\b[A-Za-z]{3}\b/g, "").replace(/[€£$]/g, "").replace(/[\s\u00a0]/g, "");
  if (number.includes(",") && number.includes(".")) {
    const decimal = number.lastIndexOf(",") > number.lastIndexOf(".") ? "," : ".";
    const thousands = decimal === "," ? /\./g : /,/g;
    number = number.replace(thousands, "").replace(decimal, ".");
  } else if (number.includes(",")) {
    if (/^\d{1,3}(,\d{3})+$/.test(number)) number = number.replace(/,/g, "");
    else if (/^\d+,\d{1,2}$/.test(number)) number = number.replace(",", ".");
    else return { value: "", currency, error: "Price has an ambiguous comma separator; use two decimal places or a clear thousands format." };
  }
  if (!/^\d+(?:\.\d+)?$/.test(number) || !Number.isFinite(Number(number))) {
    return { value: "", currency, error: "Price is not a valid non-negative amount." };
  }
  return { value: String(Number(number)), currency, error: "" };
}

function parseAutoRenew(value: ImportCell | undefined) {
  const text = importCellText(value).toLowerCase();
  if (!text || ["unknown", "n/a", "na"].includes(text)) return { value: "", error: "" };
  if (["yes", "y", "true", "1", "on", "enabled"].includes(text)) return { value: "yes", error: "" };
  if (["no", "n", "false", "0", "off", "disabled"].includes(text)) return { value: "no", error: "" };
  return { value: "", error: "Auto-renew must be yes, no, or unknown." };
}

function parseStatus(value: ImportCell | undefined) {
  const text = importCellText(value);
  if (!text || ["unknown", "n/a", "na"].includes(text.toLowerCase())) return { value: "", error: "" };
  const status = ["Keep", "Sell", "Drop", "Sold"].find((item) => item.toLowerCase() === text.toLowerCase());
  return status
    ? { value: status, error: "" }
    : { value: "", error: "Status must be Keep, Sell, Drop, Sold, or blank." };
}

export function validDomainName(value: string) {
  const domain = value.trim();
  if (!domain || domain.length > 253 || /\s|[/:@?#\\]/.test(domain) || domain.endsWith(".")) return false;
  const labels = domain.split(".");
  return labels.length >= 2 && labels.every((label) =>
    label.length <= 63 && /^[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(label),
  );
}

export function parseImportRow(
  row: ImportCell[],
  mapping: ColumnMapping,
  dateOrder: ImportDateOrder,
): ParsedImportRow {
  const values: ParsedImportValues = {};
  const errors: string[] = [];
  for (const field of IMPORT_FIELDS) {
    const column = mapping[field.key];
    if (!column) continue;
    const index = Number(column);
    const cell = row[index];
    let parsed: { value: string; error: string };
    switch (field.kind as ImportKind) {
      case "domain": {
        const value = importCellText(cell);
        parsed = value && !validDomainName(value)
          ? { value, error: "Domain name is invalid." }
          : { value, error: "" };
        break;
      }
      case "date":
        parsed = parseImportDate(cell, dateOrder);
        break;
      case "money": {
        const money = parseMoney(cell);
        parsed = { value: money.value, error: money.error };
        const currencyField = field.key === "renewalPrice" ? "renewalCurrency"
          : field.key === "purchasePrice" ? "purchaseCurrency"
            : field.key === "salePrice" ? "saleCurrency" : null;
        const mappedCurrency = currencyField && mapping[currencyField]
          ? importCellText(row[Number(mapping[currencyField])])
          : "";
        if (currencyField && money.currency && !mappedCurrency) values[currencyField] = money.currency;
        break;
      }
      case "currency":
        parsed = parseCurrency(cell);
        break;
      case "autoRenew":
        parsed = parseAutoRenew(cell);
        break;
      case "status":
        parsed = parseStatus(cell);
        break;
      default:
        parsed = { value: importCellText(cell), error: "" };
    }
    if (parsed.error) {
      errors.push(`${field.label}: ${parsed.error}`);
      if (field.key === "domain" && parsed.value) values.domain = parsed.value;
    }
    else if (field.kind !== "currency" || parsed.value || !values[field.key]) {
      values[field.key] = parsed.value;
    }
  }
  if (!mapping.domain) errors.unshift("Map a column to Domain.");
  else if (!values.domain) errors.unshift("Domain is required.");
  return { values, errors };
}
