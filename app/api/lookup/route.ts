import { domainToASCII } from "node:url";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 30;
export const dynamic = "force-dynamic";

const BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json";
const RESULT_TTL_MS = 3 * 60 * 60 * 1000;
const BOOTSTRAP_TTL_MS = 6 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 9000;
const MAX_BOOTSTRAP_BYTES = 4 * 1024 * 1024;
const MAX_RDAP_BYTES = 1024 * 1024;
const MAX_CACHE_ENTRIES = 256;
const RATE_LIMIT_COUNT = 20;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

const OFFICIAL_LOOKUP_PAGES: Record<string, string> = {
  com: "https://lookup.icann.org/en/lookup",
  nl: "https://www.sidn.nl/whois",
  ma: "https://www.registre.ma/ressources/whois",
};

type LookupStatus = "registered" | "not_found" | "unsupported";
type PublicLookup = {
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
type CachedLookup = { value: PublicLookup; expiresAt: number };
type BootstrapService = [string[], string[]];
type RateBucket = { count: number; resetAt: number };
type TimedFetchResult = { response: Response; json: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type ServerGlobals = typeof globalThis & {
  __domainPortfolioLookupCache?: Map<string, CachedLookup>;
  __domainPortfolioRateBuckets?: Map<string, RateBucket>;
  __domainPortfolioBootstrapCache?: BootstrapService[];
  __domainPortfolioBootstrapExpiresAt?: number;
  __domainPortfolioBootstrapRequest?: Promise<BootstrapService[]>;
};

const serverGlobals = globalThis as ServerGlobals;
const resultCache = serverGlobals.__domainPortfolioLookupCache ??=
  new Map<string, CachedLookup>();
const rateBuckets = serverGlobals.__domainPortfolioRateBuckets ??=
  new Map<string, RateBucket>();

class LookupError extends Error {
  statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "LookupError";
    this.statusCode = statusCode;
  }
}

function jsonError(status: number, message: string, headers?: HeadersInit) {
  console.error(`[lookup] HTTP ${status} error: ${message}`);
  return NextResponse.json({ message }, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

function normalizeDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\.$/, "");
  if (!trimmed || trimmed.length > 253 || /[\s/:@?#\\]/.test(trimmed)) return null;
  const ascii = domainToASCII(trimmed).toLowerCase();
  if (!ascii || ascii.length > 253) return null;
  const labels = ascii.split(".");
  if (labels.length < 2 || labels.some((label) =>
    label.length < 1 || label.length > 63 ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
  )) return null;
  return ascii;
}

function checkRateLimit(userId: string) {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
  let bucket = rateBuckets.get(userId);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
  }
  if (bucket.count >= RATE_LIMIT_COUNT) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  bucket.count += 1;
  rateBuckets.set(userId, bucket);
  while (rateBuckets.size > 5000) rateBuckets.delete(rateBuckets.keys().next().value!);
  return { allowed: true, retryAfter: 0 };
}

function putCache(domain: string, value: PublicLookup) {
  const now = Date.now();
  for (const [key, cached] of resultCache) {
    if (cached.expiresAt <= now) resultCache.delete(key);
  }
  resultCache.delete(domain);
  while (resultCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = resultCache.keys().next().value;
    if (oldest === undefined) break;
    resultCache.delete(oldest);
  }
  resultCache.set(domain, { value, expiresAt: now + RESULT_TTL_MS });
}

async function fetchJson(url: string, headers: HeadersInit, byteLimit: number): Promise<TimedFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "GET",
      headers,
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store",
    });
    console.info(`[rdap] upstream HTTP status: ${response.status}`);
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new Error("The registry returned an unsupported redirect.");
    }
    if (response.status === 429 || !response.ok) {
      await response.body?.cancel();
      return { response, json: null };
    }
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > byteLimit) throw new Error("The registry response was too large.");
    if (!response.body) throw new Error("The registry returned an empty response.");

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > byteLimit) {
        await reader.cancel();
        throw new Error("The registry response was too large.");
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return { response, json: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
    } catch {
      throw new Error("The registry returned invalid JSON.");
    }
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : "Unknown fetch error";
    console.error(`[rdap] upstream error: ${message}`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function getBootstrapServices(): Promise<BootstrapService[]> {
  const cached = serverGlobals.__domainPortfolioBootstrapCache;
  if (cached && Date.now() < (serverGlobals.__domainPortfolioBootstrapExpiresAt ?? 0)) return cached;
  if (serverGlobals.__domainPortfolioBootstrapRequest) return serverGlobals.__domainPortfolioBootstrapRequest;

  serverGlobals.__domainPortfolioBootstrapRequest = (async () => {
    const result = await fetchJson(BOOTSTRAP_URL, { Accept: "application/json" }, MAX_BOOTSTRAP_BYTES);
    if (result.response.status === 429) {
      throw new LookupError("IANA is rate limiting bootstrap requests. Wait before trying again.", 429);
    }
    if (!result.response.ok) throw new LookupError("Could not load the IANA RDAP bootstrap file.", 502);
    if (!result.json || typeof result.json !== "object" || !("services" in result.json) ||
        !Array.isArray(result.json.services)) {
      throw new LookupError("The IANA RDAP bootstrap file was invalid.", 502);
    }
    const services = result.json.services.filter((entry): entry is BootstrapService =>
      Array.isArray(entry) && Array.isArray(entry[0]) && Array.isArray(entry[1]) &&
      entry[0].every((item: unknown) => typeof item === "string") &&
      entry[1].every((item: unknown) => typeof item === "string")
    );
    serverGlobals.__domainPortfolioBootstrapCache = services;
    serverGlobals.__domainPortfolioBootstrapExpiresAt = Date.now() + BOOTSTRAP_TTL_MS;
    return services;
  })();
  try {
    return await serverGlobals.__domainPortfolioBootstrapRequest;
  } finally {
    serverGlobals.__domainPortfolioBootstrapRequest = undefined;
  }
}

function findRdapServers(domain: string, services: BootstrapService[]) {
  let bestLabelCount = -1;
  let matchingHosts: string[] = [];
  for (const [suffixes, hosts] of services) {
    for (const suffixValue of suffixes) {
      const suffix = suffixValue.toLowerCase().replace(/^\*\./, "");
      if (domain !== suffix && !domain.endsWith(`.${suffix}`)) continue;
      const labelCount = suffix.split(".").length;
      if (labelCount > bestLabelCount) {
        bestLabelCount = labelCount;
        matchingHosts = hosts;
      }
    }
  }
  return matchingHosts.filter((host) => {
    try {
      const url = new URL(host);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  });
}

function endpointFor(base: string, domain: string) {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/domain/${encodeURIComponent(domain)}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function eventDate(data: Record<string, unknown>, actions: string[]) {
  if (!Array.isArray(data.events)) return "unknown";
  const event = data.events.find((item: unknown) => {
    if (!item || typeof item !== "object") return false;
    const value = item as Record<string, unknown>;
    return typeof value.eventAction === "string" &&
      actions.includes(value.eventAction.toLowerCase()) &&
      typeof value.eventDate === "string";
  }) as Record<string, unknown> | undefined;
  return typeof event?.eventDate === "string" ? event.eventDate : "unknown";
}

function registrarOrganization(data: Record<string, unknown>) {
  if (!Array.isArray(data.entities)) return "unknown";
  for (const entityValue of data.entities) {
    if (!entityValue || typeof entityValue !== "object") continue;
    const entity = entityValue as Record<string, unknown>;
    if (!Array.isArray(entity.roles) || !entity.roles.includes("registrar") ||
        !Array.isArray(entity.vcardArray) || !Array.isArray(entity.vcardArray[1])) continue;
    const card = entity.vcardArray[1] as unknown[];
    const organization = card.find((item) => Array.isArray(item) && item[0] === "org");
    if (Array.isArray(organization)) {
      const value = Array.isArray(organization[3])
        ? organization[3].filter((part): part is string => typeof part === "string").join(" ").trim()
        : typeof organization[3] === "string" ? organization[3].trim() : "";
      if (value) return value;
    }
    const formattedName = card.find((item) => Array.isArray(item) && item[0] === "fn");
    const name = Array.isArray(formattedName) && typeof formattedName[3] === "string" ? formattedName[3].trim() : "";
    const organizationMarker = /\b(iana|internet assigned numbers authority|incorporated|inc\.?|llc|ltd\.?|limited|corp\.?|corporation|company|gmbh|b\.?v\.?|n\.?v\.?|plc|pty|sarl|srl|stichting|foundation|association|society|university|registry|registrar|domains|networks|systems|services|technologies)\b/i;
    if (name && organizationMarker.test(name)) return name;
  }
  return "unknown";
}

function publicFields(domain: string, data: Record<string, unknown>): PublicLookup {
  return {
    domain,
    status: "registered",
    registrar: registrarOrganization(data),
    registrationDate: eventDate(data, ["registration"]),
    expiryDate: eventDate(data, ["expiration"]),
    lastUpdated: eventDate(data, ["last changed", "last update", "last updated"]),
    statusCodes: Array.isArray(data.status) ? data.status.filter((value): value is string => typeof value === "string") : [],
    nameservers: Array.isArray(data.nameservers)
      ? data.nameservers.map((entry: unknown) => {
        if (!entry || typeof entry !== "object") return "";
        const nameserver = entry as Record<string, unknown>;
        const name = nameserver.ldhName || nameserver.unicodeName;
        return typeof name === "string" ? name.toLowerCase() : "";
      }).filter(Boolean)
      : [],
    checkedAt: new Date().toISOString(),
  };
}

function officialLookupUrl(domain: string) {
  const tld = domain.split(".").pop() ?? "";
  return OFFICIAL_LOOKUP_PAGES[tld] ?? `https://www.iana.org/domains/root/db/${encodeURIComponent(tld)}.html`;
}

async function lookup(domain: string, refresh: boolean): Promise<PublicLookup> {
  const cached = resultCache.get(domain);
  if (!refresh && cached && cached.expiresAt > Date.now()) return { ...cached.value, cached: true };

  const services = await getBootstrapServices();
  const servers = findRdapServers(domain, services);
  if (!servers.length) {
    const unsupported: PublicLookup = {
      domain,
      status: "unsupported",
      registrar: "unknown",
      registrationDate: "unknown",
      expiryDate: "unknown",
      lastUpdated: "unknown",
      statusCodes: [],
      nameservers: [],
      checkedAt: new Date().toISOString(),
      lookupUrl: officialLookupUrl(domain),
    };
    putCache(domain, unsupported);
    return unsupported;
  }

  for (const base of servers) {
    const result = await fetchJson(endpointFor(base, domain), {
      Accept: "application/rdap+json, application/json",
    }, MAX_RDAP_BYTES);
    if (result.response.status === 404) {
      const notFound: PublicLookup = {
        domain,
        status: "not_found",
        registrar: "unknown",
        registrationDate: "unknown",
        expiryDate: "unknown",
        lastUpdated: "unknown",
        statusCodes: [],
        nameservers: [],
        checkedAt: new Date().toISOString(),
      };
      putCache(domain, notFound);
      return notFound;
    }
    if (result.response.status === 429) {
      throw new LookupError("The RDAP registry is rate limiting requests. Wait before trying again.", 429);
    }
    if (result.response.status >= 500) {
      throw new LookupError("The RDAP registry is temporarily unavailable.", 502);
    }
    if (!result.response.ok) throw new LookupError("The RDAP registry rejected this lookup.", 502);
    if (!result.json || typeof result.json !== "object" || Array.isArray(result.json)) {
      throw new LookupError("The RDAP registry returned invalid domain data.", 502);
    }
    const registered = publicFields(domain, result.json as Record<string, unknown>);
    putCache(domain, registered);
    return registered;
  }
  throw new LookupError("No usable RDAP server responded.", 502);
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin) {
    const requestUrl = new URL(request.url);
    const host = (request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ??
      request.headers.get("host") ?? requestUrl.host).toLowerCase();
    const protocol = (request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ??
      requestUrl.protocol.slice(0, -1)).toLowerCase();
    let originUrl: URL;
    try {
      originUrl = new URL(origin);
    } catch {
      return jsonError(403, "Cross-origin lookup requests are not allowed.");
    }
    if (originUrl.host.toLowerCase() !== host || originUrl.protocol.slice(0, -1).toLowerCase() !== protocol) {
      return jsonError(403, "Cross-origin lookup requests are not allowed.");
    }
  }
  let payload: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > 2048) {
      return jsonError(400, "The lookup request is too large.");
    }
    payload = JSON.parse(text) as unknown;
  } catch {
    return jsonError(400, "Send one domain name as a JSON object.");
  }
  if (!isRecord(payload) || typeof payload.domain !== "string" ||
      (payload.refresh !== undefined && typeof payload.refresh !== "boolean")) {
    return jsonError(400, "Send one domain name as a JSON object.");
  }
  const domain = normalizeDomain(payload.domain);
  if (!domain) return jsonError(400, "Enter a valid fully qualified domain name.");

  let userId: string;
  try {
    const supabase = await createClient();
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error) {
      console.error(`[lookup] Could not verify the account: ${error.message}`);
      return jsonError(503, "Could not verify your account. Try again shortly.");
    }
    if (!user) return jsonError(401, "Log in to use domain lookup.");
    userId = user.id;
  } catch (error) {
    console.error("[lookup] Authentication check failed:", error);
    return jsonError(503, "Domain lookup authentication is temporarily unavailable.");
  }

  const rate = checkRateLimit(userId);
  if (!rate.allowed) {
    return jsonError(429, "Rate limited. Wait before trying again.", { "Retry-After": String(rate.retryAfter) });
  }
  try {
    const result = await lookup(domain, payload.refresh === true);
    console.info(`[lookup] HTTP 200 result=${result.status}${result.cached ? " cache=hit" : ""}`);
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The RDAP lookup failed.";
    const timedOut = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
    const status = timedOut ? 504 : error instanceof LookupError ? error.statusCode : 502;
    return jsonError(status, timedOut ? "The RDAP request timed out. Try again later." : message);
  }
}
