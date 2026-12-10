# CSP: evidence and recommended rollout (O11)

*Audience: the site's developers. Prepared by QA on 2026-12-07 from the live staging site (barakahfoundationusa.com). Nothing on the site was changed: the "enforced" results come from rewriting the response header inside a test browser only.*

## Current state

The site sends **`Content-Security-Policy-Report-Only`**, so nothing is enforced:

```
default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self';
form-action 'self' https://accounts.google.com https://checkout.stripe.com;
script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com https://checkout.stripe.com https://accounts.google.com https://apis.google.com https://www.googletagmanager.com https://www.google-analytics.com https://static.cloudflareinsights.com;
style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com;
connect-src 'self' https://api.stripe.com https://checkout.stripe.com https://accounts.google.com https://www.googleapis.com https://www.google-analytics.com https://www.googletagmanager.com https://cloudflareinsights.com https://*.cloudflareinsights.com https://api.openai.com;
frame-src 'self' https://js.stripe.com https://checkout.stripe.com https://hooks.stripe.com https://accounts.google.com; worker-src 'self' blob:
```

Two problems:
1. **Not enforced.** An injected script would run.
2. **No `report-uri` / `report-to`.** Report-only mode is meant to collect violations before enforcing, but these reports go nowhere, so nobody can see what an enforced policy would break.

## What the pages actually load

We crawled 20 pages: 11 public and portal sign-in pages, 6 admin pages and 3 org-portal pages, signed in where needed.

- **The only third-party script is `static.cloudflareinsights.com`.** No Google, Stripe JS or analytics script loaded on these pages. Stripe Checkout is a redirect, and Google sign-in only loads after a click.
- Every page runs Next.js **inline scripts with no `nonce`**: 2–8 per page, and up to 45 on `/admin/donations`.
- No inline event handlers (`onclick=` etc.). Inline `style=""` attributes are used (2–24 per page), so `style-src 'unsafe-inline'` is still needed.
- Under the current policy: **0 violations** on all 20 pages.

## Enforcement simulation

| Candidate policy (enforced) | Violations | Pages hydrate | Chat opens |
|---|---|---|---|
| A. Today's policy, enforced as-is | 0 | Yes (6/6 sampled) | Yes |
| B. A without `'unsafe-eval'` | 0 | Yes (6/6) | Yes |
| C. B without `'unsafe-inline'` in `script-src` | 2–45 per page (`script-src-elem` inline) | **No**: React never hydrates, buttons do nothing | **No** |

Pages sampled: `/`, `/donate`, `/portal/login`, `/admin`, `/admin/donations`, `/organization/funds`.

## Recommendation

**Step 1 (low risk, can ship now).** Replace the report-only header with an **enforced** `Content-Security-Policy` equal to policy **B** (today's policy minus `'unsafe-eval'`). Add a reporting endpoint (`report-to` + `Reporting-Endpoints`, or `report-uri`) so production violations become visible. Before shipping, check by hand the flows QA can't crawl automatically: Google sign-in, Stripe Checkout redirect and return, and the admin Custom Code preview.

**Step 2 (removes `'unsafe-inline'` for scripts).** Use per-request nonces: Next.js middleware sets `script-src 'self' 'nonce-<random>' 'strict-dynamic'` and Next applies the nonce to its own scripts. Run it in **report-only alongside** the enforced Step 1 policy, with reporting on, until it is clean.
- **Custom Code (Admin → Custom Code)** injects admin-written scripts into public pages on the client side. Under a nonce policy those snippets will be blocked unless the injector applies the nonce. Decide whether Custom Code may run arbitrary script at all. Custom Code changes are also not audited (NOTES O33).

**Optional tightening (verify first).** `connect-src https://api.openai.com` allows browsers to call OpenAI directly, but the chat goes through `/api/chat`. If no client code calls OpenAI, remove it. Unused Google/analytics hosts could also go once confirmed unused.

## How QA will verify

- The existing CSP cases (NOTES O11) check for an enforced header without `'unsafe-eval'`, and later without `'unsafe-inline'` in `script-src`.
- The daily suite already exercises hydration-dependent behaviour (chat, donate form, admin and org pages), so a policy that breaks hydration shows up as failures the next morning.
