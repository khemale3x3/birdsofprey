# Inbound form webhooks

Ale can receive normalized submissions from an external form provider, save
them locally, and send an AI-personalized first reply from the configured
mailbox. The dashboard's **Inbound** tab creates and disables webhook
connections and shows each lead's delivery status.

## What is sent and when

The form must tell people that their submission will be processed by the AI
provider configured in Ale and that Ale may email them. Ale only sends the
automatic reply when the submission contains `"consent": true`. The generated
reply uses the configured company and product facts; it must not invent
pricing, availability, results or links. A deterministic content check can
hold a reply instead of sending it. Held and failed replies appear in the
dashboard and can be retried after you resolve the cause.

This automatic inbound reply is separate from the cold-email approval
setting, so it bypasses Outbox approval by design. It still respects Ale's
global sending pause, suppression list, daily send cap and content checks.
Only Gmail, Microsoft 365 and SMTP mailboxes are supported; Instantly is not
used for inbound replies. The first acknowledgement is handled here; later
email replies are not yet added to Ale's Conversations workflow.

Submissions without consent are stored with status **No reply consent** and
are not sent to the AI provider or the mailbox. For consented submissions,
the submitted name, company and message are sent to the AI provider configured
in Ale, and the reply goes through the configured mailbox. The lead fields
remain in Ale's local SQLite database.

Ale starts reply generation immediately in the background, but AI and mailbox
providers can take longer or be unavailable; a response within one minute is
best-effort, not a delivery guarantee. Ale must be running for a submission
to be processed.

## Connect a provider

1. Start Ale and open the dashboard's **Inbound** tab.
2. Create a named connection. Copy the webhook key shown once; store it in
   your form provider's secret/header settings. Rotate the key if it is lost.
3. Configure the provider to send a server-to-server `POST` to
   `/api/inbound/hooks/<form-id>` with header `X-Ale-Webhook-Key: <key>` and
   `Content-Type: application/json`.
4. Configure the provider's field mapping to send this normalized shape:

   ```json
   {
     "submission_id": "provider-unique-submission-id",
     "name": "Avery Example",
     "email": "avery@example.com",
     "company": "Example Studio",
     "message": "I'd like to learn about your service.",
     "consent": true
   }
   ```

   `submission_id`, `email`, and `message` are required. The idempotency key
   must be stable across retries for the same provider submission. `name` and
   `company` may be empty; `consent` must be the JSON boolean `true` to send
   the automatic reply. Other fields are discarded.

## Public endpoint and reverse proxy

The dashboard itself stays bound to localhost. To receive a remote provider
webhook, put a TLS-terminating reverse proxy on the same machine and expose
**only** the exact `/api/inbound/hooks/<12 lowercase hex characters>` path.
Forward it to the dashboard's localhost port (default `127.0.0.1:5555`) and
set the upstream `Host` header to that loopback host and port, which preserves
Ale's localhost-only dashboard guard. Do not expose `/`, `/static/`, or any
other dashboard/API route. Do not log the
`X-Ale-Webhook-Key` header or the submission body. A browser form posting
directly cross-origin is not supported; use the provider's server-side
webhook mechanism.

The webhook key is a bearer secret. Keep it private, restrict access to the
provider configuration, and rotate it from the dashboard if exposed. Requests
are capped at 32 KiB and duplicate submissions with the same form id and
`submission_id` are not replied to twice. Disabling a form immediately
invalidates its webhook.
