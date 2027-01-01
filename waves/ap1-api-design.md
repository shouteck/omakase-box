# AP1: the website's calls follow established API design

Base: `8e0d1813` (`origin/master`) · Branch: `wave/ap1-api-design`

## What changed

- Addresses, methods, status codes and the form of errors. Rules, database, payments, checks, limits and the words on the
  pages and in the tool are as before. The rules and the table of addresses are in `docs/box-v4/API.md`.
- The tool: `PUT /api/bounties/<id>` (was `…/posted`), `PUT …/acceptance` (was `…/accepted`), `POST …/refresh` (was
  `…/changed`).
- The pages: `/api/board` and `/api/b/<id>` are `/api/bounties[/<id>]`; the three ways to pay are one
  `POST …/payment` with `method`; a receipt is put and deleted; the account calls are on `/api/me/stripe`, `/paypal`,
  `/card` and `/payment-settings`. The old addresses are gone.
- Errors are RFC 9457 `application/problem+json`, from one helper and one table (`src/problems.ts`). `/mcp` and the two
  webhooks keep their own form. A known address with another method is 405 with `Allow` (`src/routes.ts`).
- No address that Stripe, PayPal, GitHub or a cookie brings people back to is among those removed: they are
  `/auth/*/callback`, `/setup/*`, `/me/`, `/b/<id>/` and the webhooks.

## Known limits

- The published tool (0.4.3) calls none of the removed addresses. It reads `error` from a refused `/bounties.json`, so
  there it now says `Omakase Box answered 400` instead of the sentence.
- `GET …/payment` still reads a provider's page when the viewer has one open, as before.
- `PUT …/receipt` on a receipt already given changes nothing; before, it wrote the row again.
- `PUT /api/bounties/<id>` of a listed bounty answers 200 whatever issue the call names, as before.
- New sentences exist only where there was none: a refused method, an unknown way to pay, empty settings, and the
  answers that used to be 202 or 409 without a sentence.

## Changed expectations
