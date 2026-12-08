import hashlib
import json
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import httpx
import pytest

from ale.integrations.calendar import (
    CalendarError,
    GoogleCalendarClient,
    MICROSOFT_GRAPH,
    MicrosoftCalendarClient,
    _make_slots,
    book_confirmed_meeting,
    confirmation_matches_slot,
    save_calendar_settings,
    slot_is_mentioned,
)
from ale.agents.handler import Handler
from ale.models.conversation import Conversation
from ale.models.prospect import Prospect
from ale.state import StateManager


def _calendar_config(**fields):
    values = {
        "enabled": True,
        "provider": "google",
        "auto_book_confirmed": True,
        "timezone": "America/New_York",
        "workday_start": "09:00",
        "workday_end": "17:00",
        "slot_minutes": 30,
        "meeting_minutes": 20,
        "weekdays_only": True,
    }
    values.update(fields)
    return SimpleNamespace(channels=SimpleNamespace(calendar=SimpleNamespace(**values)))


def test_available_slots_are_local_and_exclude_busy_overlap():
    zone = ZoneInfo("America/New_York")
    date = (datetime.now(zone) + timedelta(days=2)).date()
    while date.weekday() >= 5:
        date += timedelta(days=1)
    busy_start = datetime.combine(date, datetime.min.time(), zone).replace(hour=9, minute=30)
    slots = _make_slots(
        [(busy_start, busy_start + timedelta(minutes=30))],
        start_date=date.isoformat(), days=1, timezone_name="America/New_York",
        workday_start="09:00", workday_end="10:30", slot_minutes=30,
        meeting_minutes=20, weekdays_only=True,
    )
    assert any(slot["start"].startswith(f"{date.isoformat()}T09:00") for slot in slots)
    assert all(not slot["start"].startswith(f"{date.isoformat()}T09:30") for slot in slots)
    assert all(slot["timezone"] == "America/New_York" for slot in slots)
    assert all(slot["label"].startswith(date.strftime("%A, %B")) for slot in slots)


def test_confirmation_requires_clear_acceptance_of_weekday_and_time():
    start = datetime(2026, 11, 5, 10, 0, tzinfo=ZoneInfo("America/New_York"))
    assert confirmation_matches_slot(
        "Thursday at 10:00 AM works for me.", start, "America/New_York",
    )
    assert confirmation_matches_slot(
        "I can do Thursday at 10:00 AM.", start, "America/New_York",
    )
    assert not confirmation_matches_slot(
        "Thursday at 10:00 AM might work.", start, "America/New_York",
    )
    assert not confirmation_matches_slot(
        "Thursday at 11:00 AM works for me.", start, "America/New_York",
    )
    assert not confirmation_matches_slot(
        "10:00 AM works for me.", start, "America/New_York",
    )
    assert slot_is_mentioned(
        "Thursday, November 5 at 10:00 AM Eastern works.", start, "America/New_York",
    )


def test_save_calendar_settings_validates_and_preserves_other_config(tmp_path: Path):
    path = tmp_path / "ale.local.yaml"
    path.write_text("persona:\n  name: Example\nchannels:\n  email:\n    provider: smtp\n")
    saved = save_calendar_settings(path, {
        "enabled": True, "provider": "microsoft",
        "auto_book_confirmed": True, "timezone": "America/Chicago",
    })
    assert saved["enabled"] is True
    assert "provider: smtp" in path.read_text()
    assert path.with_name("ale.local.yaml.bak").exists()
    before = path.read_text()
    with pytest.raises(ValueError):
        save_calendar_settings(path, {"workday_start": "18:00", "workday_end": "09:00"})
    assert path.read_text() == before


def test_booking_prompt_uses_only_current_calendar_slots():
    from ale.booking import booking_instruction

    config = SimpleNamespace(
        product=SimpleNamespace(offer=SimpleNamespace(
            goal="book_call", entry="", booking_method="suggest_times",
            booking_url="", meeting_duration="20 minutes", meeting_owner="",
        )),
    )
    instruction = booking_instruction(
        config, datetime.now(ZoneInfo("UTC")),
        calendar_slots=[{
            "label": "Thursday, November 5 at 10:00 AM",
            "timezone": "America/New_York",
        }],
    )
    assert "Thursday, November 5 at 10:00 AM" in instruction
    assert "America/New_York" in instruction
    assert "Do not invent or alter a time" in instruction


