# Domain portfolio Next.js app

## Run locally

```sh
npm install
npm run dev
```

Open the URL printed by Next.js. The RDAP API is the same app at `POST /api/lookup`; there is no separate server or fixed port.

## Build

```sh
npm run build
```

## Deploy to Vercel

1. Put this project folder in a Git repository and push it to GitHub, GitLab, or Bitbucket.
2. In Vercel, choose **Add New → Project**, import that repository, and set the project root to `domain-portfolio-nextjs` if the repository contains other folders.
3. Keep the detected Next.js framework and default build settings. No environment variables or external database are required.
4. Deploy. Vercel builds the App Router route handler at `/api/lookup`.

The route requests only HTTPS RDAP servers listed for the domain in IANA's DNS RDAP bootstrap file. It returns a small allowlist of public fields and never returns or stores owner contact details.

## Portfolio features

- Import domains from CSV or `.xlsx` in the browser. Choose column mappings, confirm day-first or month-first slash dates, review new/duplicate/invalid rows, and optionally update duplicates without blank cells clearing saved values. Imports never trigger registry lookups.
- The `.xlsx` reader is `read-excel-file` 9.3.35 using its browser entry point; it was recently updated and `npm audit` reported zero known vulnerabilities at implementation time. The import file is read locally and is not uploaded.
- Download a header-only CSV template from the dashboard. Semicolon-delimited CSV and quoted comma-decimal cells are supported; unambiguous inline currencies such as `EUR` and `€` are retained, while ambiguous currency symbols are left unknown.
- Refresh a saved domain or select several. Lookups run sequentially, up to 20 per 10 minutes per browser session, and each set of registry changes requires confirmation before being saved. The API has its own rate limit as a second guard.
- The action panel flags expired domains, expirations within 30 days, and auto-renew that is off or unknown.
- Download future 30-day and 7-day reminders for known expiry dates as an `.ics` calendar file.
- Sort the table by domain name, expiry date, or renewal price. On narrow screens the table turns into labeled domain cards.
- Mark a domain Sold and enter sale details. Profit totals require both prices and matching, explicitly entered currencies; unknown or mismatched currencies are excluded.
- Export a CSV with formula-like cell values escaped for spreadsheets.
- The dashboard remembers when Export backup was last used and prompts for a new backup after 30 days.

## Browser storage and serverless limits

Portfolio entries remain in `localStorage` under `domain-portfolio-manual-v1`. The backup JSON format and domain field names are unchanged, so backups from the standalone dashboard can be imported.

Older version-1 backups do not contain sale fields; these import with those new fields left blank. The app also keeps purchase and sale currencies separate instead of assuming they match the renewal currency.

RDAP result caching lasts 3 hours and the IANA bootstrap cache lasts 6 hours. The route also allows 20 lookup requests per client IP per 10-minute window. These caches and counters use in-memory state: on Vercel they are per warm function instance, can reset on cold starts, and are not shared across instances or regions. Therefore the rate limit is a best-effort guard, not a global quota or abuse-prevention boundary. The `maxDuration` requested by the route is 30 seconds; the deployed plan may impose a lower maximum.
