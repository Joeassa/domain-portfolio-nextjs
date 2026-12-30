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

## Browser storage and serverless limits

Portfolio entries remain in `localStorage` under `domain-portfolio-manual-v1`. The backup JSON format and domain field names are unchanged, so backups from the standalone dashboard can be imported.

RDAP result caching lasts 3 hours and the IANA bootstrap cache lasts 6 hours. The route also allows 20 lookup requests per client IP per 10-minute window. These caches and counters use in-memory state: on Vercel they are per warm function instance, can reset on cold starts, and are not shared across instances or regions. Therefore the rate limit is a best-effort guard, not a global quota or abuse-prevention boundary. The `maxDuration` requested by the route is 30 seconds; the deployed plan may impose a lower maximum.
