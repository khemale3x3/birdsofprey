"""Text-only Anthropic Messages API adapter for the existing Brain gateway."""

import time

import httpx

from ale.integrations.openai_compatible import (
    ChatCompletionError,
    ChatResult,
)


class AnthropicMessagesClient:
    def __init__(
        self,
        base_url: str,
        model: str,
        api_key: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.api_key = api_key
        self.transport = transport

    async def run(
        self,
        prompt: str,
        *,
        timeout: float,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> ChatResult:
        payload = {
            "model": self.model,
            "max_tokens": max_tokens or 1024,
            "messages": [{"role": "user", "content": prompt}],
        }
        if temperature is not None:
            payload["temperature"] = temperature
        started = time.monotonic()
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(timeout),
                follow_redirects=False,
                transport=self.transport,
            ) as client:
                response = await client.post(
                    f"{self.base_url}/messages",
                    headers={
                        "Content-Type": "application/json",
                        "x-api-key": self.api_key,
                        "anthropic-version": "2023-06-01",
                    },
                    json=payload,
                )
        except httpx.TimeoutException as exc:
            raise ChatCompletionError("API request timed out.", retryable=True) from exc
        except httpx.TransportError as exc:
            raise ChatCompletionError("API connection failed.", retryable=True) from exc

        if response.status_code >= 400:
            retryable = (
                response.status_code in (408, 409, 425, 429)
                or response.status_code >= 500
            )
            raise ChatCompletionError(
                f"API returned HTTP {response.status_code}.", retryable=retryable
            )
        try:
            body = response.json()
            blocks = body["content"]
            text = "".join(
                block["text"] for block in blocks
                if isinstance(block, dict) and block.get("type") == "text"
                and isinstance(block.get("text"), str)
            )
            usage = body.get("usage") or {}
            if not isinstance(usage, dict) or not text:
                raise TypeError("response content is not text")
        except (ValueError, KeyError, TypeError) as exc:
            raise ChatCompletionError("API returned an invalid Messages response.") from exc
        return ChatResult(
            text=text,
            input_tokens=_nonnegative_int(usage.get("input_tokens")),
            output_tokens=_nonnegative_int(usage.get("output_tokens")),
            duration_ms=max(0, round((time.monotonic() - started) * 1000)),
        )


def _nonnegative_int(value) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0
