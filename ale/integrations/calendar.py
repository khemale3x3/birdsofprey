"""Google Calendar and Microsoft 365 availability and event booking."""

from __future__ import annotations

import hashlib
import json
import logging
import re
import time
import uuid
from datetime import date, datetime, time as clock, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx
import yaml

from ale.textio import read_user_text
from ale.workspace_home import current_home

logger = logging.getLogger("ale.calendar")

GOOGLE_API = "https://www.googleapis.com/calendar/v3"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events"
GOOGLE_CALENDAR_PORT = 8767
MICROSOFT_GRAPH = "https://graph.microsoft.com/v1.0"
MICROSOFT_CALENDAR_SCOPE = (
    "offline_access https://graph.microsoft.com/Calendars.ReadWrite "
    "https://graph.microsoft.com/User.Read"
)
MICROSOFT_CALENDAR_PORT = 8768
MAX_RANGE_DAYS = 31
MAX_EVENT_PAGES = 10
CALENDAR_SETTINGS = frozenset({
    "enabled", "provider", "auto_book_confirmed", "timezone", "workday_start",
    "workday_end", "slot_minutes", "meeting_minutes", "weekdays_only",
})


class CalendarError(RuntimeError):
    """Calendar authorization, availability, or event operation failed."""

    def __init__(self, message: str, *, uncertain: bool = False):
        super().__init__(message)
        self.uncertain = uncertain


class SlotUnavailable(CalendarError):
    """The selected time is no longer available."""


def _write_token(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        tmp.chmod(0o600)
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def save_google_calendar_token(data: dict) -> None:
    _write_token(current_home().google_calendar_token_file, data)


def save_microsoft_calendar_token(data: dict) -> None:
    _write_token(current_home().microsoft_calendar_token_file, data)


def google_calendar_auth(client_id: str, client_secret: str) -> bool:
    from ale.integrations.gmail import run_auth_flow

    return run_auth_flow(
        client_id,
        client_secret,
        save=save_google_calendar_token,
        scope=GOOGLE_CALENDAR_SCOPE,
        loopback_port=GOOGLE_CALENDAR_PORT,
        service_name="Google Calendar",
    )


def microsoft_calendar_auth(client_id: str, tenant: str = "") -> bool:
    from ale.integrations.microsoft import run_auth_flow

    return run_auth_flow(
        client_id,
        tenant,
        save=save_microsoft_calendar_token,
        scope=MICROSOFT_CALENDAR_SCOPE,
        loopback_port=MICROSOFT_CALENDAR_PORT,
        service_name="Microsoft 365 Calendar",
    )


def save_calendar_settings(config_file: Path, fields: dict) -> dict:
    """Validate and save the user's calendar policy without changing other config."""
    from ale.config import CalendarChannelConfig

    unknown = set(fields) - CALENDAR_SETTINGS
    if unknown:
        raise ValueError(f"Unknown calendar setting(s): {', '.join(sorted(unknown))}.")
    raw = read_user_text(config_file)
    data = yaml.safe_load(raw) or {}
    if not isinstance(data, dict):
        raise ValueError("The Ale config must contain a YAML object.")
    channels = data.setdefault("channels", {})
    if not isinstance(channels, dict):
        raise ValueError("channels in the Ale config must be an object.")
    calendar = channels.setdefault("calendar", {})
    if not isinstance(calendar, dict):
        raise ValueError("channels.calendar in the Ale config must be an object.")
    cleaned = CalendarChannelConfig.model_validate({**calendar, **fields}).model_dump()
    calendar.update(cleaned)
    config_file.with_name(config_file.name + ".bak").write_text(raw, encoding="utf-8")
    config_file.write_text(
        yaml.safe_dump(data, default_flow_style=False, sort_keys=False, allow_unicode=True),
        encoding="utf-8",
    )
    return cleaned


def slot_is_mentioned(
    text: str, start: datetime, timezone_name: str, *, require_date: bool = False,
) -> bool:
    """Whether text identifies a slot by its local weekday and clock time."""
    text = " ".join(str(text or "").casefold().split())
    local = start.astimezone(ZoneInfo(timezone_name))
    weekday = local.strftime("%A").casefold()
    if not re.search(rf"\b(?:{weekday}|{weekday[:3]})\b", text):
        return False
    if require_date:
        month = local.strftime("%B").casefold()
        month_short = local.strftime("%b").casefold()
        day = str(local.day)
        date_pattern = (
            rf"\b(?:{month}|{month_short})\s+0?{day}(?:st|nd|rd|th)?\b"
            rf"|\b0?{day}(?:st|nd|rd|th)?\s+(?:{month}|{month_short})\b"
        )
        if not re.search(date_pattern, text):
            return False
    hour = local.strftime("%I").lstrip("0") or "12"
    minute = local.strftime("%M")
    meridiem = local.strftime("%p").casefold()
    clock_pattern = rf"\b{hour}(?::{minute})?\s*{meridiem}\b"
    if re.search(clock_pattern, text):
        return True
    return bool(minute != "00" and re.search(rf"\b{hour}:{minute}\b", text))


def confirmation_matches_slot(quote: str, start: datetime, timezone_name: str) -> bool:
    """Require a prospect quote that explicitly accepts this weekday and time."""
    text = " ".join(str(quote or "").casefold().split())
    if not text or len(text) > 1000:
        return False
    if re.search(
        r"\b(maybe|perhaps|if|unless|not sure|not|no|doesn't|does not|"
        r"can't|cannot|won't|another time|prefer another)\b",
        text,
    ):
        return False
    if not re.search(
        r"\b(yes|yep|sure|works|work for me|can do|confirm(?:ed)?|book(?:ed)?|"
        r"schedule(?:d)?|perfect|great|sounds good|that suits|see you|"
        r"looking forward)\b",
        text,
    ):
        return False
    return slot_is_mentioned(text, start, timezone_name)


def _date(value: str | date) -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value))
    except (TypeError, ValueError) as exc:
        raise ValueError("start_date must be YYYY-MM-DD.") from exc


