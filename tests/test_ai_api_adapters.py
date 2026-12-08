import asyncio

import httpx
import pytest

from ale.brain import Brain
from ale.config import BrainConfig
from ale.integrations.ai_api_presets import model_cost_class, public_presets
from ale.integrations.anthropic import AnthropicMessagesClient


def test_model_cost_class_uses_provider_prices_without_guessing():
    assert model_cost_class(
        {"pricing": {"prompt": "0", "completion": "0"}}, "openrouter"
    ) == "free"
    assert model_cost_class(
        {"pricing": {"prompt": "0.000001", "completion": "0.000002"}}, "openrouter"
    ) == "paid"
    assert model_cost_class({"id": "dynamic-model"}, "groq") == "unknown"
    assert model_cost_class({"id": "local-model"}, "ollama") == "free"


def test_api_provider_catalog_labels_free_and_paid_setup_options():
    presets = {item["id"]: item for item in public_presets()}

    assert presets["gemini"]["access_label"] == "Free tier available"
    assert presets["groq"]["access_label"] == "Free developer tier"
    assert presets["openrouter"]["access_label"] == "Free models available"
    assert presets["ollama"]["default_cost_class"] == "free"
    assert presets["deepseek"]["default_cost_class"] == "paid"
    assert presets["gemini"]["setup_url"].startswith("https://")


def test_anthropic_adapter_uses_messages_protocol_and_records_usage():
    seen = {}

    async def handler(request):
        seen["url"] = str(request.url)
        seen["headers"] = request.headers
        seen["payload"] = await request.aread()
        return httpx.Response(200, json={
            "content": [{"type": "text", "text": "ready"}],
            "usage": {"input_tokens": 7, "output_tokens": 3},
        })

    client = AnthropicMessagesClient(
        "https://api.example.test/v1",
        "current-model-from-catalog",
        "fictional-test-key",
        transport=httpx.MockTransport(handler),
    )
    result = asyncio.run(client.run("prompt", timeout=5, max_tokens=50))

    assert result.text == "ready"
    assert result.input_tokens == 7 and result.output_tokens == 3
    assert seen["url"] == "https://api.example.test/v1/messages"
    assert seen["headers"]["x-api-key"] == "fictional-test-key"
    assert seen["headers"]["anthropic-version"] == "2023-06-01"


@pytest.mark.asyncio
async def test_brain_routes_anthropic_calls_through_shared_gateway(monkeypatch):
    seen = {}

    class FakeResponse:
        status_code = 200

        @staticmethod
        def json():
            return {
                "content": [{"type": "text", "text": "ready"}],
                "usage": {"input_tokens": 2, "output_tokens": 1},
            }

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def post(self, url, headers, json):
            seen.update(url=url, headers=headers, payload=json)
            return FakeResponse()

    monkeypatch.setenv("ANTHROPIC_API_KEY", "fictional-test-key")
    monkeypatch.setattr(httpx, "AsyncClient", lambda **_kwargs: FakeClient())
    brain = Brain(
        None,
        BrainConfig(
            provider="openai-compatible",
            model="catalog-model",
            base_url="https://api.anthropic.com/v1",
            api_key_env="ANTHROPIC_API_KEY",
            api_preset="anthropic",
            api_protocol="anthropic",
            api_cost_class="paid",
            paid_usage_consent=True,
        ),
    )

    assert await brain.think("prompt", timeout=5) == "ready"
    assert seen["url"] == "https://api.anthropic.com/v1/messages"
    assert seen["headers"]["x-api-key"] == "fictional-test-key"
    assert seen["payload"]["model"] == "catalog-model"
    assert seen["payload"]["messages"] == [{"role": "user", "content": "prompt"}]


@pytest.mark.asyncio
async def test_brain_retries_a_rate_limited_api_call(monkeypatch):
    from ale.integrations.openai_compatible import ChatCompletionError, ChatResult

    class StubClient:
        def __init__(self, **_kwargs):
            self.calls = 0

        async def run(self, _prompt, *, timeout):
            assert timeout == 5
            self.calls += 1
            if self.calls == 1:
                raise ChatCompletionError("API returned HTTP 429.", retryable=True)
            return ChatResult("recovered", 2, 1, 1)

    monkeypatch.setenv("ALE_TEST_API_KEY", "fictional-test-key")
    monkeypatch.setattr("ale.brain.RETRY_BASE_DELAY", 0)
    monkeypatch.setattr(
        "ale.integrations.openai_compatible.OpenAICompatibleClient", StubClient
    )
    brain = Brain(
        None,
        BrainConfig(
            provider="openai-compatible",
            model="catalog-model",
            base_url="https://api.example.test/v1",
            api_key_env="ALE_TEST_API_KEY",
            api_cost_class="paid",
            paid_usage_consent=True,
        ),
    )

    assert await brain.think("prompt", timeout=5, max_retries=1) == "recovered"


@pytest.mark.parametrize(
    "mode,cost_class,consent,expected",
    [
        ("free_only", "unknown", True, "classified Free"),
        ("free_first", "paid", True, "classified Free"),
        ("manual", "paid", False, "explicit paid AI consent"),
        ("lowest_cost", "unknown", False, "requires provider-reported pricing"),
    ],
)
def test_brain_preflight_fails_closed_for_ai_execution_modes(
    mode, cost_class, consent, expected
):
    config = BrainConfig(
        provider="openai-compatible",
        model="catalog-model",
        api_key_env="",
        ai_execution_mode=mode,
        api_cost_class=cost_class,
        paid_usage_consent=consent,
    )

    message = asyncio.run(Brain(None, config).preflight())

    assert expected in message


def test_free_only_rejects_cli_provider():
    config = BrainConfig(provider="claude", ai_execution_mode="free_only")

    message = asyncio.run(Brain(None, config).preflight())

    assert "requires selecting an API provider" in message


def test_api_model_can_be_saved_before_catalog_selection():
    config = BrainConfig(provider="openai-compatible", model="")

    assert config.model == ""
    assert asyncio.run(Brain(None, config).preflight()) == (
        "Set brain.model to the model ID supported by your API endpoint."
    )
