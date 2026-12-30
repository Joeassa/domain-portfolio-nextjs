"use client";

import { ChangeEvent, FormEvent, useEffect, useMemo, useState } from "react";

type Status = "" | "Keep" | "Sell" | "Drop";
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
  askingPrice: string;
  status: Status;
  notes: string;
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

const STORAGE_KEY = "domain-portfolio-manual-v1";
const BACKUP_FORMAT = "domain-portfolio-backup";
const STATUSES: Status[] = ["Keep", "Sell", "Drop"];
const AUTO_RENEW_VALUES: AutoRenew[] = ["", "yes", "no"];

const EMPTY_FORM: DomainRecord = {
  domain: "",
  registrar: "",
  expiryDate: "",
  renewalPrice: "",
  renewalCurrency: "",
  autoRenew: "",
  purchasePrice: "",
  askingPrice: "",
  status: "",
  notes: "",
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
    "purchasePrice", "askingPrice", "status", "notes", "rdap",
  ];
  if (!Object.keys(value).every((key) => allowed.includes(key))) return false;
  if (typeof record.domain !== "string" || !record.domain.trim() || /\s/.test(record.domain.trim())) return false;
  if (typeof record.registrar !== "string" || typeof record.expiryDate !== "string" ||
      typeof record.renewalPrice !== "string" || typeof record.renewalCurrency !== "string" ||
      typeof record.autoRenew !== "string" || typeof record.purchasePrice !== "string" ||
      typeof record.askingPrice !== "string" || typeof record.status !== "string" ||
      typeof record.notes !== "string") return false;
  if (!isValidDate(record.expiryDate) || !isValidPrice(record.renewalPrice) ||
      !isValidPrice(record.purchasePrice) || !isValidPrice(record.askingPrice)) return false;
  if (record.renewalCurrency && !/^[A-Za-z]{3}$/.test(record.renewalCurrency)) return false;
  if (!AUTO_RENEW_VALUES.includes(record.autoRenew as AutoRenew)) return false;
  if (record.status && !STATUSES.includes(record.status as Status)) return false;
  if (record.rdap !== undefined && record.rdap !== null && !isSavedRdap(record.rdap)) return false;
  return true;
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

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (!saved) return;
      const parsed: unknown = JSON.parse(saved);
      if (!Array.isArray(parsed) || !parsed.every(validateRecord) || !hasUniqueDomains(parsed)) {
        throw new Error("Saved data is not a valid domain list.");
      }
      // Load browser-only storage after hydration to avoid an SSR mismatch.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDomains(parsed);
    } catch (error) {
      setNotice({ message: `Could not read the saved list: ${getErrorMessage(error)} Import a valid backup to recover it.`, error: true });
    }
  }, []);

  const filteredDomains = useMemo(() => {
    const query = search.trim().toLowerCase();
    return domains.filter((item) => {
      const haystack = [
        item.domain, item.registrar, item.expiryDate, item.renewalPrice, item.renewalCurrency,
        item.autoRenew, item.purchasePrice, item.askingPrice, item.status, item.notes,
      ].join(" ").toLowerCase();
      return (!query || haystack.includes(query)) &&
        (!extensionFilter || expiryDateForDomain(item.domain) === extensionFilter) &&
        (!registrarFilter || item.registrar === registrarFilter) &&
        (!statusFilter || (statusFilter === "__unknown__" ? !item.status : item.status === statusFilter));
    }).sort((a, b) => a.domain.localeCompare(b.domain));
  }, [domains, search, extensionFilter, registrarFilter, statusFilter]);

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

  function commit(next: DomainRecord[]) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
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
    if (!isValidPrice(record.renewalPrice) || !isValidPrice(record.purchasePrice) || !isValidPrice(record.askingPrice)) {
      setNotice({ message: "Prices must be non-negative numbers or blank.", error: true });
      return;
    }
    if (record.renewalCurrency && !/^[A-Z]{3}$/.test(record.renewalCurrency)) {
      setNotice({ message: "Renewal currency must be a three-letter ISO code or blank.", error: true });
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
    setForm({ ...EMPTY_FORM, ...item });
    document.getElementById("editorPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function handleDelete(domain: string) {
    const item = domains.find((entry) => normalizedDomain(entry.domain) === domain);
    if (!item || !window.confirm(`Delete "${item.domain}"? This cannot be undone.`)) return;
    if (commit(domains.filter((entry) => normalizedDomain(entry.domain) !== domain))) {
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
    setNotice({ message: "Backup exported.", error: false });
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
      const imported = backup.domains;
      if (!hasUniqueDomains(imported)) throw new Error("The backup contains duplicate domains.");
      if (domains.length && !window.confirm(`Replace your current ${domains.length} domain(s) with ${imported.length} from this backup?`)) return;
      if (commit(imported)) {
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

  return (
    <main className="shell">
      <header className="page-header">
        <div>
          <div className="eyebrow">Portfolio overview</div>
          <h1>Domain monitor</h1>
          <p className="sub">A private, local place to track domains, renewals and next steps.</p>
        </div>
        <div className="toolbar">
          <button className="button" type="button" onClick={exportBackup}>Export backup</button>
          <label className="button" htmlFor="importFile">Import backup</label>
          <input id="importFile" type="file" accept=".json,application/json" hidden onChange={importBackup} />
        </div>
      </header>

      {notice && <div className={`notice${notice.error ? " error" : ""}`} role="status" aria-live="polite">{notice.message}</div>}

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
            <Field label="Asking price" name="askingPrice" value={form.askingPrice} onChange={updateForm} type="number" min="0" step="any" />
            <div className="field">
              <label htmlFor="status">Status</label>
              <select id="status" name="status" className="control" value={form.status} onChange={updateForm}>
                <option value="">Unknown</option><option value="Keep">Keep</option><option value="Sell">Sell</option><option value="Drop">Drop</option>
              </select>
            </div>
            <div className="field span-4">
              <label htmlFor="notes">Notes</label>
              <textarea id="notes" name="notes" className="control" value={form.notes} onChange={updateForm} />
            </div>
          </div>
          <div className="editor-actions">
            <button className="button primary" type="submit">{editingDomain ? "Save changes" : "Add domain"}</button>
            {editingDomain && <button className="button" type="button" onClick={() => { setEditingDomain(""); setForm(EMPTY_FORM); }}>Cancel edit</button>}
          </div>
        </form>
      </section>

      <section className="panel table-panel">
        <div className="table-head">
          <div><h2>Domains</h2><div className="hint">{filteredDomains.length} of {domains.length} domains</div></div>
          <div className="filters">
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
              <option value="">All statuses</option><option value="Keep">Keep</option><option value="Sell">Sell</option><option value="Drop">Drop</option><option value="__unknown__">Unknown</option>
            </select>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Domain</th><th>Registrar</th><th>Expiry date</th><th>Renewal price</th><th>Auto-renew</th><th>Purchase price</th><th>Asking price</th><th>Status</th><th>RDAP details</th><th>Notes</th><th>Actions</th></tr></thead>
            <tbody>
              {filteredDomains.length
                ? filteredDomains.map((item) => (
                  <tr key={item.domain}>
                    <td className="domain">{item.domain}</td>
                    <td>{item.registrar || "unknown"}</td>
                    <td>{formatPortfolioDate(item.expiryDate)}</td>
                    <td>{item.renewalPrice === "" ? "unknown" : `${formatAmount(item.renewalPrice)} ${item.renewalCurrency || "(currency unknown)"}`}</td>
                    <td>{item.autoRenew === "yes" ? "Yes" : item.autoRenew === "no" ? "No" : "unknown"}</td>
                    <td>{formatAmount(item.purchasePrice)}</td>
                    <td>{formatAmount(item.askingPrice)}</td>
                    <td>{item.status || "unknown"}</td>
                    <td>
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
                    <td className="notes">{item.notes || "unknown"}</td>
                    <td><div className="actions">
                      <button className="small-button" type="button" onClick={() => handleEdit(normalizedDomain(item.domain))}>Edit</button>
                      <button className="small-button delete" type="button" onClick={() => handleDelete(normalizedDomain(item.domain))}>Delete</button>
                    </div></td>
                  </tr>
                ))
                : <tr><td className="empty" colSpan={11}>{domains.length ? "No domains match these filters." : "Your list is empty. Add a domain above or paste several names."}</td></tr>}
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