def _aware(value: str) -> datetime:
    try:
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError("Meeting start must be an ISO 8601 date-time.") from exc
    if result.tzinfo is None:
        raise ValueError("Meeting start must include a UTC offset or time zone.")
    return result


def _to_utc(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _event_datetime(value: object) -> datetime:
    if not isinstance(value, dict) or not value.get("dateTime"):
        raise CalendarError("Microsoft Calendar returned an event without a date-time.")
    parsed = datetime.fromisoformat(str(value["dateTime"]).replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        zone_name = str(value.get("timeZone") or "UTC")
        try:
            parsed = parsed.replace(tzinfo=ZoneInfo(zone_name))
        except (ValueError, KeyError) as exc:
            raise CalendarError("Microsoft Calendar returned an unknown event time zone.") from exc
    return parsed


def _valid_local(value: datetime, zone: ZoneInfo) -> bool:
    return value.astimezone(timezone.utc).astimezone(zone).replace(tzinfo=None) == value.replace(tzinfo=None)


def _make_slots(
    busy: list[tuple[datetime, datetime]],
    *,
    start_date: str | date,
    days: int,
    timezone_name: str,
    workday_start: str,
    workday_end: str,
    slot_minutes: int,
    meeting_minutes: int,
    weekdays_only: bool,
    now: datetime | None = None,
) -> list[dict]:
    if not 1 <= days <= MAX_RANGE_DAYS:
        raise ValueError(f"days must be between 1 and {MAX_RANGE_DAYS}.")
    if not 5 <= slot_minutes <= 240 or not 5 <= meeting_minutes <= 240:
        raise ValueError("slot_minutes and meeting_minutes must be between 5 and 240.")
    try:
        zone = ZoneInfo(timezone_name)
        start = clock.fromisoformat(workday_start)
        end = clock.fromisoformat(workday_end)
    except (ValueError, KeyError) as exc:
        raise ValueError("Calendar time zone or workday hours are invalid.") from exc
    if start >= end:
        raise ValueError("workday_start must be earlier than workday_end.")

    first_day = _date(start_date)
    current = (now or datetime.now(timezone.utc)).astimezone(zone)
    slots = []
    for offset in range(days):
        day = first_day + timedelta(days=offset)
        if weekdays_only and day.weekday() >= 5:
            continue
        cursor = datetime.combine(day, start, zone)
        close = datetime.combine(day, end, zone)
        while cursor + timedelta(minutes=meeting_minutes) <= close:
            finish = cursor + timedelta(minutes=meeting_minutes)
            if (_valid_local(cursor, zone) and _valid_local(finish, zone)
                    and cursor > current
                    and not any(cursor < block_end and finish > block_start
                                for block_start, block_end in busy)):
                slots.append({
                    "start": cursor.isoformat(timespec="minutes"),
                    "end": finish.isoformat(timespec="minutes"),
                    "timezone": timezone_name,
                    "label": (
                        f"{cursor:%A, %B} {cursor.day} at "
                        f"{cursor.strftime('%I:%M %p').lstrip('0')}"
                    ),
                })
            cursor += timedelta(minutes=slot_minutes)
    return slots


class _CalendarOAuth:
    def __init__(self, token_path: Path, *, transport=None):
        self.token_path = Path(token_path)
        self.transport = transport
        self._access_token = ""
        self._access_expires = 0.0
        self._rotated_refresh_token = ""

    def _client(self, *, sync: bool = False):
        if sync:
            return httpx.Client(timeout=20, transport=self.transport)
        return httpx.AsyncClient(timeout=20, transport=self.transport)

    def _read_token(self) -> dict:
        try:
            token = json.loads(self.token_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise CalendarError("Calendar is not connected. Connect it in Ale Settings.") from exc
        if not isinstance(token, dict) or not token.get("refresh_token"):
            raise CalendarError("Calendar sign-in is incomplete. Connect it again in Ale Settings.")
        return token

    async def _refresh(self) -> str:
        raise NotImplementedError

    def _save_rotated(self, stored: dict) -> None:
        if self._rotated_refresh_token:
            _write_token(self.token_path, {
                **stored, "refresh_token": self._rotated_refresh_token,
                "refreshed_at": int(time.time()),
            })


class GoogleCalendarClient(_CalendarOAuth):
    def __init__(self, client_id: str, client_secret: str, *, token_path=None, transport=None):
        super().__init__(token_path or current_home().google_calendar_token_file, transport=transport)
        self.client_id = str(client_id or "").strip()
        self.client_secret = str(client_secret or "").strip()

    async def _refresh(self) -> str:
        if not self.client_id or not self.client_secret:
            raise CalendarError("Add the Google OAuth client ID and secret in Ale Settings.")
        stored = self._read_token()
        try:
            async with self._client() as client:
                response = await client.post(GOOGLE_TOKEN_URL, data={
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                    "refresh_token": stored["refresh_token"],
                    "grant_type": "refresh_token",
                })
        except httpx.HTTPError as exc:
            raise CalendarError(f"Google Calendar token refresh failed ({type(exc).__name__}).") from exc
        if response.status_code != 200:
            raise CalendarError(f"Google Calendar rejected authorization ({response.status_code}). Reconnect it in Ale Settings.")
        data = response.json()
        token = data.get("access_token")
        if not isinstance(token, str) or not token:
            raise CalendarError("Google Calendar did not return an access token.")
        self._access_token = token
        self._access_expires = time.time() + float(data.get("expires_in", 3600))
        self._rotated_refresh_token = str(data.get("refresh_token") or "")
        self._save_rotated(stored)
        return token

    async def access_token(self) -> str:
        if not self._access_token or time.time() >= self._access_expires - 60:
            return await self._refresh()
        return self._access_token

    async def request(self, method: str, path: str, *, json_body=None, params=None) -> dict:
        token = await self.access_token()
        try:
            async with self._client() as client:
                response = await client.request(
                    method, f"{GOOGLE_API}{path}",
                    headers={"Authorization": f"Bearer {token}"},
                    json=json_body, params=params,
                )
        except httpx.HTTPError as exc:
            raise CalendarError(
                f"Google Calendar request failed ({type(exc).__name__}).",
                uncertain=method != "GET",
            ) from exc
        if response.status_code >= 400:
            raise CalendarError(
                f"Google Calendar returned {response.status_code}: {response.text[:200]}",
                uncertain=method != "GET" and response.status_code >= 500,
            )
        if response.status_code == 204 or not response.content:
            return {}
        return response.json()

    async def busy(self, start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
        result = await self.request("POST", "/freeBusy", json_body={
            "timeMin": _to_utc(start), "timeMax": _to_utc(end),
            "items": [{"id": "primary"}],
        })
        calendars = result.get("calendars")
        primary = calendars.get("primary") if isinstance(calendars, dict) else None
        if not isinstance(primary, dict) or primary.get("errors"):
            raise CalendarError("Google Calendar couldn't read the primary calendar availability.")
        blocks = primary.get("busy", [])
        if not isinstance(blocks, list):
            raise CalendarError("Google Calendar returned invalid busy times.")
        return [(_aware(block["start"]), _aware(block["end"]))
                for block in blocks if isinstance(block, dict) and block.get("start") and block.get("end")]

    async def create_event(
        self, *, booking_key: str, summary: str, description: str,
        attendee_email: str, start: datetime, end: datetime, timezone_name: str,
    ) -> dict:
        event_id = "ale" + hashlib.sha256(booking_key.encode()).hexdigest()[:32]
        body = {
            "id": event_id,
            "summary": summary,
            "description": description,
            "start": {"dateTime": start.isoformat(), "timeZone": timezone_name},
            "end": {"dateTime": end.isoformat(), "timeZone": timezone_name},
            "attendees": [{"email": attendee_email}],
        }
        try:
            return await self.request(
                "POST", "/calendars/primary/events",
                json_body=body, params={"sendUpdates": "all"},
            )
        except CalendarError as exc:
            if "returned 409" not in str(exc):
                raise
            existing = await self.request("GET", f"/calendars/primary/events/{event_id}")
            if existing.get("id") != event_id:
                raise
            return existing


class MicrosoftCalendarClient(_CalendarOAuth):
    def __init__(self, client_id: str, tenant: str = "", *, token_path=None, transport=None):
        super().__init__(token_path or current_home().microsoft_calendar_token_file, transport=transport)
        self.client_id = str(client_id or "").strip()
        self.tenant = str(tenant or "organizations").strip()

    async def _refresh(self) -> str:
        if not self.client_id:
            raise CalendarError("Add the Microsoft OAuth client ID in Ale Settings.")
        stored = self._read_token()
        token_url = f"https://login.microsoftonline.com/{self.tenant}/oauth2/v2.0/token"
        try:
            async with self._client() as client:
                response = await client.post(token_url, data={
                    "client_id": self.client_id,
                    "grant_type": "refresh_token",
                    "refresh_token": stored["refresh_token"],
                    "scope": MICROSOFT_CALENDAR_SCOPE,
                })
        except httpx.HTTPError as exc:
            raise CalendarError(f"Microsoft Calendar token refresh failed ({type(exc).__name__}).") from exc
        if response.status_code != 200:
            raise CalendarError(f"Microsoft Calendar rejected authorization ({response.status_code}). Reconnect it in Ale Settings.")
        data = response.json()
        token = data.get("access_token")
        if not isinstance(token, str) or not token:
            raise CalendarError("Microsoft Calendar did not return an access token.")
        self._access_token = token
        self._access_expires = time.time() + float(data.get("expires_in", 3600))
        self._rotated_refresh_token = str(data.get("refresh_token") or "")
        self._save_rotated(stored)
        return token

    async def access_token(self) -> str:
        if not self._access_token or time.time() >= self._access_expires - 60:
            return await self._refresh()
        return self._access_token

    async def request(self, method: str, path: str, *, json_body=None, params=None) -> dict:
        token = await self.access_token()
        try:
            async with self._client() as client:
                response = await client.request(
                    method, f"{MICROSOFT_GRAPH}{path}",
                    headers={"Authorization": f"Bearer {token}",
                             "Prefer": 'outlook.timezone="UTC"'},
                    json=json_body, params=params,
                )
        except httpx.HTTPError as exc:
            raise CalendarError(
                f"Microsoft Calendar request failed ({type(exc).__name__}).",
                uncertain=method != "GET",
            ) from exc
        if response.status_code >= 400:
            raise CalendarError(
                f"Microsoft Calendar returned {response.status_code}: {response.text[:200]}",
                uncertain=method != "GET" and response.status_code >= 500,
            )
        if response.status_code == 204 or not response.content:
            return {}
        return response.json()

    async def busy(self, start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
        params = {
            "startDateTime": _to_utc(start),
            "endDateTime": _to_utc(end),
            "$select": "start,end,showAs,isAllDay",
            "$top": "1000",
            "$orderby": "start/dateTime",
        }
        result = await self.request("GET", "/me/calendarView", params=params)
        events = result.get("value")
        if not isinstance(events, list):
            raise CalendarError("Microsoft Calendar returned invalid calendar events.")
        busy = []
        for event in events:
            if not isinstance(event, dict) or str(event.get("showAs", "busy")).lower() == "free":
                continue
            if event.get("start") and event.get("end"):
                busy.append((_event_datetime(event["start"]), _event_datetime(event["end"])))
        next_link = result.get("@odata.nextLink")
        pages = 1
        while next_link:
            parsed = urlsplit(next_link)
            if parsed.scheme != "https" or parsed.netloc.lower() != "graph.microsoft.com":
                raise CalendarError("Microsoft Calendar returned an unsafe pagination URL.")
            if pages >= MAX_EVENT_PAGES:
                raise CalendarError("Calendar has too many events to check safely; narrow the date range.")
            page = await self.request("GET", next_link.removeprefix(MICROSOFT_GRAPH))
            events = page.get("value")
            if not isinstance(events, list):
                raise CalendarError("Microsoft Calendar returned invalid calendar events.")
            for event in events:
                if not isinstance(event, dict) or str(event.get("showAs", "busy")).lower() == "free":
                    continue
                if event.get("start") and event.get("end"):
                    busy.append((_event_datetime(event["start"]), _event_datetime(event["end"])))
            next_link = page.get("@odata.nextLink")
            pages += 1
        return busy

    async def create_event(
        self, *, booking_key: str, summary: str, description: str,
        attendee_email: str, start: datetime, end: datetime, timezone_name: str,
    ) -> dict:
        transaction_id = str(uuid.uuid5(uuid.NAMESPACE_URL, booking_key))
        return await self.request("POST", "/me/events", json_body={
            "transactionId": transaction_id,
            "subject": summary,
            "body": {"contentType": "text", "content": description},
            "start": {"dateTime": start.isoformat(timespec="seconds"),
                      "timeZone": timezone_name},
            "end": {"dateTime": end.isoformat(timespec="seconds"),
                    "timeZone": timezone_name},
            "attendees": [{
                "emailAddress": {"address": attendee_email},
                "type": "required",
            }],
        })


def client_for(config, env, *, transport=None):
    calendar = config.channels.calendar
    if calendar.provider == "google":
        return GoogleCalendarClient(
            getattr(env, "gmail_client_id", ""),
            getattr(env, "gmail_client_secret", ""),
            transport=transport,
        )
    if calendar.provider == "microsoft":
        return MicrosoftCalendarClient(
            getattr(env, "m365_client_id", ""),
            getattr(env, "m365_tenant_id", ""),
            transport=transport,
        )
    raise CalendarError(f"Unsupported calendar provider: {calendar.provider}")


async def available_slots(client, config, *, start_date: str, days: int = 7) -> list[dict]:
    calendar = config.channels.calendar
    if not calendar.enabled:
        raise CalendarError("Enable calendar booking in Ale Settings first.")
    if not 1 <= days <= MAX_RANGE_DAYS:
        raise ValueError(f"days must be between 1 and {MAX_RANGE_DAYS}.")
    start_day = _date(start_date)
    try:
        zone = ZoneInfo(calendar.timezone)
    except (ValueError, KeyError) as exc:
        raise CalendarError("Set a valid calendar time zone in Ale Settings.") from exc
    range_start = datetime.combine(start_day, clock.min, zone)
    range_end = datetime.combine(start_day + timedelta(days=days), clock.min, zone)
    busy = await client.busy(range_start, range_end)
    return _make_slots(
        busy, start_date=start_day, days=days, timezone_name=calendar.timezone,
        workday_start=calendar.workday_start, workday_end=calendar.workday_end,
        slot_minutes=calendar.slot_minutes, meeting_minutes=calendar.meeting_minutes,
        weekdays_only=calendar.weekdays_only,
    )


async def book_confirmed_meeting(
    state, client, config, *,
    booking_key: str, attendee_email: str, attendee_name: str = "",
    company: str = "", summary: str = "", description: str = "",
    start: str, prospect_id: str = "", conversation_id: str = "",
    confirmation_quote: str = "",
) -> dict:
    """Create one meeting only for a currently free slot and explicit confirmation."""
    calendar = config.channels.calendar
    if not calendar.enabled or not calendar.auto_book_confirmed:
        raise CalendarError("Automatic confirmed-meeting booking is not enabled in Ale Settings.")
    if not booking_key or len(booking_key) > 200:
        raise ValueError("booking_key must be 1-200 characters.")
    attendee_email = str(attendee_email or "").strip().lower()
    if not attendee_email or len(attendee_email) > 320 or "@" not in attendee_email:
        raise ValueError("attendee_email must be a valid email address.")
    start_at = _aware(start)
    end_at = start_at + timedelta(minutes=calendar.meeting_minutes)
    if end_at <= datetime.now(timezone.utc):
        raise ValueError("Meeting start must be in the future.")

    slots = await available_slots(
        client, config, start_date=start_at.astimezone(ZoneInfo(calendar.timezone)).date().isoformat(),
        days=1,
    )
    if not any(_aware(slot["start"]) == start_at and _aware(slot["end"]) == end_at for slot in slots):
        raise SlotUnavailable("That time is no longer available. Ask for a new slot.")

    claim, created = await state.claim_calendar_meeting(
        booking_key=booking_key,
        provider=calendar.provider,
        attendee_email=attendee_email,
        attendee_name=attendee_name,
        company=company,
        start_at=_to_utc(start_at),
        end_at=_to_utc(end_at),
        prospect_id=prospect_id,
        conversation_id=conversation_id,
        confirmation_quote=confirmation_quote,
    )
    if not created:
        if claim.get("status") == "booked":
            return claim
        raise CalendarError(
            "A previous booking attempt did not finish safely. Check your calendar before retrying.",
            uncertain=claim.get("status") in ("pending", "unknown"),
        )

    title = summary.strip()[:160] or f"Meeting with {attendee_name or attendee_email}"
    notes = description.strip()[:4000]
    try:
        event = await client.create_event(
            booking_key=booking_key, summary=title, description=notes,
            attendee_email=attendee_email, start=start_at, end=end_at,
            timezone_name=calendar.timezone,
        )
    except Exception as exc:
        await state.update_calendar_meeting(
            claim["id"],
            status="unknown" if getattr(exc, "uncertain", False) else "failed",
            error=("Calendar may have created the event; check your calendar before retrying."
                   if getattr(exc, "uncertain", False) else str(exc)[:500]),
        )
        raise
    if not event.get("id"):
        await state.update_calendar_meeting(
            claim["id"], status="unknown",
            error="Calendar accepted the request without an event id; verify the event before retrying.",
        )
        raise CalendarError("Calendar event result was incomplete.", uncertain=True)

    event_url = str(event.get("htmlLink") or event.get("webLink") or "")
    online = event.get("hangoutLink") or (event.get("onlineMeeting") or {}).get("joinUrl") or ""
    await state.update_calendar_meeting(
        claim["id"], status="booked", event_id=str(event["id"]),
        event_url=event_url[:2000], online_meeting_url=str(online)[:2000], error="",
    )
    return await state.get_calendar_meeting(claim["id"])
