# Domain portfolio Next.js app

## Run locally

```sh
npm install
npm run dev
```

Copy `.env.example` to `.env.local`, fill in the Supabase values, then start the app. Open the URL printed by Next.js. The RDAP API is the same app at `POST /api/lookup`; there is no separate server or fixed port.

## Supabase setup

1. Create a Supabase project and run `supabase/migrations/20261231120000_create_domains.sql` in the SQL Editor (or apply it with the Supabase CLI).
2. In **Authentication → Providers**, enable Email. Turn on email confirmation if you want verified addresses before sign-in.
3. In **Authentication → URL Configuration**, set the Site URL to your production app URL. Add these redirect URLs, replacing the host with your own:
   - `http://localhost:3000/auth/confirm`
   - `https://your-production-host/auth/confirm`
   - Add any Vercel Preview host patterns you use.
4. Configure the confirmation and password-recovery email templates to link to this app's `/auth/confirm` route with `token_hash` and the matching `type` (`signup` or `recovery`). For example, the confirmation link should be based on `{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=signup`; the recovery template should use `type=recovery`. Keep the `next` query on `RedirectTo` as `/` for confirmation and `/reset-password` for recovery. These links must use Supabase's allowed redirect URL configuration.
5. Set the following environment variables in `.env.local` and in Vercel's **Project → Settings → Environment Variables**:
   - `NEXT_PUBLIC_SUPABASE_URL` — the project URL.
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — the project's publishable/anon key; it is safe for browser use because database access is guarded by RLS.
   - `SUPABASE_SERVICE_ROLE_KEY` — the server-only service role key, used only by the account-deletion route. Never prefix it with `NEXT_PUBLIC_`, expose it to client code, or commit a real value.
6. Redeploy after setting Vercel variables. The dashboard uses Supabase Auth and Postgres; no separate database setup beyond this project and migration is needed.

The migration enables Row Level Security on `public.domains`, enforces per-user ownership, and provides an atomic portfolio replacement function. Account deletion removes the user's Auth record; the foreign-key cascade deletes their domain rows.

## Build

```sh
npm run build
```

## Deploy to Vercel

1. Put this project folder in a Git repository and push it to GitHub, GitLab, or Bitbucket.
2. In Vercel, choose **Add New → Project**, import that repository, and set the project root to `domain-portfolio-nextjs` if the repository contains other folders.
3. Keep the detected Next.js framework and default build settings. Add all three Supabase environment variables described above for each Vercel environment you deploy.
4. Deploy. Vercel builds the App Router route handler at `/api/lookup`; the Supabase project provides Auth and Postgres.

The route requests only HTTPS RDAP servers listed for the domain in IANA's DNS RDAP bootstrap file. It returns a small allowlist of public fields and never returns or stores owner contact details.

## Portfolio features

- The dashboard is organized into keyboard-accessible Home, My domains, and Add / Import tabs. The Data menu groups backup, export, and import actions.
- Home summarizes expired domains, expirations within 30 days, auto-renew attention, domain totals, and yearly renewal cost by currency. My domains keeps search and filters in a compact list; select a row for full details and actions.
- Import domains from CSV or `.xlsx` in the browser. Choose column mappings, confirm day-first or month-first slash dates, review new/duplicate/invalid rows, and optionally update duplicates without blank cells clearing saved values. Imports never trigger registry lookups.
- The `.xlsx` reader is `read-excel-file` 9.3.35 using its browser entry point; it was recently updated and `npm audit` reported zero known vulnerabilities at implementation time. The import file is read locally and is not uploaded.
- Download a header-only CSV template from the dashboard. Semicolon-delimited CSV and quoted comma-decimal cells are supported; unambiguous inline currencies such as `EUR` and `€` are retained, while ambiguous currency symbols are left unknown.
- Refresh a saved domain or select several. Lookups run sequentially, up to 20 per 10 minutes in the current browser session, and each set of registry changes requires confirmation before being saved. The API separately requires sign-in and limits each user to 20 requests per 10 minutes per warm function instance.
- Sign up, confirm email, log in, log out, request a password reset, and delete an account plus its data. Each dashboard operation reads or writes only the signed-in user's rows. The migration includes pgTAP tests for two-user isolation in `supabase/tests/domains_rls_test.sql`.
- The action panel flags expired domains, expirations within 30 days, and auto-renew that is off or unknown.
- Download future 30-day and 7-day reminders for known expiry dates as an `.ics` calendar file.
- Sort the table by domain name, expiry date, or renewal price. On narrow screens the table turns into labeled domain cards.
- Mark a domain Sold and enter sale details. Profit totals require both prices and matching, explicitly entered currencies; unknown or mismatched currencies are excluded.
- Export a CSV with formula-like cell values escaped for spreadsheets.
- The dashboard remembers when Export backup was last used and prompts for a new backup after 30 days.

## Storage, migration, and serverless limits

Portfolio entries are stored in Supabase per signed-in user and protected by RLS. Existing browser entries under `domain-portfolio-manual-v1` are offered for import only when the account has no domains. The app reads back and verifies the copy and keeps the original until you explicitly confirm clearing it. The backup JSON format and domain field names are unchanged, so backups from earlier dashboard versions can still be imported.

Older version-1 backups do not contain sale fields; these import with those new fields left blank. The app also keeps purchase and sale currencies separate instead of assuming they match the renewal currency.

RDAP result caching lasts 3 hours and the IANA bootstrap cache lasts 6 hours. `/api/lookup` requires a verified Supabase session and allows 20 lookup requests per user per 10-minute window per warm serverless function instance. The cache and counters use in-memory state: on Vercel they can reset on cold starts and are not shared across instances or regions. The limit is a best-effort guard, not a global quota. The `maxDuration` requested by the route is 30 seconds; the deployed plan may impose a lower maximum.

The two-user RLS test is provided but requires a Supabase test database with pgTAP (or a local Supabase CLI setup); run it with `supabase test db`. No live two-user isolation test is claimed unless that test is run against a configured project.
