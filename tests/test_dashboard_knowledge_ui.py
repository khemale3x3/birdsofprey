from types import SimpleNamespace

from fastapi.testclient import TestClient

import ale.config as ale_config
import ale.brain as brain_module
import ale.dashboard as dash


def test_website_training_uses_supported_cli_page_argument(tmp_path, monkeypatch):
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
    monkeypatch.setattr(ale_config, "_find_config_file", lambda: config_file)
    monkeypatch.setattr(dash, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(dash, "DB_PATH", tmp_path / "ale.db")
    dash.token_store.configure(tmp_path / "dashboard-token")
    token = dash.token_store.get()
    launched = {}

    def fake_popen(args, **_kwargs):
        launched["args"] = args
        return SimpleNamespace(pid=1234, returncode=0, poll=lambda: 0)

    monkeypatch.setattr(dash.subprocess, "Popen", fake_popen)
    with TestClient(
        dash.app,
        base_url="http://127.0.0.1:5555",
        headers={"Authorization": f"Bearer {token}"},
    ) as client:
        response = client.post(
            "/api/knowledge/train",
            json={"url": "https://example.com", "max_pages": 7},
        )

    assert response.status_code == 200
    assert response.json()["success"] is True
    assert launched["args"][-3:] == ["train", "https://example.com", "7"]
    assert "--max-pages" not in launched["args"]


def test_prompt_enable_and_rollback_control_runtime_file(tmp_path, monkeypatch):
    prompts_dir = tmp_path / "prompts"
    prompts_dir.mkdir()
    prompt_path = prompts_dir / "writer.md"
    prompt_path.write_text("Version one", encoding="utf-8")
    monkeypatch.setattr(dash, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(dash, "DB_PATH", tmp_path / "data" / "ale.db")
    monkeypatch.setattr(brain_module, "PROMPTS_DIR", prompts_dir)
    dash.token_store.configure(tmp_path / "dashboard-token")
    token = dash.token_store.get()

    with TestClient(
        dash.app,
        base_url="http://127.0.0.1:5555",
        headers={"Authorization": f"Bearer {token}"},
    ) as client:
        first = client.post(
            "/api/assets",
            json={"type": "prompt", "name": "writer.md", "content": "Version one"},
        )
        assert first.status_code == 200
        disabled = client.post(
            "/api/assets",
            json={
                "type": "prompt", "name": "writer.md", "content": "Version two",
                "enabled": False, "priority": 5,
            },
        )
        assert disabled.status_code == 200
        assert prompt_path.read_text(encoding="utf-8") == ""
        listing = client.get("/api/assets?asset_type=prompt").json()["assets"]
        assert listing[0]["content"] == "Version two"
        assert listing[0]["enabled"] is False

        restored = client.post(
            "/api/assets/rollback",
            json={"type": "prompt", "name": "writer.md", "version": 1},
        )
        assert restored.status_code == 200
        assert prompt_path.read_text(encoding="utf-8") == "Version one"

        restored_disabled = client.post(
            "/api/assets/rollback",
            json={"type": "prompt", "name": "writer.md", "version": 2},
        )
        assert restored_disabled.status_code == 200
        assert prompt_path.read_text(encoding="utf-8") == ""
