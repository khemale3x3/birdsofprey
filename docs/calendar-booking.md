# Calendar availability and confirmed booking

Ale can read availability and create Google Calendar or Microsoft 365 events.
It sends a calendar invitation to a prospect only after their latest recorded
reply clearly accepts the weekday and time. An ambiguous reply is not enough.
The calendar stays disconnected and booking stays disabled until you opt in.

## 1. Add OAuth credentials

Calendar sign-in uses a separate token file and narrower calendar permissions;
it does not replace the token Ale uses for email.

### Google Calendar

Use the Google OAuth client ID and secret already saved for Gmail in
**Settings → Email provider**. In Google Cloud Console, enable the Google
Calendar API for that OAuth app. Ale listens on `http://localhost:8767` during
calendar sign-in; a Desktop app OAuth client supports this loopback callback.

### Microsoft 365

Use the Microsoft application (client) ID and tenant ID already saved for
Outlook. In Entra, add `Calendars.ReadWrite` and `User.Read` delegated
permissions, and register `http://localhost:8768` as a mobile/desktop
redirect URI. Ale uses a separate OAuth token from its mail connection.

## 2. Connect and configure

Open **Ale Dashboard → Settings → Calendar booking**, select the provider,
set the IANA time zone (for example `America/New_York`), workday hours and
meeting length, then save. Select **Connect / reconnect** and finish the
provider's browser sign-in. **Check connection** confirms Ale can read
availability.

Enable calendar availability before Ale offers times. Turn on automatic
booking only if you want Ale to create the event and send the invitation after
the prospect confirms a free time. The policy can also be set in the active
`ale.local.yaml` (when present) or `ale.yaml`:

```yaml
channels:
  calendar:
    enabled: true
    provider: google # or microsoft
    auto_book_confirmed: true
    timezone: America/New_York
    workday_start: "09:00"
    workday_end: "17:00"
    slot_minutes: 30
    meeting_minutes: 20
    weekdays_only: true
```

## 3. Use from an agent

After connecting the calendar and starting `ale dashboard`, an MCP-connected
agent can call:

- `calendar_status` to check the connection and policy;
- `calendar_availability` to get live, local-time slots;
- `calendar_book` with the conversation ID, exact slot start and a verbatim
  confirmation quote from the prospect's latest reply.

Ale validates that the quote is in that reply and explicitly accepts the same
weekday and time, rechecks availability, and uses an idempotency key before
creating the event. A timeout after sending an event request is marked
uncertain; check the calendar before trying again. Successful bookings appear
under **Meetings** and link to the conversation and prospect.

From a terminal, run `ale calendar auth` to sign in or `ale calendar test` to
check calendar access. Calendar tools never send a sales email; creating an
event sends only the calendar invitation to its attendee.