@pytest.mark.asyncio
async def test_google_duplicate_event_response_returns_existing_event(tmp_path: Path):
    event_id = "ale" + hashlib.sha256(b"meeting-key").hexdigest()[:32]
    calls = []

    def respond(request):
        calls.append(request.method)
        if request.method == "POST":
            return httpx.Response(409, json={"error": "already exists"})
        return httpx.Response(200, json={"id": event_id, "htmlLink": "https://calendar.example/event"})

    client = GoogleCalendarClient(
        "client", "secret", token_path=tmp_path / "google.json",
        transport=httpx.MockTransport(respond),
    )
    client._access_token, client._access_expires = "access-token", 10**12
    start = datetime.now(ZoneInfo("UTC")) + timedelta(days=2)
    event = await client.create_event(
        booking_key="meeting-key", summary="Example meeting", description="",
        attendee_email="contact@example.com", start=start,
        end=start + timedelta(minutes=20), timezone_name="UTC",
    )
    assert event["id"] == event_id
    assert calls == ["POST", "GET"]


@pytest.mark.asyncio
async def test_microsoft_calendar_paginates_and_parses_naive_utc_event_times(tmp_path: Path):
    page_urls = []

    def respond(request):
        page_urls.append(str(request.url))
        if "skiptoken" in str(request.url):
            return httpx.Response(200, json={"value": [{
                "start": {"dateTime": "2026-11-05T11:00:00", "timeZone": "UTC"},
                "end": {"dateTime": "2026-11-05T11:20:00", "timeZone": "UTC"},
                "showAs": "busy",
            }]})
        return httpx.Response(200, json={
            "value": [{
                "start": {"dateTime": "2026-11-05T10:00:00", "timeZone": "UTC"},
                "end": {"dateTime": "2026-11-05T10:20:00", "timeZone": "UTC"},
                "showAs": "busy",
            }],
            "@odata.nextLink": f"{MICROSOFT_GRAPH}/me/calendarView?skiptoken=page2",
        })

    client = MicrosoftCalendarClient(
        "client", token_path=tmp_path / "microsoft.json",
        transport=httpx.MockTransport(respond),
    )
    client._access_token, client._access_expires = "access-token", 10**12
    start = datetime(2026, 11, 5, tzinfo=ZoneInfo("UTC"))
    busy = await client.busy(start, start + timedelta(days=1))
    assert [block[0].hour for block in busy] == [10, 11]
    assert len(page_urls) == 2


@pytest.mark.asyncio
async def test_microsoft_refresh_token_rotation_is_persisted(tmp_path: Path):
    token_path = tmp_path / "microsoft.json"
    token_path.write_text(json.dumps({"refresh_token": "old-refresh"}))

    def respond(request):
        return httpx.Response(200, json={
            "access_token": "new-access",
            "refresh_token": "rotated-refresh",
            "expires_in": 3600,
        })

    client = MicrosoftCalendarClient(
        "client", token_path=token_path,
        transport=httpx.MockTransport(respond),
    )
    assert await client.access_token() == "new-access"
    assert json.loads(token_path.read_text())["refresh_token"] == "rotated-refresh"


class FakeCalendar:
    def __init__(self, *, failure=None):
        self.failure = failure
        self.created = []

    async def busy(self, start, end):
        return []

    async def create_event(self, **kwargs):
        if self.failure:
            raise self.failure
        self.created.append(kwargs)
        return {"id": f"event-{len(self.created)}", "htmlLink": "https://calendar.example/event"}


class FakeBookingState:
    def __init__(self, sent_replies):
        self.sent_replies = sent_replies
        self.meeting = None

    async def get_sent_reply_bodies(self, conversation_id):
        return self.sent_replies

    async def claim_calendar_meeting(self, **fields):
        self.meeting = {"id": "meeting-example", "status": "pending", **fields}
        return self.meeting, True

    async def update_calendar_meeting(self, meeting_id, **fields):
        self.meeting.update(fields)

    async def get_calendar_meeting(self, meeting_id):
        return self.meeting


