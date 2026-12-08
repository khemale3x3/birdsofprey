import asyncio
import json

import httpx
import pytest

from ale.integrations.openai_compatible import (
    ChatCompletionError,
    OpenAICompatibleClient,
)


def test_chat_completion_sends_text_only_request_and_parses_usage():
    captured = {}

    def handle(request):
        captured["url"] = str(request.url)
        captured["authorization"] = request.headers.get("Authorization")
        captured["body"] = request.read().decode()
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "ready"}}],
                "usage": {"prompt_tokens": 9, "completion_tokens": 3},
            },
        )

    result = asyncio.run(
        OpenAICompatibleClient(
            "https://api.example.com/v1/",
            "example-model",
            "example-secret",
            transport=httpx.MockTransport(handle),
        ).run("hello", timeout=5)
    )
    assert captured["url"] == "https://api.example.com/v1/chat/completions"
    assert captured["authorization"] == "Bearer example-secret"
    body = json.loads(captured["body"])
    assert body["messages"] == [{"role": "user", "content": "hello"}]
    assert "tools" not in body
    assert (result.text, result.input_tokens, result.output_tokens) == ("ready", 9, 3)


@pytest.mark.parametrize(
    "status, retryable",
    [(401, False), (429, True), (503, True)],
)
def test_http_errors_are_sanitized_and_classified(status, retryable):
    def handle(_request):
        return httpx.Response(status, text="example-secret was echoed")

    client = OpenAICompatibleClient(
        "https://api.example.com/v1",
        "example-model",
        "example-secret",
        transport=httpx.MockTransport(handle),
    )
    with pytest.raises(ChatCompletionError) as error:
        asyncio.run(client.run("hello", timeout=5))
    assert error.value.retryable is retryable
    assert "example-secret" not in str(error.value)
    assert f"HTTP {status}" in str(error.value)


def test_malformed_success_response_is_reported():
    client = OpenAICompatibleClient(
        "https://api.example.com/v1",
        "example-model",
        transport=httpx.MockTransport(
            lambda _request: httpx.Response(200, json={"unexpected": True})
        ),
    )
    with pytest.raises(ChatCompletionError, match="invalid chat-completions response"):
        asyncio.run(client.run("hello", timeout=5))
