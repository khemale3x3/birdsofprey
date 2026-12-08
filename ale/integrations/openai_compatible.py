"""Small, text-only client for OpenAI-compatible chat-completions APIs."""

import math
import time
from dataclasses import dataclass

import httpx


@dataclass(frozen=True)
class ChatResult:
    text: str
    input_tokens: int
    output_tokens: int
    duration_ms: int
    cost_usd: float = 0.0


class ChatCompletionError(Exception):
    def __init__(self, message: str, *, retryable: bool = False):
        super().__init__(message)
        self.retryable = retryable


class OpenAICompatibleClient:
    def __init__(
        self,
        base_url: str,
        model: str,
        api_key: str = "",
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
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        payload = {
            "model": self.model,
            "messages": [{"role": "user", "content": prompt}],
        }
        if temperature is not None:
            payload["temperature"] = temperature
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens
        started = time.monotonic()
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(timeout),
                follow_redirects=False,
                transport=self.transport,
            ) as client:
                response = await client.post(
                    f"{self.base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                )
        except httpx.TimeoutException as e:
            raise ChatCompletionError("API request timed out.", retryable=True) from e
        except httpx.TransportError as e:
            raise ChatCompletionError("API connection failed.", retryable=True) from e

        if response.status_code >= 400:
            retryable = response.status_code in (408, 409, 425, 429) or response.status_code >= 500
            raise ChatCompletionError(
                f"API returned HTTP {response.status_code}.", retryable=retryable
            )
        try:
            body = response.json()
            message = body["choices"][0]["message"]["content"]
            if not isinstance(message, str):
                raise TypeError("response content is not text")
        except (ValueError, KeyError, IndexError, TypeError) as e:
            raise ChatCompletionError("API returned an invalid chat-completions response.") from e

        usage = body.get("usage")
        if not isinstance(usage, dict):
            usage = {}
        return ChatResult(
            text=message,
            input_tokens=_nonnegative_int(usage.get("prompt_tokens")),
            output_tokens=_nonnegative_int(usage.get("completion_tokens")),
            duration_ms=max(0, round((time.monotonic() - started) * 1000)),
            cost_usd=_nonnegative_float(usage.get("cost")),
        )


def _nonnegative_int(value) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _nonnegative_float(value) -> float:
    try:
        result = float(value or 0)
    except (TypeError, ValueError):
        return 0.0
    return result if math.isfinite(result) and result >= 0 else 0.0
