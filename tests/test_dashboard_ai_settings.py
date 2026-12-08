from fastapi.testclient import TestClient

import ale.dashboard as dash
import ale.config as ale_config


def _client(tmp_path, monkeypatch, brain=""):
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
"""
        + brain,
        encoding="utf-8",
    )
    monkeypatch.setattr(dash, "ENV_FILE", env_file)
    monkeypatch.setattr(dash, "_resolve_config_file", lambda: config_file)
    monkeypatch.setattr(ale_config, "_find_config_file", lambda: config_file)
    dash.token_store.configure(tmp_path / "dashboard-token")
    token = dash.token_store.get()
    return TestClient(
        dash.app,
        base_url="http://127.0.0.1:5555",
        headers={"Authorization": f"Bearer {token}"},
    )


def test_ai_provider_status_only_reports_api_key_presence(tmp_path, monkeypatch):
    monkeypatch.setenv("ALE_AI_KEY_TEST", "fictional-test-secret")
    brain = """
brain:
  provider: openai-compatible
  model: sample-model
  base_url: https://api.example.com/v1
  api_key_env: ALE_AI_KEY_TEST
"""
    with _client(tmp_path, monkeypatch, brain) as client:
        response = client.get("/api/ai/providers")

    assert response.status_code == 200
    body = response.json()
    assert body["active_provider"] == "openai-compatible"
    assert body["api_key_configured"] is True
    assert "fictional-test-secret" not in response.text


def test_ai_provider_status_reports_configured_key_presence_without_values(tmp_path, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "fictional-gemini-secret")
    with _client(tmp_path, monkeypatch) as client:
        response = client.get("/api/ai/providers")

    assert response.status_code == 200
    body = response.json()
    assert body["api_keys_configured"]["gemini"] is True
    assert body["api_keys_configured"]["ollama"] is False
    assert "fictional-gemini-secret" not in response.text


def test_ai_key_storage_accepts_only_scoped_ai_key_names(tmp_path, monkeypatch):
    with _client(tmp_path, monkeypatch) as client:
        response = client.post(
            "/api/settings/env",
            json={
                "ALE_AI_KEY_SAMPLE_PROVIDER": "fictional-test-secret",
                "UNRELATED_SECRET": "must-not-be-saved",
            },
        )

    assert response.status_code == 200
    assert response.json() == {"success": True}
    stored = (tmp_path / ".env").read_text(encoding="utf-8")
    assert "ALE_AI_KEY_SAMPLE_PROVIDER=fictional-test-secret" in stored
    assert "UNRELATED_SECRET" not in stored
    assert "fictional-test-secret" not in response.text


def test_ai_api_provider_keys_are_saved_locally_and_never_returned(tmp_path, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    with _client(tmp_path, monkeypatch) as client:
        response = client.post(
            "/api/settings/env",
            json={
                "GEMINI_API_KEY": "fictional-gemini-key",
                "ANTHROPIC_API_KEY": "fictional-anthropic-key",
                "UNRELATED_SECRET": "not-allowed",
            },
        )

    assert response.status_code == 200
    assert response.json() == {"success": True}
    stored = (tmp_path / ".env").read_text(encoding="utf-8")
    assert "GEMINI_API_KEY=fictional-gemini-key" in stored
    assert "ANTHROPIC_API_KEY=fictional-anthropic-key" in stored
    assert "UNRELATED_SECRET" not in stored
    assert "fictional-gemini-key" not in response.text
    assert "fictional-anthropic-key" not in response.text


def test_anthropic_provider_test_uses_its_native_auth_headers(tmp_path, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "fictional-anthropic-key")
    brain = """
brain:
  provider: openai-compatible
  model: catalog-model
  base_url: https://api.anthropic.com/v1
  api_key_env: ANTHROPIC_API_KEY
  api_preset: anthropic
  api_protocol: anthropic
  api_cost_class: paid
  paid_usage_consent: true
"""

    class FakeResponse:
        status_code = 200

        @staticmethod
        def json():
            return {"data": [{"id": "catalog-model"}]}

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get(self, url, headers):
            assert url == "https://api.anthropic.com/v1/models"
            assert headers == {
                "x-api-key": "fictional-anthropic-key",
                "anthropic-version": "2023-06-01",
            }
            return FakeResponse()

    import httpx

    monkeypatch.setattr(httpx, "AsyncClient", lambda **_kwargs: FakeClient())
    with _client(tmp_path, monkeypatch, brain) as client:
        response = client.post("/api/ai/providers/openai-compatible/test")

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert "1 model(s) discovered" in response.json()["message"]
    assert "fictional-anthropic-key" not in response.text


def test_openai_compatible_connection_test_checks_model_catalog(tmp_path, monkeypatch):
    monkeypatch.setenv("ALE_API_KEY", "fictional-test-secret")
    brain = """
brain:
  provider: openai-compatible
  model: sample-model
  base_url: https://api.example.com/v1
  api_key_env: ALE_API_KEY
"""

    class FakeResponse:
        status_code = 200

        @staticmethod
        def json():
            return {"data": [{"id": "sample-model"}]}

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get(self, url, headers):
            assert url == "https://api.example.com/v1/models"
            assert headers == {"Authorization": "Bearer fictional-test-secret"}
            return FakeResponse()

    import httpx

    monkeypatch.setattr(httpx, "AsyncClient", lambda **_kwargs: FakeClient())
    with _client(tmp_path, monkeypatch, brain) as client:
        response = client.post("/api/ai/providers/openai-compatible/test")

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert "1 model(s) discovered" in response.json()["message"]
    assert "fictional-test-secret" not in response.text
