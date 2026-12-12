# EV Infrastructure Application + Payment System

Integrated application form and Razorpay Checkout backend. Application records and payment state are saved on the server in a JSON data file (`data/records.json`). Fee is configured server-side as INR ₹1,200 (120,000 paise); the browser cannot set the payable amount. The application form submits its fields to the backend, receives a generated application reference, and redirects to the payment page with that reference. Payment uses Razorpay Checkout, backend signature verification, and a signed webhook for reconciliation.

## Run locally

1. Install Node.js 18.17+.
2. `npm install`
3. Copy `.env.example` to `.env` and set Razorpay test credentials (Key ID, Key Secret, Webhook Secret).
4. `npm start`
5. Open `http://localhost:3000/application.html`.

The gateway checkout remains unavailable until credentials are configured. Test with Razorpay test mode first; never put the Key Secret or webhook secret in HTML/client code.

## Razorpay webhook

Configure your Razorpay dashboard webhook URL as `https://YOUR_DOMAIN/api/payments/webhook`, use the exact secret in `RAZORPAY_WEBHOOK_SECRET`, and subscribe to `payment.captured` (and optionally `order.paid`). The webhook signature is checked against the raw request body and event IDs are idempotently stored.

## API routes

- `GET /api/application/fee` — authoritative fee amount/currency.
- `POST /api/ev-applications` — stores submitted application, returns application reference and payment page URL.
- `GET /api/ev-applications/:reference/status` — status.
- `POST /api/payments/orders` — creates/reuses gateway order for a submitted application.
- `POST /api/payments/verify` — verifies Razorpay Checkout signature and fetches payment state from provider.
- `GET /api/payments/status/:applicationReference` — payment status.
- `POST /api/payments/webhook` — signed provider webhook.
- `GET /api/health` — readiness information.

## Production checklist / limitations

- JSON-file persistence is a simple runnable baseline, not suitable for multi-instance or high-throughput deployment. Replace it with a transactional database (PostgreSQL) and unique constraints/idempotency before production.
- Add applicant authentication/authorization, application reference ownership checks, and stronger schema validation. This baseline uses high-entropy references but does not provide user accounts.
- Configure TLS, backup/retention policy, privacy notice/consent, legally correct fee/refund/tax/payee details, and operational monitoring.
- Form uploads are represented by metadata only; secure upload storage (e.g. private object storage with malware scanning) is not wired.
- Email receipt delivery is not included; the backend issues a receipt reference only.
- The provided application form may contain fields requiring legal/data-minimization review. Sensitive key names (e.g. Aadhaar/card/PIN/password) are filtered from JSON payload before persistence; do not add collection of payment credentials.
- Test payment flows, webhook retries, duplicate events, amount mismatch, cancelled checkout, and server restart before going live.
