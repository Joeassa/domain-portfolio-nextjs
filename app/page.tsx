"use client";

import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  IMPORT_FIELDS,
  TEMPLATE_HEADERS,
  emptyColumnMapping,
  importCellText,
  parseCsv,
  parseImportRow,
  suggestColumnMapping,
  type ColumnMapping,
  type ImportCell,
  type ImportDateOrder,
  type ImportField,
  type ParsedImportValues,
} from "./domain-import";

type Status = "" | "Keep" | "Sell" | "Drop" | "Sold";
type AutoRenew = "" | "yes" | "no";
type LookupStatus = "registered" | "not_found" | "unsupported";

type SavedRdap = {
  status: LookupStatus;
  registrationDate: string;
  expiryDate: string;
  lastUpdated: string;
  statusCodes: string[];
  nameservers: string[];
};

type DomainRecord = {
  domain: string;
  registrar: string;
  expiryDate: string;
  renewalPrice: string;
  renewalCurrency: string;
  autoRenew: AutoRenew;
  purchasePrice: string;
  purchaseCurrency?: string;
  askingPrice: string;
  status: Status;
  notes: string;
  saleDate?: string;
  salePrice?: string;
  saleCurrency?: string;
  rdap?: SavedRdap | null;
};

type LookupResult = {
  domain: string;
  status: LookupStatus;
  registrar: string;
  registrationDate: string;
  expiryDate: string;
  lastUpdated: string;
  statusCodes: string[];
  nameservers: string[];
  checkedAt: string;
  lookupUrl?: string;
  cached?: boolean;
};

type Notice = { message: string; error: boolean };
type ImportDraft = { filename: string; sheetName: string; headers: string[]; rows: ImportCell[][] };
type ImportPreviewRow = {
  rowNumber: number;
  domain: string;
  kind: "new" | "duplicate" | "invalid";
  duplicateInPortfolio: boolean;
  values: ParsedImportValues;
  errors: string[];
};
type DuplicateImportMode = "skip" | "update";

const STORAGE_KEY = "domain-portfolio-manual-v1";
const LAST_BACKUP_KEY = "domain-portfolio-last-backup-v1";
const BACKUP_FORMAT = "domain-portfolio-backup";
const STATUSES: Status[] = ["Keep", "Sell", "Drop", "Sold"];
const AUTO_RENEW_VALUES: AutoRenew[] = ["", "yes", "no"];
const LOOKUP_LIMIT = 20;
const LOOKUP_WINDOW_MS = 10 * 60 * 1000;

const EMPTY_FORM: DomainRecord = {
  domain: "",
  registrar: "",
  expiryDate: "",
  renewalPrice: "",
  renewalCurrency: "",
  autoRenew: "",
  purchasePrice: "",
  purchaseCurrency: "",
  askingPrice: "",
  status: "",
  notes: "",
  saleDate: "",
  salePrice: "",
  saleCurrency: "",
  rdap: null,
};

function normalizedDomain(value: string) {
  return value.trim().toLowerCase();
}

function isValidDate(value: string) {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function isValidPrice(value: string) {
  return value === "" || (Number.isFinite(Number(value)) && Number(value) >= 0);
}

function isSavedRdap(value: unknown): value is SavedRdap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<SavedRdap>;
  const allowed = ["status", "registrationDate", "expiryDate", "lastUpdated", "statusCodes", "nameservers"];
  return Object.keys(value).every((key) => allowed.includes(key)) &&
    ["registered", "not_found", "unsupported"].includes(candidate.status ?? "") &&
    typeof candidate.registrationDate === "string" &&
    typeof candidate.expiryDate === "string" &&
    typeof candidate.lastUpdated === "string" &&
    Array.isArray(candidate.statusCodes) &&
    candidate.statusCodes.every((entry) => typeof entry === "string") &&
    Array.isArray(candidate.nameservers) &&
    candidate.nameservers.every((entry) => typeof entry === "string");
}

function validateRecord(value: unknown): value is DomainRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<DomainRecord>;
  const allowed = [
    "domain", "registrar", "expiryDate", "renewalPrice", "renewalCurrency", "autoRenew",
    "purchasePrice", "purchaseCurrency", "askingPrice", "status", "notes",
    "saleDate", "salePrice", "saleCurrency", "rdap",
  ];
  if (!Object.keys(value).every((key) => allowed.includes(key))) return false;
  if (typeof record.domain !== "string" || !record.domain.trim() || /\s/.test(record.domain.trim())) return false;
  if (typeof record.registrar !== "string" || typeof record.expiryDate !== "string" ||
      typeof record.renewalPrice !== "string" || typeof record.renewalCurrency !== "string" ||
      typeof record.autoRenew !== "string" || typeof record.purchasePrice !== "string" ||
      typeof record.askingPrice !== "string" || typeof record.status !== "string" ||
      typeof record.notes !== "string") return false;
  if ((record.purchaseCurrency !== undefined && typeof record.purchaseCurrency !== "string") ||
      (record.saleDate !== undefined && typeof record.saleDate !== "string") ||
      (record.salePrice !== undefined && typeof record.salePrice !== "string") ||
      (record.saleCurrency !== undefined && typeof record.saleCurrency !== "string")) return false;
  if (!isValidDate(record.expiryDate) || !isValidPrice(record.renewalPrice) ||
      !isValidPrice(record.purchasePrice) || !isValidPrice(record.askingPrice) ||
      !isValidPrice(record.salePrice ?? "")) return false;
  if (record.saleDate !== undefined && !isValidDate(record.saleDate)) return false;
  if ([record.renewalCurrency, record.purchaseCurrency ?? "", record.saleCurrency ?? ""]
    .some((currency) => currency !== "" && !/^[A-Za-z]{3}$/.test(currency))) return false;
  if (!AUTO_RENEW_VALUES.includes(record.autoRenew as AutoRenew)) return false;
  if (record.status && !STATUSES.includes(record.status as Status)) return false;
  if (record.rdap !== undefined && record.rdap !== null && !isSavedRdap(record.rdap)) return false;
  return true;
}

function normalizeRecord(record: DomainRecord): DomainRecord {
  return {
    ...EMPTY_FORM,
    ...record,
    purchaseCurrency: record.purchaseCurrency ?? "",
    saleDate: record.saleDate ?? "",
    salePrice: record.salePrice ?? "",
    saleCurrency: record.saleCurrency ?? "",
  };
}