@pytest.mark.asyncio
async def test_handler_books_only_a_confirmed_slot_it_already_sent(monkeypatch):
    import ale.integrations.calendar as calendar_module

    config = _calendar_config()
    zone = ZoneInfo(config.channels.calendar.timezone)
    day = (datetime.now(zone) + timedelta(days=2)).date()
    while day.weekday() >= 5:
        day += timedelta(days=1)
    start = datetime.combine(day, datetime.min.time(), zone).replace(hour=10)
    quote = f"{start:%A} at 10:00 AM works for me."
    client = FakeCalendar()
    monkeypatch.setattr(calendar_module, "client_for", lambda *_args: client)

    handler = Handler.__new__(Handler)
    handler.config = config
    handler.env = object()
    handler.state = FakeBookingState([
        f"Available: {start:%A}, {start:%B} {start.day} at 10:00 AM Eastern."
    ])
    prospect = Prospect(
        id="prospect-example", email="contact@example.com",
        first_name="Example", last_name="Contact", company="Example Company",
    )
    convo = Conversation(id="conversation-example", prospect_id=prospect.id)

    meeting = await handler._book_confirmed_reply(convo, prospect, quote)

    assert meeting["status"] == "booked"
    assert meeting["confirmation_quote"] == quote
    assert len(client.created) == 1


@pytest.mark.asyncio
async def test_handler_does_not_book_a_time_it_never_offered(monkeypatch):
    import ale.integrations.calendar as calendar_module

    config = _calendar_config()
    zone = ZoneInfo(config.channels.calendar.timezone)
    day = (datetime.now(zone) + timedelta(days=2)).date()
    while day.weekday() >= 5:
        day += timedelta(days=1)
    start = datetime.combine(day, datetime.min.time(), zone).replace(hour=10)
    client = FakeCalendar()
    monkeypatch.setattr(calendar_module, "client_for", lambda *_args: client)

    handler = Handler.__new__(Handler)
    handler.config = config
    handler.env = object()
    handler.state = FakeBookingState(["I can do a different time."])
    prospect = Prospect(
        id="prospect-example", email="contact@example.com",
        first_name="Example", last_name="Contact", company="Example Company",
    )
    convo = Conversation(id="conversation-example", prospect_id=prospect.id)

    meeting = await handler._book_confirmed_reply(
        convo, prospect, f"{start:%A} at 10:00 AM works for me.",
    )

    assert meeting is None
    assert client.created == []


@pytest.mark.asyncio
async def test_booking_is_idempotent_and_stores_the_confirmation(tmp_path: Path):
    state = StateManager(str(tmp_path / "ale.db"))
    await state.init_db()
    config = _calendar_config()
    zone = ZoneInfo(config.channels.calendar.timezone)
    day = (datetime.now(zone) + timedelta(days=2)).date()
    while day.weekday() >= 5:
        day += timedelta(days=1)
    start = datetime.combine(day, datetime.min.time(), zone).replace(hour=10)
    client = FakeCalendar()
    args = {
        "booking_key": "conversation-example:slot-example",
        "attendee_email": "contact@example.com",
        "attendee_name": "Example Contact",
        "company": "Example Company",
        "conversation_id": "conversation-example",
        "prospect_id": "prospect-example",
        "confirmation_quote": f"{start:%A} at 10:00 AM works for me.",
        "start": start.isoformat(),
    }
    first = await book_confirmed_meeting(state, client, config, **args)
    second = await book_confirmed_meeting(state, client, config, **args)
    assert first["status"] == second["status"] == "booked"
    assert first["confirmation_quote"] == args["confirmation_quote"]
    assert len(client.created) == 1


@pytest.mark.asyncio
async def test_uncertain_event_write_is_not_retried(tmp_path: Path):
    state = StateManager(str(tmp_path / "ale.db"))
    await state.init_db()
    config = _calendar_config()
    zone = ZoneInfo(config.channels.calendar.timezone)
    day = (datetime.now(zone) + timedelta(days=2)).date()
    while day.weekday() >= 5:
        day += timedelta(days=1)
    start = datetime.combine(day, datetime.min.time(), zone).replace(hour=10)
    client = FakeCalendar(failure=CalendarError("network timeout", uncertain=True))
    args = {
        "booking_key": "conversation-uncertain:slot-example",
        "attendee_email": "contact@example.com",
        "confirmation_quote": f"{start:%A} at 10:00 AM works for me.",
        "start": start.isoformat(),
    }
    with pytest.raises(CalendarError, match="network timeout"):
        await book_confirmed_meeting(state, client, config, **args)
    with pytest.raises(CalendarError, match="Check your calendar"):
        await book_confirmed_meeting(state, client, config, **args)
    rows = await state.list_calendar_meetings()
    assert len(rows) == 1 and rows[0]["status"] == "unknown"
