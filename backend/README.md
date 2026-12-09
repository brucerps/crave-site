# Crave backend (Supabase)

- `functions/crave-api` – the platform API (one POST endpoint, `{ action, ... }`). Deployed as a Supabase Edge Function (verify_jwt off; it does its own auth).
- `functions/crave-qr` – QR images for WhatsApp, email and table stands.
- Database: PostgreSQL tables prefixed `crave_` with row-level security on and no public policies; all access goes through the API.

Secrets (Supabase → Edge Functions → Secrets):
`WA_TOKEN`, `WA_PHONE_ID`, `WA_LANG` (WhatsApp) · `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` ·
`RESEND_API_KEY`, `EMAIL_FROM`, `OWNER_EMAIL` (email + alerts) · `GOOGLE_PLACES_KEY`, `GOOGLE_PLACE_ID` (reviews) ·
`CRAVE_SITE` (site URL for table QR links) · `CRAVE_LIVE=1` (launch gate: turns off test OTPs and simulated payments).
