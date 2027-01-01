# The website's addresses

Rules for every address the website answers:

- An address names a thing; collections are plural; each thing has one address. Paths use hyphens, fields underscores.
- GET reads, PUT sets (saying it again changes nothing more), PATCH changes a part, DELETE removes, POST starts something.
- A known address with another method answers 405 with `Allow`. An unknown one under `/api/` answers 404.
- A signed-in call that is not a GET must come from our own page (`Origin`); one with a body is JSON.
- An error is `application/problem+json` (RFC 9457): `type` (`https://omakasebox.dev/problems/<name>`), `title`, `status`,
  `detail`, and `index`, `not_listed`, `bounty` or `state` where needed. Programs go by `type`; people read `detail`. The
  types are in `packages/box-platform/src/problems.ts`, the one helper that makes an error answer. `/mcp` (JSON-RPC) and the
  two webhooks keep their own forms.

| Address | Methods | What it is |
|---|---|---|
| `/api/bounties` | GET | The board: open or completed bounties |
| `/api/bounties/<id>` | GET, PUT | One bounty; PUT `{repository, issue_number}` lists it: 201, or 200 if listed |
| `/api/bounties/<id>/acceptance` | PUT | `{comment_id}` records the accept: 201, or 200 if recorded |
| `/api/bounties/<id>/refresh` | POST | Read GitHub now: 204, or 202 when the next round will |
| `/api/bounties/<id>/payment` | GET, POST | What is owed; POST `{method: stripe, paypal or saved_card, reward}` pays |
| `/api/bounties/<id>/payment/authentication` | POST | Stripe's confirmation page |
| `/api/bounties/<id>/receipt` | PUT, DELETE | The solver's "I got paid", and taking it back |
| `/api/posting-allowed` | GET | May this be posted; a "no" is 200 too |
| `/api/me`, `/api/me/due` | GET | The signed-in person; how many payments are due |
| `/api/me/methods` | PUT | Ways to be paid |
| `/api/me/stripe` | POST, DELETE | Connect Stripe; disconnect |
| `/api/me/stripe/refresh` | POST | Read the Stripe account now |
| `/api/me/paypal` | DELETE | Disconnect PayPal |
| `/api/me/card` | POST, PUT, DELETE | Open Stripe's card page; save `{session}`; remove the card |
| `/api/me/payment-settings` | PATCH | `maximum`, `automatic` or both |
| `/api/stripe/webhook`, `/api/paypal/webhook` | POST | The providers' words |
| `/auth/github`, `/auth/github/callback`, `/auth/paypal`, `/auth/paypal/callback` | GET | Sign in; connect PayPal |
| `/auth/sign-out` | POST | Sign out |
| `/setup/finish/`, `/setup/stripe-return/`, `/setup/stripe-card/`, `/setup/paypal-payouts/` | GET | Setup steps and their returns |
| `/setup/stripe-payouts/` | GET, POST | Connect Stripe from a link |
| `/bounties.json`, `/bounties/<id>.json` | GET | The public list and one bounty, from any origin |
| `/llms.txt`, `/openapi.json`, `/sitemap.xml`, `/version.json` | GET | Descriptions and the version |
| `/mcp` | POST | The MCP server |
