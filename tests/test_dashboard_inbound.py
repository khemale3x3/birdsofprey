import pytest
from fastapi.testclient import TestClient

import ale.dashboard as dash
import ale.state as state_module
from ale.inbound import new_webhook_secret, secret_hash
from ale.state import StateManager


@pytest.fixture
def inbound_api(tmp_path, monkeypatch):
    db_path = tmp_path / "ale.db"
    monkeypatch.setattr(dash, "DB_PATH", db_path)
    monkeypatch.setattr(state_module, "DB_PATH", db_path)
    dash.agent_token_store.configure(tmp_path / "agent-token")
    scheduled = []
    monkeypatch.setattr(dash, "_schedule_inbound_reply", scheduled.append)
    state = StateManager(str(db_path))
    yield state, scheduled, TestClient(
        dash.app, base_url="http://127.0.0.1:5555"
    )
    dash.agent_token_store.configure(dash.AGENT_TOKEN_FILE)


@pytest.mark.asyncio
async def test_form_management_returns_webhook_key_once(inbound_api):
    state, _, client = inbound_api
    token = dash.token_store.get()
    created = client.post(
        "/api/inbound/forms",
        headers={"Authorization": f"Bearer {token}"},
        json={"name": "Example contact form"},
    )
    assert created.status_code == 201
    result = created.json()
    form = result["form"]
    assert result["webhook_key"]
    assert result["endpoint_path"] == f"/api/inbound/hooks/{form['id']}"

    stored = await state.get_inbound_form(form["id"])
    assert stored["secret_hash"] != result["webhook_key"]
    assert "secret_hash" not in client.get(
        "/api/inbound/forms", headers={"Authorization": f"Bearer {token}"}
    ).json()["forms"][0]


@pytest.mark.asyncio
async def test_public_webhook_requires_its_secret_and_is_idempotent(inbound_api):
    state, scheduled, client = inbound_api
    await state.init_db()
    secret = new_webhook_secret()
    form_id = await state.create_inbound_form("Example contact form", secret_hash(secret))
    payload = {
        "submission_id": "submission-1",
        "name": "Avery Example",
        "email": "avery@example.com",
        "company": "Example Studio",
        "message": "Please send details.",
        "consent": True,
    }

    missing_key = client.post(f"/api/inbound/hooks/{form_id}", json=payload)
    assert missing_key.status_code == 401
    wrong_key = client.post(
        f"/api/inbound/hooks/{form_id}", json=payload,
        headers={"X-Ale-Webhook-Key": "wrong"},
    )
    assert wrong_key.status_code == 404

    accepted = client.post(
        f"/api/inbound/hooks/{form_id}", json=payload,
        headers={"X-Ale-Webhook-Key": secret},
    )
    duplicate = client.post(
        f"/api/inbound/hooks/{form_id}", json=payload,
        headers={"X-Ale-Webhook-Key": secret},
    )
    assert accepted.status_code == 202
    assert accepted.json()["status"] == "received"
    assert duplicate.status_code == 200 and duplicate.json()["duplicate"]
    assert scheduled == [accepted.json()["lead_id"]]


@pytest.mark.asyncio
async def test_public_webhook_stores_but_does_not_reply_without_explicit_consent(inbound_api):
    state, scheduled, client = inbound_api
    await state.init_db()
    secret = new_webhook_secret()
    form_id = await state.create_inbound_form("Example contact form", secret_hash(secret))
    response = client.post(
        f"/api/inbound/hooks/{form_id}",
        json={
            "submission_id": "submission-2",
            "name": "Avery Example",
            "email": "avery@example.com",
            "message": "Please send details.",
            "consent": False,
        },
        headers={"X-Ale-Webhook-Key": secret},
    )
    assert response.status_code == 202
    assert response.json()["status"] == "not_consented"
    assert scheduled == []
    lead = await state.get_inbound_lead(response.json()["lead_id"])
    assert lead["status"] == "not_consented"


@pytest.mark.asyncio
async def test_public_webhook_rejects_non_json_and_disabled_forms(inbound_api):
    state, _, client = inbound_api
    await state.init_db()
    secret = new_webhook_secret()
    form_id = await state.create_inbound_form("Example contact form", secret_hash(secret))
    await state.set_inbound_form_enabled(form_id, False)
    path = f"/api/inbound/hooks/{form_id}"
    non_json = client.post(
        path, content="{}", headers={"X-Ale-Webhook-Key": secret, "Content-Type": "text/plain"}
    )
    disabled = client.post(
        path, json={"submission_id": "s1"}, headers={"X-Ale-Webhook-Key": secret}
    )
    assert non_json.status_code == 415
    assert disabled.status_code == 404
