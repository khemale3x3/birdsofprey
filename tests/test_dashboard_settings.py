from fastapi.testclient import TestClient
import httpx

import ale.dashboard as dash


def _client(tmp_path, monkeypatch):
    config_file = tmp_path / "ale.local.yaml"
    env_file = tmp_path / ".env"
    config_file.write_text(
        """
persona:
  name: Example Person
  company: Example Company
  role: Business Development
  email: example@example.com
  linkedin: ""
  tone: professional
product:
  name: Example Product
  description: A fictional example
  pricing: $100
  key_benefits: [Example benefit]
  objection_responses: {}
icp:
  industries: [Example industry]
  company_size: "1-10"
  titles: [Founder]
  geography: [United States]
channels:
  email:
    enabled: true
    provider: gmail
    max_daily_sends: 50
""",
        encoding="utf-8",
    )
    monkeypatch.setattr(dash, "ENV_FILE", env_file)
    monkeypatch.setattr(dash, "_resolve_config_file", lambda: config_file)
    dash.token_store.configure(tmp_path / "dashboard-token")
    token = dash.token_store.get()
    return TestClient(
        dash.app,
        base_url="http://127.0.0.1:5555",
        headers={"Authorization": f"Bearer {token}"},
    )


def test_settings_config_round_trip_and_nested_merge(tmp_path, monkeypatch):
    with _client(tmp_path, monkeypatch) as client:
        initial = client.get("/api/settings/config")
        assert initial.status_code == 200
        config = initial.json()["config"]
        assert config["channels"]["email"]["provider"] == "gmail"

        response = client.post(
            "/api/settings/config",
            json={
                "channels": {
                    "email": {
                        "provider": "smtp",
                        "max_daily_sends": 25,
                        "warmup": {"start_date": "2026-11-30", "min_days": 7},
                    }
                },
                "usage": {
                    "heartbeat_interval_minutes": 10,
                    "quiet_hours": {"timezone": "UTC"},
                },
            },
        )
        assert response.status_code == 200
        saved = response.json()["config"]
        assert saved["channels"]["email"]["provider"] == "smtp"
        assert saved["channels"]["email"]["max_daily_sends"] == 25
        assert saved["channels"]["email"]["warmup"]["start_date"] == "2026-11-30"
        assert saved["usage"]["heartbeat_interval_minutes"] == 10
        assert saved["usage"]["quiet_hours"]["timezone"] == "UTC"

        assert (tmp_path / "ale.local.yaml.bak").is_file()


def test_settings_reject_unknown_section_and_invalid_config(tmp_path, monkeypatch):
    with _client(tmp_path, monkeypatch) as client:
        response = client.post("/api/settings/config", json={"unknown": {"x": 1}})
        assert response.status_code == 400

        response = client.post(
            "/api/settings/config",
            json={"usage": {"max_daily_claude_percent": 0}},
        )
        assert response.status_code == 400
        assert "weren't saved" in response.json()["message"]


def test_settings_env_only_accepts_supported_keys(tmp_path, monkeypatch):
    with _client(tmp_path, monkeypatch) as client:
        response = client.post(
            "/api/settings/env",
            json={"SERPER_API_KEY": "test-key", "NOT_A_REAL_KEY": "no"},
        )
        assert response.status_code == 200
        text = (tmp_path / ".env").read_text(encoding="utf-8")
        assert "SERPER_API_KEY=test-key" in text
        assert "NOT_A_REAL_KEY" not in text


def test_instantly_test_uses_saved_key_without_returning_it(tmp_path, monkeypatch):
    class FakeResponse:
        status_code = 200

    class FakeClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            pass

        async def get(self, url, headers):
            assert url == "https://api.instantly.ai/api/v2/accounts"
            assert headers == {"Authorization": "Bearer fictional-test-key"}
            return FakeResponse()

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    with _client(tmp_path, monkeypatch) as client:
        saved = client.post(
            "/api/settings/env",
            json={"INSTANTLY_API_KEY": "fictional-test-key"},
        )
        assert saved.status_code == 200

        tested = client.post("/api/settings/test-instantly", json={"api_key": ""})
        assert tested.status_code == 200
        assert tested.json() == {"success": True, "message": "Connected to Instantly."}
        assert "fictional-test-key" not in tested.text