function hasUniqueDomains(records: DomainRecord[]) {
  const seen = new Set<string>();
  for (const record of records) {
    const key = normalizedDomain(record.domain);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function formatDate(value: string | undefined) {
  if (!value || value === "unknown") return "unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown";
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function formatPortfolioDate(value: string) {
  if (!value || !isValidDate(value)) return "unknown";
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(year, month - 1, day));
}

function formatAmount(value: string) {
  if (value === "") return "unknown";
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(Number(value));
}

function localDate(value: string) {
  if (!isValidDate(value) || !value) return null;
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function dayDifference(value: string, today = new Date()) {
  const expiry = localDate(value);
  if (!expiry) return null;
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((expiry.getTime() - start.getTime()) / 86400000);
}

function csvCell(value: string) {
  const safe = /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function escapeIcs(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

function icsDate(date: Date) {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
}

function shiftDate(value: string, days: number) {
  const date = localDate(value);
  if (!date) return null;
  date.setDate(date.getDate() - days);
  return date;
}

function downloadFile(filename: string, contents: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function expiryDateForDomain(domain: string) {
  const match = domain.match(/(\.[^.]+)$/);
  return match ? match[1].toLowerCase() : "";
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return "An unexpected error occurred.";
}

function getLookupError(error: unknown) {
  const message = getErrorMessage(error);
  const status = (error as Error & { status?: number }).status;
  if (error instanceof TypeError && /(fetch|network|load)/i.test(message)) {
    return "Could not reach the lookup service. Try again shortly.";
  }
  if (status === 429) return "Rate limited. Wait a little before trying again.";
  if (status === 504) return "The registry lookup timed out. Try again later.";
  if (status === 400) return message;
  return message || "The lookup could not be completed.";
}

export default function Home() {
  const [domains, setDomains] = useState<DomainRecord[]>([]);
  const [form, setForm] = useState<DomainRecord>(EMPTY_FORM);
  const [editingDomain, setEditingDomain] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [search, setSearch] = useState("");
  const [extensionFilter, setExtensionFilter] = useState("");
  const [registrarFilter, setRegistrarFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [bulkNames, setBulkNames] = useState("");
  const [lookupDomain, setLookupDomain] = useState("");
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [lookupMessage, setLookupMessage] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<"name" | "expiry" | "price">("name");
  const [lastBackupAt, setLastBackupAt] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [importDraft, setImportDraft] = useState<ImportDraft | null>(null);
  const [importMapping, setImportMapping] = useState<ColumnMapping>(emptyColumnMapping);
  const [importDateOrder, setImportDateOrder] = useState<ImportDateOrder>("");
  const [duplicateImportMode, setDuplicateImportMode] = useState<DuplicateImportMode>("skip");
  const [importBusy, setImportBusy] = useState(false);
  const lookupCalls = useRef<number[]>([]);
  const domainsRef = useRef<DomainRecord[]>([]);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (!saved) return;
      const parsed: unknown = JSON.parse(saved);
      if (!Array.isArray(parsed) || !parsed.every(validateRecord) || !hasUniqueDomains(parsed)) {
        throw new Error("Saved data is not a valid domain list.");
      }
      // Load browser-only storage after hydration to avoid an SSR mismatch.
      const restored = parsed.map(normalizeRecord);
      domainsRef.current = restored;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDomains(restored);
    } catch (error) {
      setNotice({ message: `Could not read the saved list: ${getErrorMessage(error)} Import a valid backup to recover it.`, error: true });
    }
    try {
      const backupAt = window.localStorage.getItem(LAST_BACKUP_KEY);
      if (backupAt && !Number.isNaN(Date.parse(backupAt))) {
        setLastBackupAt(backupAt);
      }
    } catch (error) {
      setNotice({ message: `Could not read the backup date from this browser: ${getErrorMessage(error)}`, error: true });
    }
  }, []);

  useEffect(() => {
    const startup = window.setTimeout(() => setCurrentTime(Date.now()), 0);
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 60000);
    return () => {
      window.clearTimeout(startup);
      window.clearInterval(timer);
    };
  }, []);

  const filteredDomains = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matching = domains.filter((item) => {
      const haystack = [
        item.domain, item.registrar, item.expiryDate, item.renewalPrice, item.renewalCurrency,
        item.autoRenew, item.purchasePrice, item.purchaseCurrency, item.askingPrice,
        item.saleDate, item.salePrice, item.saleCurrency, item.status, item.notes,
      ].join(" ").toLowerCase();
      return (!query || haystack.includes(query)) &&
        (!extensionFilter || expiryDateForDomain(item.domain) === extensionFilter) &&
        (!registrarFilter || item.registrar === registrarFilter) &&
        (!statusFilter || (statusFilter === "__unknown__" ? !item.status : item.status === statusFilter));
    });
    return matching.sort((a, b) => {
      if (sortBy === "expiry") {
        return (a.expiryDate || "9999-99-99").localeCompare(b.expiryDate || "9999-99-99") || a.domain.localeCompare(b.domain);
      }
      if (sortBy === "price") {
        const left = a.renewalPrice === "" ? Number.POSITIVE_INFINITY : Number(a.renewalPrice);
        const right = b.renewalPrice === "" ? Number.POSITIVE_INFINITY : Number(b.renewalPrice);
        return left - right || a.domain.localeCompare(b.domain);
      }
      return a.domain.localeCompare(b.domain);
    });
  }, [domains, search, extensionFilter, registrarFilter, statusFilter, sortBy]);

  const renewalTotals = useMemo(() => {
    const groups = new Map<string, number>();
    let missing = 0;
    for (const domain of domains) {
      if (domain.renewalPrice === "") {
        missing += 1;
        continue;
      }
      const currency = domain.renewalCurrency || "Currency unknown";
      groups.set(currency, (groups.get(currency) ?? 0) + Number(domain.renewalPrice));
    }
    return { groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)), missing };
  }, [domains]);

  const extensions = useMemo(
    () => [...new Set(domains.map((domain) => expiryDateForDomain(domain.domain)).filter(Boolean))].sort(),
    [domains],
  );
  const registrars = useMemo(
    () => [...new Set(domains.map((domain) => domain.registrar).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [domains],
  );
  const actionNeeded = useMemo(() => domains.map((domain) => {
    const days = dayDifference(domain.expiryDate);
    const reasons: string[] = [];
    if (days !== null && days < 0) reasons.push("Expired");
    else if (days !== null && days <= 30) reasons.push(`Expires in ${days} day${days === 1 ? "" : "s"}`);
    if (domain.autoRenew === "no") reasons.push("Auto-renew off");
    else if (!domain.autoRenew) reasons.push("Auto-renew unknown");
    return { domain, days, reasons };
  }).filter((entry) => entry.reasons.length > 0)
    .sort((a, b) => (a.days ?? Number.POSITIVE_INFINITY) - (b.days ?? Number.POSITIVE_INFINITY) ||
      a.domain.domain.localeCompare(b.domain.domain)), [domains]);
  const profitTotals = useMemo(() => {
    const groups = new Map<string, number>();
    let notComparable = 0;
    for (const domain of domains) {
      if (domain.status !== "Sold") continue;
      if (!domain.purchasePrice || !domain.salePrice) continue;
      if (!domain.purchaseCurrency || !domain.saleCurrency || domain.purchaseCurrency !== domain.saleCurrency) {
        notComparable += 1;
        continue;
      }
      groups.set(domain.saleCurrency, (groups.get(domain.saleCurrency) ?? 0) + Number(domain.salePrice) - Number(domain.purchasePrice));
    }
    return { groups: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)), notComparable };
  }, [domains]);
  const importPreview = useMemo<ImportPreviewRow[]>(() => {
    if (!importDraft) return [];
    const portfolioDomains = new Set(domains.map((item) => normalizedDomain(item.domain)));
    const seen = new Set(portfolioDomains);
    return importDraft.rows.map((row, index) => {
      const parsed = parseImportRow(row, importMapping, importDateOrder);
      const overflow = row.slice(importDraft.headers.length).some((cell) => importCellText(cell) !== "");
      if (overflow) parsed.errors.push("Row has extra cells beyond the header; quote comma-containing cells in comma-delimited CSV.");
      const domain = parsed.values.domain ?? "";
      const key = normalizedDomain(domain);
      const duplicate = Boolean(domain && !parsed.errors.length && seen.has(key));
      const duplicateInPortfolio = duplicate && portfolioDomains.has(key);
      if (domain && !parsed.errors.length) seen.add(key);
      return {
        rowNumber: index + 2,
        domain,
        kind: parsed.errors.length ? "invalid" : duplicate ? "duplicate" : "new",
        duplicateInPortfolio,
        values: parsed.values,
        errors: parsed.errors,
      };
    });
  }, [importDraft, importMapping, importDateOrder, domains]);
  const importCounts = useMemo(() => ({
    newRows: importPreview.filter((row) => row.kind === "new").length,
    duplicateRows: importPreview.filter((row) => row.kind === "duplicate").length,
    invalidRows: importPreview.filter((row) => row.kind === "invalid").length,
  }), [importPreview]);

  function commit(next: DomainRecord[]) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      domainsRef.current = next;
      setDomains(next);
      return true;
    } catch {
      setNotice({ message: "Could not save your changes in this browser. Check available storage and try again.", error: true });
      return false;
    }
  }

  function updateForm(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
  }

  function handleDomainSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const record: DomainRecord = {
      ...form,
      domain: form.domain.trim(),
      registrar: form.registrar.trim(),
      renewalCurrency: form.renewalCurrency.trim().toUpperCase(),
      purchaseCurrency: (form.purchaseCurrency ?? "").trim().toUpperCase(),
      saleCurrency: (form.saleCurrency ?? "").trim().toUpperCase(),
      notes: form.notes.trim(),
    };
    if (!record.domain) {
      setNotice({ message: "Each entry needs a domain name.", error: true });
      return;
    }
    if (/\s/.test(record.domain)) {
      setNotice({ message: "Domain names cannot contain spaces.", error: true });
      return;
    }
    if (!isValidDate(record.expiryDate)) {
      setNotice({ message: "Expiry dates must be valid dates.", error: true });
      return;
    }
    if (!isValidDate(record.saleDate ?? "")) {
      setNotice({ message: "Sale date must be a valid calendar date.", error: true });
      return;
    }
    if (!isValidPrice(record.renewalPrice) || !isValidPrice(record.purchasePrice) ||
        !isValidPrice(record.askingPrice) || !isValidPrice(record.salePrice ?? "")) {
      setNotice({ message: "Prices must be non-negative numbers or blank.", error: true });
      return;
    }
    if ([record.renewalCurrency, record.purchaseCurrency, record.saleCurrency]
      .some((currency) => currency && !/^[A-Z]{3}$/.test(currency))) {
      setNotice({ message: "Currencies must be three-letter ISO codes or blank.", error: true });
      return;
    }
    const key = normalizedDomain(record.domain);
    const existing = editingDomain && domains.find((item) => normalizedDomain(item.domain) === editingDomain);
    if (domains.some((item) => normalizedDomain(item.domain) === key && normalizedDomain(item.domain) !== editingDomain)) {
      setNotice({ message: `${record.domain} is already in your list. Domain names must be unique.`, error: true });
      return;
    }
    if (existing && key === editingDomain) record.rdap = existing.rdap ?? null;
    const next = editingDomain
      ? domains.map((item) => normalizedDomain(item.domain) === editingDomain ? record : item)
      : [...domains, record];
    if (!hasUniqueDomains(next)) {
      setNotice({ message: "That domain already exists in your list.", error: true });
      return;
    }
    if (commit(next)) {
      setNotice({ message: editingDomain ? `${record.domain} updated.` : `${record.domain} added.`, error: false });
      setForm(EMPTY_FORM);
      setEditingDomain("");
    }
  }

  function handleEdit(domain: string) {
    const item = domains.find((entry) => normalizedDomain(entry.domain) === domain);
    if (!item) return;
    setEditingDomain(domain);
    setForm(normalizeRecord(item));
    document.getElementById("editorPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function handleDelete(domain: string) {
    const item = domains.find((entry) => normalizedDomain(entry.domain) === domain);
    if (!item || !window.confirm(`Delete "${item.domain}"? This cannot be undone.`)) return;
    if (commit(domains.filter((entry) => normalizedDomain(entry.domain) !== domain))) {
      setSelectedDomains((current) => current.filter((entry) => entry !== domain));
      if (editingDomain === domain) {
        setForm(EMPTY_FORM);
        setEditingDomain("");
      }
      setNotice({ message: `${item.domain} deleted.`, error: false });
    }
  }

  function handleBulkAdd() {
    const names = bulkNames.split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
    if (!names.length) {
      setNotice({ message: "Paste one or more domain names first.", error: true });
      return;
    }
    const known = new Set(domains.map((item) => normalizedDomain(item.domain)));
    const added: DomainRecord[] = [];
    let skipped = 0;
    let invalid = 0;
    for (const name of names) {
      if (/\s/.test(name)) {
        invalid += 1;
        continue;
      }
      const key = normalizedDomain(name);
      if (known.has(key)) {
        skipped += 1;
        continue;
      }
      known.add(key);
      added.push({ ...EMPTY_FORM, domain: name });
    }
    if (!added.length) {
      setNotice({ message: `No domains added; ${skipped} duplicate(s) and ${invalid} invalid name(s) skipped.`, error: true });
      return;
    }
    if (commit([...domains, ...added])) {
      setBulkNames("");
      setNotice({
        message: `${added.length} domain(s) added.${skipped ? ` ${skipped} duplicate(s) skipped.` : ""}${invalid ? ` ${invalid} invalid name(s) skipped.` : ""}`,
        error: false,
      });
    }
  }

  async function performLookup(refresh: boolean) {
    const name = lookupDomain.trim();
    if (!name) {
      setLookupMessage("Enter a domain name first.");
      return;
    }
    if (lookupBusy) return;
    const now = Date.now();
    lookupCalls.current = lookupCalls.current.filter((time) => now - time < LOOKUP_WINDOW_MS);
    if (lookupCalls.current.length >= LOOKUP_LIMIT) {
      setLookupMessage("Local lookup limit reached (20 requests per 10 minutes). Wait before trying again.");
      return;
    }
    lookupCalls.current.push(now);
    setLookupBusy(true);
    setLookupMessage(refresh ? "Refreshing registry data…" : "Looking up registry data…");
    try {
      const response = await fetch("/api/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain: name, refresh }),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        const message = body && typeof body === "object" && "message" in body && typeof body.message === "string"
          ? body.message
          : "The lookup could not be completed.";
        throw Object.assign(new Error(message), { status: response.status });
      }
      const result = body as LookupResult;
      setLookupDomain(result.domain);
      setLookupResult(result);
      setLookupMessage(result.cached ? "Showing a cached result; use Refresh to query RDAP again." : "Registry lookup complete.");
    } catch (error) {
      setLookupMessage(getLookupError(error));
    } finally {
      setLookupBusy(false);
    }
  }

  function availableLookupSlots() {
    const now = Date.now();
    lookupCalls.current = lookupCalls.current.filter((time) => now - time < LOOKUP_WINDOW_MS);
    return Math.max(0, LOOKUP_LIMIT - lookupCalls.current.length);
  }

  async function fetchRegistryResult(domain: string) {
    const now = Date.now();
    lookupCalls.current = lookupCalls.current.filter((time) => now - time < LOOKUP_WINDOW_MS);
    if (lookupCalls.current.length >= LOOKUP_LIMIT) {
      throw new Error("Local lookup limit reached (20 requests per 10 minutes). Wait before trying again.");
    }
    lookupCalls.current.push(now);
    const response = await fetch("/api/lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain, refresh: true }),
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      const message = body && typeof body === "object" && "message" in body && typeof body.message === "string"
        ? body.message
        : "The lookup could not be completed.";
      throw Object.assign(new Error(message), { status: response.status });
    }
    return body as LookupResult;
  }

  async function updateRegistryRecord(domain: string): Promise<"updated" | "unchanged" | "declined" | "failed"> {
    const records = domainsRef.current;
    const current = records.find((item) => normalizedDomain(item.domain) === domain);
    if (!current) return "failed";
    try {
      const result = await fetchRegistryResult(current.domain);
      const registrar = result.registrar && result.registrar !== "unknown" ? result.registrar : "";
      const expiry = result.expiryDate && result.expiryDate !== "unknown" ? result.expiryDate.slice(0, 10) : "";
      const previousRdap = current.rdap;
      const changes: string[] = [];
      const display = (value: string) => value || "unknown";
      if (registrar && registrar !== current.registrar) changes.push(`Registrar: ${display(current.registrar)} → ${registrar}`);
      if (expiry && expiry !== current.expiryDate) changes.push(`Expiry date: ${display(current.expiryDate)} → ${formatPortfolioDate(expiry)}`);
      if (!previousRdap || previousRdap.status !== result.status) {
        changes.push(`RDAP status: ${previousRdap?.status ?? "unknown"} → ${result.status.replace("_", " ")}`);
      }
      if (result.registrationDate !== "unknown" && result.registrationDate !== (previousRdap?.registrationDate ?? "unknown")) {
        changes.push(`Registration date: ${formatDate(previousRdap?.registrationDate)} → ${formatDate(result.registrationDate)}`);
      }
      if (result.expiryDate !== "unknown" && result.expiryDate !== (previousRdap?.expiryDate ?? "unknown")) {
        changes.push(`Registry expiry: ${formatDate(previousRdap?.expiryDate)} → ${formatDate(result.expiryDate)}`);
      }
      if (result.lastUpdated !== "unknown" && result.lastUpdated !== (previousRdap?.lastUpdated ?? "unknown")) {
        changes.push(`Last update: ${formatDate(previousRdap?.lastUpdated)} → ${formatDate(result.lastUpdated)}`);
      }
      if (result.statusCodes.length && result.statusCodes.join(", ") !== (previousRdap?.statusCodes ?? []).join(", ")) {
        changes.push(`Status codes: ${previousRdap?.statusCodes.join(", ") || "unknown"} → ${result.statusCodes.join(", ")}`);
      }
      if (result.nameservers.length && result.nameservers.join(", ") !== (previousRdap?.nameservers ?? []).join(", ")) {
        changes.push(`Nameservers: ${previousRdap?.nameservers.join(", ") || "unknown"} → ${result.nameservers.join(", ")}`);
      }
      if (!changes.length) return "unchanged";
      if (!window.confirm(`Registry changes for ${current.domain}:\n\n${changes.join("\n")}\n\nApply these changes?`)) return "declined";

      const rdap: SavedRdap = {
        status: result.status,
        registrationDate: result.registrationDate !== "unknown" ? result.registrationDate : previousRdap?.registrationDate ?? "unknown",
        expiryDate: result.expiryDate !== "unknown" ? result.expiryDate : previousRdap?.expiryDate ?? "unknown",
        lastUpdated: result.lastUpdated !== "unknown" ? result.lastUpdated : previousRdap?.lastUpdated ?? "unknown",
        statusCodes: result.statusCodes.length ? result.statusCodes : previousRdap?.statusCodes ?? [],
        nameservers: result.nameservers.length ? result.nameservers : previousRdap?.nameservers ?? [],
      };
      const next = domainsRef.current.map((item) => normalizedDomain(item.domain) === domain
        ? { ...item, registrar: registrar || item.registrar, expiryDate: expiry || item.expiryDate, rdap }
        : item);
      return commit(next) ? "updated" : "failed";
    } catch (error) {
      setNotice({ message: `${current.domain}: ${getLookupError(error)}`, error: true });
      return "failed";
    }
  }

  async function handleUpdateOne(domain: string) {
    if (lookupBusy) return;
    setLookupBusy(true);
    const outcome = await updateRegistryRecord(domain);
    if (outcome === "updated") setNotice({ message: `${domain} updated from registry.`, error: false });
    else if (outcome === "unchanged") setNotice({ message: `${domain} is already up to date.`, error: false });
    else if (outcome === "declined") setNotice({ message: `Registry changes for ${domain} were not applied.`, error: false });
    setLookupBusy(false);
  }

  async function handleUpdateSelected() {
    if (lookupBusy) return;
    const selected = domains.filter((item) => selectedDomains.includes(normalizedDomain(item.domain)));
    if (!selected.length) return;
    const allowed = Math.min(LOOKUP_LIMIT, availableLookupSlots());
    if (!allowed) {
      setNotice({ message: "Local lookup limit reached (20 requests per 10 minutes). Wait before trying again.", error: true });
      return;
    }
    setLookupBusy(true);
    const batch = selected.slice(0, allowed);
    let updated = 0;
    let unchanged = 0;
    let declined = 0;
    let failed = 0;
    for (const item of batch) {
      setNotice({ message: `Checking ${item.domain} (${updated + unchanged + declined + failed + 1} of ${batch.length})…`, error: false });
      const outcome = await updateRegistryRecord(normalizedDomain(item.domain));
      if (outcome === "updated") updated += 1;
      else if (outcome === "unchanged") unchanged += 1;
      else if (outcome === "declined") declined += 1;
      else failed += 1;
    }
    setLookupBusy(false);
    setSelectedDomains([]);
    setNotice({
      message: `Registry refresh complete: ${updated} updated, ${unchanged} unchanged, ${declined} declined, ${failed} failed.${selected.length > batch.length ? ` ${selected.length - batch.length} not checked to stay within the lookup limit.` : ""}`,
      error: failed > 0,
    });
  }

  function saveLookupToPortfolio() {
    if (!lookupResult) return;
    const domain = lookupResult.domain;
    const key = normalizedDomain(domain);
    const existing = domains.find((item) => normalizedDomain(item.domain) === key);
    const incomingRegistrar = lookupResult.registrar && lookupResult.registrar !== "unknown" ? lookupResult.registrar : "";
    const incomingExpiry = lookupResult.expiryDate && lookupResult.expiryDate !== "unknown"
      ? lookupResult.expiryDate.slice(0, 10)
      : "";
    const overwrites: string[] = [];
    if (existing && incomingRegistrar && existing.registrar && existing.registrar !== incomingRegistrar) overwrites.push("registrar");
    if (existing && incomingExpiry && existing.expiryDate && existing.expiryDate !== incomingExpiry) overwrites.push("expiry date");
    if (overwrites.length && !window.confirm(
      `Replace your manually entered ${overwrites.join(" and ")} for ${existing?.domain} with RDAP data? Other portfolio fields will be kept.`,
    )) return;
    const rdap: SavedRdap = {
      status: lookupResult.status,
      registrationDate: lookupResult.registrationDate || "",
      expiryDate: lookupResult.expiryDate || "",
      lastUpdated: lookupResult.lastUpdated || "",
      statusCodes: lookupResult.statusCodes || [],
      nameservers: lookupResult.nameservers || [],
    };
    const next = existing
      ? domains.map((item) => normalizedDomain(item.domain) === key
        ? { ...item, registrar: incomingRegistrar || item.registrar, expiryDate: incomingExpiry || item.expiryDate, rdap }
        : item)
      : [...domains, {
        ...EMPTY_FORM,
        domain,
        registrar: incomingRegistrar,
        expiryDate: incomingExpiry,
        rdap,
      }];
    if (commit(next)) setNotice({ message: `${domain} saved to your portfolio.`, error: false });
  }

  function exportBackup() {
    const backup = {
      format: BACKUP_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      domains,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "domain-portfolio-backup.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    const savedAt = new Date().toISOString();
    try {
      window.localStorage.setItem(LAST_BACKUP_KEY, savedAt);
      setLastBackupAt(savedAt);
      setCurrentTime(Date.parse(savedAt));
      setNotice({ message: "Backup exported.", error: false });
    } catch (error) {
      setNotice({ message: `Backup downloaded, but its date could not be saved in this browser: ${getErrorMessage(error)}`, error: true });
    }
  }

  function exportCsv() {
    const headers = [
      "domain", "registrar", "expiryDate", "renewalPrice", "renewalCurrency", "autoRenew",
      "purchasePrice", "purchaseCurrency", "askingPrice", "status", "saleDate", "salePrice",
      "saleCurrency", "notes", "rdapStatus", "rdapRegistrationDate", "rdapExpiryDate",
      "rdapLastUpdated", "rdapStatusCodes", "rdapNameservers",
    ];
    const rows = domains.map((domain) => headers.map((header) => {
      const rdapField = header.startsWith("rdap") ? header.slice(4, 5).toLowerCase() + header.slice(5) : "";
      const value = rdapField
        ? domain.rdap?.[rdapField as keyof SavedRdap]
        : domain[header as keyof DomainRecord];
      return csvCell(Array.isArray(value) ? value.join("; ") : String(value ?? ""));
    }).join(","));
    const csv = `\uFEFF${[headers.map(csvCell).join(","), ...rows].join("\r\n")}`;
    downloadFile("domain-portfolio.csv", csv, "text/csv;charset=utf-8");
    setNotice({ message: "CSV exported. Spreadsheet formula-like values were escaped.", error: false });
  }

  function exportCalendar() {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const events: string[] = [];
    for (const domain of domains) {
      if (!domain.expiryDate) continue;
      for (const days of [30, 7]) {
        const reminder = shiftDate(domain.expiryDate, days);
        const expiry = localDate(domain.expiryDate);
        if (!reminder || !expiry || reminder < today) continue;
        const end = new Date(reminder);
        end.setDate(end.getDate() + 1);
        events.push([
          "BEGIN:VEVENT",
          `UID:${encodeURIComponent(domain.domain)}-${days}-${domain.expiryDate}@domain-portfolio.local`,
          `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${icsDate(reminder)}`,
          `DTEND;VALUE=DATE:${icsDate(end)}`,
          `SUMMARY:${escapeIcs(`${days}-day renewal reminder: ${domain.domain}`)}`,
          `DESCRIPTION:${escapeIcs(`Domain expiry date: ${domain.expiryDate}`)}`,
          "END:VEVENT",
        ].join("\r\n"));
      }
    }
    if (!events.length) {
      setNotice({ message: "No future 30-day or 7-day reminders can be created from the known expiry dates.", error: true });
      return;
    }
    const calendar = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Domain Portfolio//Renewal Reminders//EN", ...events, "END:VCALENDAR"].join("\r\n");
    downloadFile("domain-renewal-reminders.ics", calendar, "text/calendar;charset=utf-8");
    setNotice({ message: `${events.length} renewal reminder(s) exported. Domains without known expiry dates were skipped.`, error: false });
  }

  async function handleDomainFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportBusy(true);
    setImportDraft(null);
    try {
      const extension = file.name.toLowerCase().split(".").pop();
      let rows: ImportCell[][];
      let sheetName = "";
      if (extension === "csv") {
        rows = parseCsv(await file.text());
      } else if (extension === "xlsx") {
        const { default: readXlsxFile } = await import("read-excel-file/browser");
        const sheets = await readXlsxFile(file);
        if (!sheets.length) throw new Error("The Excel workbook has no worksheets.");
        sheetName = sheets[0].sheet;
        rows = sheets[0].data as ImportCell[][];
      } else {
        throw new Error("Choose a .csv or .xlsx file.");
      }
      if (rows.length < 2) throw new Error("The file must have a header row and at least one domain row.");
      const headers = rows[0].map((cell, index) => importCellText(cell) || `Column ${index + 1}`);
      const dataRows = rows.slice(1).filter((row) => row.some((cell) => importCellText(cell) !== ""));
      if (!dataRows.length) throw new Error("The file has a header row but no data rows.");
      setImportDraft({ filename: file.name, sheetName, headers, rows: dataRows });
      setImportMapping(suggestColumnMapping(headers));
      setImportDateOrder("");
      setDuplicateImportMode("skip");
      setNotice({
        message: `Read ${dataRows.length} row(s) from ${file.name} in this browser. Match columns and review the preview before importing.`,
        error: false,
      });
    } catch (error) {
      setNotice({ message: `Could not read the domain file: ${getErrorMessage(error)}`, error: true });
    } finally {
      setImportBusy(false);
      event.target.value = "";
    }
  }

  function updateImportMapping(field: ImportField, column: string) {
    setImportMapping((current) => ({ ...current, [field]: column }));
  }

  function exportImportTemplate() {
    const contents = `\uFEFF${TEMPLATE_HEADERS.map(csvCell).join(",")}\r\n`;
    downloadFile("domain-portfolio-import-template.csv", contents, "text/csv;charset=utf-8");
    setNotice({ message: "CSV import template downloaded. Dates should use YYYY-MM-DD or the selected slash-date order.", error: false });
  }

  function applyDomainImport() {
    const next = [...domainsRef.current];
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    let skipped = 0;
    const invalid = importPreview.filter((row) => row.kind === "invalid").length;
    for (const row of importPreview) {
      if (row.kind === "invalid") continue;
      const domain = row.values.domain?.trim() ?? "";
      const key = normalizedDomain(domain);
      const existingIndex = next.findIndex((item) => normalizedDomain(item.domain) === key);
      if (existingIndex < 0) {
        const record: DomainRecord = { ...EMPTY_FORM, domain };
        for (const field of IMPORT_FIELDS) {
          const value = row.values[field.key];
          if (value !== undefined) Object.assign(record, { [field.key]: value });
        }
        next.push(record);
        added += 1;
        continue;
      }
      if (duplicateImportMode === "skip") {
        skipped += 1;
        continue;
      }
      const existing = next[existingIndex];
      const updates: Record<string, string> = {};
      for (const field of IMPORT_FIELDS) {
        if (field.key === "domain") continue;
        const value = row.values[field.key];
        if (value !== undefined && value !== "" && value !== existing[field.key]) updates[field.key] = value;
      }
      if (Object.keys(updates).length) {
        next[existingIndex] = { ...existing, ...updates };
        updated += 1;
      } else {
        unchanged += 1;
      }
    }
    if (!added && !updated) {
      setNotice({
        message: `Nothing changed. ${skipped} duplicate(s) skipped, ${unchanged} duplicate(s) already matched, ${invalid} invalid row(s).`,
        error: invalid > 0,
      });
      return;
    }
    if (commit(next)) {
      setSelectedDomains([]);
      setImportDraft(null);
      setNotice({
        message: `Import complete: ${added} new domain(s), ${updated} duplicate(s) updated, ${skipped} duplicate(s) skipped, ${unchanged} unchanged, ${invalid} invalid row(s) skipped.`,
        error: invalid > 0,
      });
    }
  }

  async function importBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const backup: unknown = JSON.parse(await file.text());
      if (!backup || typeof backup !== "object" || !("format" in backup) || !("version" in backup) ||
          !("domains" in backup) || backup.format !== BACKUP_FORMAT || backup.version !== 1 ||
          !Array.isArray(backup.domains) || !backup.domains.every(validateRecord)) {
        throw new Error("This is not a valid domain portfolio backup.");
      }
      const imported = backup.domains.map(normalizeRecord);
      if (!hasUniqueDomains(imported)) throw new Error("The backup contains duplicate domains.");
      if (domains.length && !window.confirm(`Replace your current ${domains.length} domain(s) with ${imported.length} from this backup?`)) return;
      if (commit(imported)) {
        setSelectedDomains([]);
        setForm(EMPTY_FORM);
        setEditingDomain("");
        setNotice({ message: `${imported.length} domain(s) restored from backup.`, error: false });
      }
    } catch (error) {
      setNotice({ message: `Backup import failed: ${getErrorMessage(error)}`, error: true });
    } finally {
      event.target.value = "";
    }
  }

  function expiringWithin(days: number) {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const end = new Date(start);
    end.setDate(end.getDate() + days);
    return domains.filter((domain) => {
      if (!domain.expiryDate || !isValidDate(domain.expiryDate)) return false;
      const [year, month, day] = domain.expiryDate.split("-").map(Number);
      const expiry = new Date(year, month - 1, day);
      return expiry >= start && expiry <= end;
    }).sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  }

  function toggleSelected(domain: string, checked: boolean) {
    setSelectedDomains((current) => checked
      ? current.includes(domain) ? current : [...current, domain]
      : current.filter((entry) => entry !== domain));
  }

  function toggleVisibleSelection(checked: boolean) {
    const visible = filteredDomains.map((item) => normalizedDomain(item.domain));
    setSelectedDomains((current) => checked
      ? [...new Set([...current, ...visible])]
      : current.filter((domain) => !visible.includes(domain)));
  }

  function importRowSummary(row: ImportPreviewRow) {
    const mappedValues = IMPORT_FIELDS.filter((field) => field.key !== "domain" &&
      row.values[field.key] !== undefined && row.values[field.key] !== "");
    if (row.kind === "duplicate" && duplicateImportMode === "update") {
      const current = domains.find((item) => normalizedDomain(item.domain) === normalizedDomain(row.domain));
      if (current) {
        const changes = mappedValues
          .filter((field) => current[field.key] !== row.values[field.key])
          .map((field) => `${field.label}: ${String(current[field.key] || "unknown")} → ${row.values[field.key]}`);
        return changes.length ? changes.join(" · ") : "No nonblank changes.";
      }
    }
    return mappedValues.length
      ? mappedValues.map((field) => `${field.label}: ${row.values[field.key]}`).join(" · ")
      : "No additional mapped values.";
  }

  return (
    <main className="shell">
      <header className="page-header">
        <div>
          <div className="eyebrow">Portfolio overview</div>
          <h1>Domain monitor</h1>
          <p className="sub">A private, local place to track domains, renewals and next steps.</p>
        </div>
        <div className="toolbar">
          <label className={`button${importBusy ? " disabled" : ""}`} htmlFor="domainFile">
            {importBusy ? "Reading file…" : "Import domains"}
          </label>
          <input id="domainFile" type="file" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            hidden disabled={importBusy} onChange={handleDomainFile} />
          <button className="button" type="button" onClick={exportImportTemplate}>CSV template</button>
          <button className="button" type="button" onClick={exportBackup}>Export backup</button>
          <button className="button" type="button" onClick={exportCsv}>Export CSV</button>
          <button className="button" type="button" onClick={exportCalendar}>Renewal calendar</button>
          <label className="button" htmlFor="importFile">Import backup</label>
          <input id="importFile" type="file" accept=".json,application/json" hidden onChange={importBackup} />
        </div>
      </header>

      {notice && <div className={`notice${notice.error ? " error" : ""}`} role="status" aria-live="polite">{notice.message}</div>}
      <div className={`backup-reminder${!lastBackupAt || (currentTime > 0 && currentTime - Date.parse(lastBackupAt) > 30 * 86400000) ? " due" : ""}`}>
        Last backup: {lastBackupAt ? formatDate(lastBackupAt) : "never"}.
        {!lastBackupAt || (currentTime > 0 && currentTime - Date.parse(lastBackupAt) > 30 * 86400000)
          ? " Please download a backup; backups older than 30 days need refreshing."
          : " Your backup is less than 30 days old."}
      </div>

      {importDraft && (
        <section className="panel import-panel" aria-label="Import domains preview">
          <div className="panel-head">
            <h2>Import domains</h2>
            <span className="hint">{importDraft.filename}{importDraft.sheetName ? ` · worksheet: ${importDraft.sheetName}` : ""} · read in this browser only</span>
          </div>
          <p className="hint import-instructions">
            Match the file columns below. Only Domain is required. Blank cells on duplicate rows are never used to clear saved values.
          </p>
          <div className="import-options">
            {IMPORT_FIELDS.map((field) => (
              <div className="field" key={field.key}>
                <label htmlFor={`import-map-${field.key}`}>{field.label}{field.key === "domain" ? " *" : ""}</label>
                <select id={`import-map-${field.key}`} className="control" value={importMapping[field.key]}
                  onChange={(event) => updateImportMapping(field.key, event.target.value)}>
                  <option value="">Not mapped</option>
                  {importDraft.headers.map((header, index) => (
                    <option key={`${index}-${header}`} value={String(index)}>{header} (column {index + 1})</option>
                  ))}
                </select>
              </div>
            ))}
            <div className="field">
              <label htmlFor="importDateOrder">Slash date order (for example 03/04/2027)</label>
              <select id="importDateOrder" className="control" value={importDateOrder}
                onChange={(event) => setImportDateOrder(event.target.value as ImportDateOrder)}>
                <option value="">Choose if dates use slashes</option>
                <option value="day-first">Day first (03/04 = 3 April)</option>
                <option value="month-first">Month first (03/04 = March 4)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="duplicateImportMode">When a domain already exists</label>
              <select id="duplicateImportMode" className="control" value={duplicateImportMode}
                onChange={(event) => setDuplicateImportMode(event.target.value as DuplicateImportMode)}>
                <option value="skip">Skip duplicates (default)</option>
                <option value="update">Update with nonblank cells</option>
              </select>
            </div>
          </div>
          <div className="import-counts" aria-live="polite">
            <span className="import-new">{importCounts.newRows} new</span>
            <span className="import-duplicate">{importCounts.duplicateRows} duplicate</span>
            <span className="import-invalid">{importCounts.invalidRows} invalid</span>
          </div>
          <div className="import-preview-wrap">
            <table className="import-preview">
              <thead><tr><th>File row</th><th>Domain</th><th>Preview</th></tr></thead>
              <tbody>
                {importPreview.map((row) => (
                  <tr className={`import-${row.kind}`} key={row.rowNumber}>
                    <td data-label="File row">{row.rowNumber}</td>
                    <td data-label="Domain">{row.domain || "unknown"}</td>
                    <td data-label="Preview">
                      <strong>{row.kind === "new" ? "New" : row.kind === "duplicate"
                        ? row.duplicateInPortfolio ? "Duplicate · in portfolio" : "Duplicate · in file"
                        : "Invalid"}</strong>
                      <div>{row.kind === "invalid" ? row.errors.join(" ") : importRowSummary(row)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="editor-actions">
            <button className="button primary" type="button"
              disabled={!importCounts.newRows && (duplicateImportMode === "skip" || !importCounts.duplicateRows)}
              onClick={applyDomainImport}>
              Import {importCounts.newRows} new{duplicateImportMode === "update" ? `, update ${importCounts.duplicateRows} duplicate` : ""}
            </button>
            <button className="button" type="button" onClick={() => setImportDraft(null)}>Cancel import</button>
          </div>
          <p className="hint import-privacy">Files are parsed locally in your browser and are not sent to the server. Imports do not perform registry lookups.</p>
        </section>
      )}

      <section className="panel lookup-panel">
        <div className="panel-head">
          <h2>Domain lookup</h2>
          <span className="hint">One domain per lookup · results cached for a few hours</span>
        </div>
        <form className="lookup-form" onSubmit={(event) => { event.preventDefault(); void performLookup(false); }}>
          <div className="field lookup-domain">
            <label htmlFor="lookupDomain">Domain name</label>
            <input id="lookupDomain" className="control" required autoComplete="off" placeholder="example.com"
              value={lookupDomain} onChange={(event) => setLookupDomain(event.target.value)} />
          </div>
          <button className="button primary" type="submit" disabled={lookupBusy}>{lookupBusy ? "Looking up…" : "Look up"}</button>
          <button className="button" type="button" disabled={lookupBusy} onClick={() => void performLookup(true)}>Refresh</button>
        </form>
        <div className="lookup-message" role="status" aria-live="polite">{lookupMessage}</div>
        {lookupResult && (
          <div className="lookup-result">
            <div className={`lookup-status ${lookupResult.status}`}>
              {lookupResult.domain} · {lookupResult.status === "registered" ? "Registered" : lookupResult.status === "not_found" ? "Not found" : "Lookup not supported"}
            </div>
            <dl className="lookup-fields">
              <LookupField label="Registrar" value={lookupResult.registrar} />
              <LookupField label="Registration date" value={formatDate(lookupResult.registrationDate)} />
              <LookupField label="Expiry date" value={formatDate(lookupResult.expiryDate)} />
              <LookupField label="Last update" value={formatDate(lookupResult.lastUpdated)} />
              <LookupField label="Status codes" value={lookupResult.statusCodes.length ? lookupResult.statusCodes.join(", ") : "unknown"} />
              <LookupField label="Nameservers" value={lookupResult.nameservers.length ? lookupResult.nameservers.join(", ") : "unknown"} />
              <LookupField label="Checked" value={formatDate(lookupResult.checkedAt)} />
            </dl>
            <div className="lookup-actions">
              <button className="button primary" type="button" onClick={saveLookupToPortfolio}>Save to portfolio</button>
              {lookupResult.lookupUrl && <a className="lookup-link" href={lookupResult.lookupUrl} target="_blank" rel="noopener noreferrer">Open official registry information</a>}
            </div>
          </div>
        )}
      </section>

      <section className="grid metrics" aria-label="Portfolio totals">
        <article className="card">
          <div className="metric-label">Total domains</div>
          <div className="metric-value">{domains.length}</div>
          <div className="metric-note">Saved domain entries</div>
        </article>
        <article className="card">
          <div className="metric-label">Renewal cost by currency</div>
          <div className="currency-totals">
            {renewalTotals.groups.length
              ? renewalTotals.groups.map(([currency, value]) => (
                <span className="currency-total" key={currency}>
                  {currency} {new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)}
                </span>
              ))
              : <span className="metric-note">unknown</span>}
          </div>
          <div className="metric-note">
            {renewalTotals.missing ? `${renewalTotals.missing} renewal price(s) unknown · ` : ""}
            Totals use entered prices only; currencies are not converted.
          </div>
        </article>
        <article className="card">
          <div className="metric-label">Realized profit by currency</div>
          <div className="currency-totals">
            {profitTotals.groups.length
              ? profitTotals.groups.map(([currency, value]) => (
                <span className="currency-total" key={currency}>
                  {currency} {new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)}
                </span>
              ))
              : <span className="metric-note">unknown</span>}
          </div>
          <div className="metric-note">
            {profitTotals.notComparable ? `${profitTotals.notComparable} sold domain(s) excluded because prices or matching currencies are unknown. ` : ""}
            Only entered purchase and sale prices in the same known currency are included.
          </div>
        </article>
      </section>

      <section className="panel action-panel">
        <div className="panel-head">
          <h2>Action needed</h2>
          <span className="hint">{actionNeeded.length} domain(s) need attention</span>
        </div>
        {actionNeeded.length ? (
          <ul className="action-list">
            {actionNeeded.map(({ domain, reasons }) => (
              <li key={domain.domain}>
                <strong>{domain.domain}</strong>
                <span className="action-reasons">{reasons.join(" · ")}</span>
                <span className="expiry-date">{domain.expiryDate ? formatPortfolioDate(domain.expiryDate) : "expiry unknown"}</span>
              </li>
            ))}
          </ul>
        ) : <p className="hint">No expired, soon-expiring, or auto-renew-unknown/off domains.</p>}
      </section>

      <section className="grid section-grid">
        <article className="panel">
          <div className="panel-head"><h2>Upcoming expirations</h2><span className="hint">Within each window · soonest first</span></div>
          <div className="grid expiry-grid">
            {[30, 60, 90].map((days) => {
              const upcoming = expiringWithin(days);
              return (
                <div className="expiry-box" key={days}>
                  <div className="expiry-title">Next {days} days · cumulative</div>
                  <div className="expiry-count">{upcoming.length}</div>
                  <ul className="expiry-list">
                    {upcoming.length
                      ? upcoming.map((domain) => (
                        <li key={domain.domain}>
                          <span title={domain.domain}>{domain.domain}</span>
                          <time className="expiry-date">{formatPortfolioDate(domain.expiryDate)}</time>
                        </li>
                      ))
                      : <li><span className="hint">No domains in this window</span></li>}
                  </ul>
                </div>
              );
            })}
          </div>
        </article>
        <article className="panel">
          <div className="panel-head"><h2>Add several domains</h2><span className="hint">One domain per line</span></div>
          <div className="bulk-row">
            <div className="field">
              <label htmlFor="bulkDomains">Domain names</label>
              <textarea id="bulkDomains" className="control" placeholder={"example.com\nexample.net"} value={bulkNames}
                onChange={(event) => setBulkNames(event.target.value)} />
            </div>
            <button className="button primary" type="button" onClick={handleBulkAdd}>Add names</button>
          </div>
          <p className="hint bulk-hint">Added names start with other details unknown. Fill them in later using Edit.</p>
        </article>
      </section>

      <section className="panel" id="editorPanel">
        <div className="panel-head">
          <h2>{editingDomain ? `Edit ${form.domain}` : "Add a domain"}</h2>
          <span className="hint">Only the domain is required; blank fields stay unknown.</span>
        </div>
        <form onSubmit={handleDomainSubmit}>
          <div className="editor-grid">
            <Field label="Domain *" name="domain" value={form.domain} onChange={updateForm} required className="span-2" placeholder="example.com" />
            <Field label="Registrar" name="registrar" value={form.registrar} onChange={updateForm} />
            <Field label="Expiry date" name="expiryDate" value={form.expiryDate} onChange={updateForm} type="date" />
            <Field label="Renewal price" name="renewalPrice" value={form.renewalPrice} onChange={updateForm} type="number" min="0" step="any" />
            <Field label="Renewal currency (ISO code)" name="renewalCurrency" value={form.renewalCurrency} onChange={updateForm} maxLength={3} pattern="[A-Za-z]{3}" placeholder="e.g. USD" />
            <div className="field">
              <label htmlFor="autoRenew">Auto-renew</label>
              <select id="autoRenew" name="autoRenew" className="control" value={form.autoRenew} onChange={updateForm}>
                <option value="">Unknown</option><option value="yes">Yes</option><option value="no">No</option>
              </select>
            </div>
            <Field label="Purchase price" name="purchasePrice" value={form.purchasePrice} onChange={updateForm} type="number" min="0" step="any" />
            <Field label="Purchase currency (ISO code)" name="purchaseCurrency" value={form.purchaseCurrency ?? ""} onChange={updateForm} maxLength={3} pattern="[A-Za-z]{3}" placeholder="e.g. USD" />
            <Field label="Asking price" name="askingPrice" value={form.askingPrice} onChange={updateForm} type="number" min="0" step="any" />
            <div className="field">
              <label htmlFor="status">Status</label>
              <select id="status" name="status" className="control" value={form.status} onChange={updateForm}>
                <option value="">Unknown</option><option value="Keep">Keep</option><option value="Sell">Sell</option><option value="Drop">Drop</option><option value="Sold">Sold</option>
              </select>
            </div>
            {form.status === "Sold" && <>
              <Field label="Sale date" name="saleDate" value={form.saleDate ?? ""} onChange={updateForm} type="date" />
              <Field label="Sale price" name="salePrice" value={form.salePrice ?? ""} onChange={updateForm} type="number" min="0" step="any" />
              <Field label="Sale currency (ISO code)" name="saleCurrency" value={form.saleCurrency ?? ""} onChange={updateForm} maxLength={3} pattern="[A-Za-z]{3}" placeholder="e.g. USD" />
            </>}
            <div className="field span-4">
              <label htmlFor="notes">Notes</label>
              <textarea id="notes" name="notes" className="control" value={form.notes} onChange={updateForm} />
            </div>
          </div>
          <div className="editor-actions">
            <button className="button primary" type="submit" disabled={lookupBusy}>{editingDomain ? "Save changes" : "Add domain"}</button>
            {editingDomain && <button className="button" type="button" onClick={() => { setEditingDomain(""); setForm(EMPTY_FORM); }}>Cancel edit</button>}
          </div>
        </form>
      </section>

      <section className="panel table-panel">
        <div className="table-head">
          <div><h2>Domains</h2><div className="hint">{filteredDomains.length} of {domains.length} domains</div></div>
          <div className="filters">
            <label className="field sort-control" htmlFor="sortBy"><span>Sort by</span>
              <select id="sortBy" className="control" value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)}>
                <option value="name">Name</option><option value="expiry">Expiry (soonest)</option><option value="price">Renewal price (low to high)</option>
              </select>
            </label>
            <label className="sr-only" htmlFor="search">Search domains</label>
            <input id="search" className="control search" type="search" placeholder="Search domains or notes" value={search} onChange={(event) => setSearch(event.target.value)} />
            <label className="sr-only" htmlFor="extensionFilter">Filter by extension</label>
            <select id="extensionFilter" className="control" value={extensionFilter} onChange={(event) => setExtensionFilter(event.target.value)}>
              <option value="">All extensions</option>{extensions.map((extension) => <option key={extension}>{extension}</option>)}
            </select>
            <label className="sr-only" htmlFor="registrarFilter">Filter by registrar</label>
            <select id="registrarFilter" className="control" value={registrarFilter} onChange={(event) => setRegistrarFilter(event.target.value)}>
              <option value="">All registrars</option>{registrars.map((registrar) => <option key={registrar}>{registrar}</option>)}
            </select>
            <label className="sr-only" htmlFor="statusFilter">Filter by status</label>
            <select id="statusFilter" className="control" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">All statuses</option><option value="Keep">Keep</option><option value="Sell">Sell</option><option value="Drop">Drop</option><option value="Sold">Sold</option><option value="__unknown__">Unknown</option>
            </select>
          </div>
          <div className="selection-actions">
            <span className="hint">{selectedDomains.length} selected · lookups run one at a time (max 20 per 10 minutes)</span>
            <button className="button primary" type="button" disabled={lookupBusy || !selectedDomains.length} onClick={() => void handleUpdateSelected()}>
              {lookupBusy ? "Updating…" : "Update selected from registry"}
            </button>
            <button className="button" type="button" disabled={!filteredDomains.length || lookupBusy}
              onClick={() => toggleVisibleSelection(!filteredDomains.every((item) => selectedDomains.includes(normalizedDomain(item.domain))))}>
              {filteredDomains.length && filteredDomains.every((item) => selectedDomains.includes(normalizedDomain(item.domain))) ? "Deselect visible" : "Select visible"}
            </button>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th><input type="checkbox" aria-label="Select all visible domains" checked={filteredDomains.length > 0 && filteredDomains.every((item) => selectedDomains.includes(normalizedDomain(item.domain)))} onChange={(event) => toggleVisibleSelection(event.target.checked)} /></th>
              <th>Domain</th><th>Registrar</th><th>Expiry date</th><th>Renewal price</th><th>Auto-renew</th><th>Purchase price</th><th>Asking price</th><th>Status</th><th>Sale date</th><th>Sale price</th><th>Profit</th><th>RDAP details</th><th>Notes</th><th>Actions</th>
            </tr></thead>
            <tbody>
              {filteredDomains.length
                ? filteredDomains.map((item) => (
                  <tr key={normalizedDomain(item.domain)}>
                    <td data-label="Select"><input type="checkbox" aria-label={`Select ${item.domain}`} checked={selectedDomains.includes(normalizedDomain(item.domain))} onChange={(event) => toggleSelected(normalizedDomain(item.domain), event.target.checked)} /></td>
                    <td className="domain" data-label="Domain">{item.domain}</td>
                    <td data-label="Registrar">{item.registrar || "unknown"}</td>
                    <td data-label="Expiry date">{formatPortfolioDate(item.expiryDate)}</td>
                    <td data-label="Renewal price">{item.renewalPrice === "" ? "unknown" : `${formatAmount(item.renewalPrice)} ${item.renewalCurrency || "(currency unknown)"}`}</td>
                    <td data-label="Auto-renew">{item.autoRenew === "yes" ? "Yes" : item.autoRenew === "no" ? "No" : "unknown"}</td>
                    <td data-label="Purchase price">{item.purchasePrice === "" ? "unknown" : `${formatAmount(item.purchasePrice)} ${item.purchaseCurrency || "(currency unknown)"}`}</td>
                    <td data-label="Asking price">{formatAmount(item.askingPrice)}</td>
                    <td data-label="Status">{item.status || "unknown"}</td>
                    <td data-label="Sale date">{formatPortfolioDate(item.saleDate ?? "")}</td>
                    <td data-label="Sale price">{!item.salePrice ? "unknown" : `${formatAmount(item.salePrice)} ${item.saleCurrency || "(currency unknown)"}`}</td>
                    <td data-label="Profit">{item.status === "Sold" && item.purchasePrice && item.salePrice && item.purchaseCurrency && item.purchaseCurrency === item.saleCurrency
                      ? `${formatAmount(String(Number(item.salePrice) - Number(item.purchasePrice)))} ${item.saleCurrency}`
                      : "unknown"}</td>
                    <td data-label="RDAP details">
                      {item.rdap ? (
                        <details className="rdap-details">
                          <summary>{item.rdap.status === "registered" ? "Registered" : item.rdap.status === "not_found" ? "Not found" : "Lookup not supported"}</summary>
                          <div>
                            Registration: {formatDate(item.rdap.registrationDate)}<br />
                            Expiry: {formatDate(item.rdap.expiryDate)}<br />
                            Last update: {formatDate(item.rdap.lastUpdated)}<br />
                            Status codes: {item.rdap.statusCodes.length ? item.rdap.statusCodes.join(", ") : "unknown"}<br />
                            Nameservers: {item.rdap.nameservers.length ? item.rdap.nameservers.join(", ") : "unknown"}
                          </div>
                        </details>
                      ) : "unknown"}
                    </td>
                    <td className="notes" data-label="Notes">{item.notes || "unknown"}</td>
                    <td data-label="Actions"><div className="actions">
                      <button className="small-button" type="button" disabled={lookupBusy} onClick={() => void handleUpdateOne(normalizedDomain(item.domain))}>Update from registry</button>
                      <button className="small-button" type="button" disabled={lookupBusy} onClick={() => handleEdit(normalizedDomain(item.domain))}>Edit</button>
                      <button className="small-button delete" type="button" disabled={lookupBusy} onClick={() => handleDelete(normalizedDomain(item.domain))}>Delete</button>
                    </div></td>
                  </tr>
                ))
                : <tr><td className="empty" colSpan={15}>{domains.length ? "No domains match these filters." : "Your list is empty. Add a domain above or paste several names."}</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="footer-note">Portfolio entries stay in this browser. A lookup sends only the queried domain through this app’s API route to the registry RDAP service; owner contact details are never collected or saved. Back up the list before changing browsers or devices. Blank fields display as “unknown”; no values are inferred.</p>
      </section>
    </main>
  );
}

type FieldProps = {
  label: string;
  name: keyof Omit<DomainRecord, "rdap" | "autoRenew" | "status" | "notes">;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => void;
  className?: string;
  type?: string;
  required?: boolean;
  min?: string;
  step?: string;
  maxLength?: number;
  pattern?: string;
  placeholder?: string;
};

function Field({ label, name, value, onChange, className = "", type = "text", ...attributes }: FieldProps) {
  const id = name;
  return (
    <div className={`field ${className}`}>
      <label htmlFor={id}>{label}</label>
      <input id={id} name={name} className="control" type={type} value={value} onChange={onChange} autoComplete="off" {...attributes} />
    </div>
  );
}

function LookupField({ label, value }: { label: string; value: string }) {
  return <div className="lookup-field"><dt>{label}</dt><dd>{value || "unknown"}</dd></div>;
}
