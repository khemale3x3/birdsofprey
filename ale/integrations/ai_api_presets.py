"""Provider endpoints for the shared text-only API brain."""

from __future__ import annotations

import math
import os
from dataclasses import dataclass


@dataclass(frozen=True)
class ApiPreset:
    id: str
    name: str
    base_url: str
    key_env: str
    protocol: str
    default_cost_class: str
    detail: str
    access_label: str
    setup_url: str


API_PRESETS = {
    "gemini": ApiPreset(
        "gemini", "Google Gemini",
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "GEMINI_API_KEY", "openai", "unknown",
        "Free quota depends on the selected model, account, and current Google limits.",
        "Free tier available",
        "https://aistudio.google.com/apikey",
    ),
    "groq": ApiPreset(
        "groq", "Groq", "https://api.groq.com/openai/v1",
        "GROQ_API_KEY", "openai", "unknown",
        "Developer limits vary by model and account; verify the current free quota.",
        "Free developer tier",
        "https://console.groq.com/keys",
    ),
    "openrouter": ApiPreset(
        "openrouter", "OpenRouter", "https://openrouter.ai/api/v1",
        "OPENROUTER_API_KEY", "openai", "unknown",
        "Model pricing varies; the live catalog may include per-model pricing.",
        "Free models available",
        "https://openrouter.ai/settings/keys",
    ),
    "deepseek": ApiPreset(
        "deepseek", "DeepSeek", "https://api.deepseek.com/v1",
        "DEEPSEEK_API_KEY", "openai", "paid",
        "Usage-based paid API; check current model prices before enabling paid use.",
        "Paid API",
        "https://platform.deepseek.com/",
    ),
    "openai": ApiPreset(
        "openai", "OpenAI", "https://api.openai.com/v1",
        "OPENAI_API_KEY", "openai", "paid",
        "Usage-based paid API; API billing is separate from ChatGPT subscriptions.",
        "Paid API",
        "https://platform.openai.com/api-keys",
    ),
    "anthropic": ApiPreset(
        "anthropic", "Anthropic Claude API", "https://api.anthropic.com/v1",
        "ANTHROPIC_API_KEY", "anthropic", "paid",
        "Usage-based paid API; separate from Claude CLI subscription login.",
        "Paid API",
        "https://console.anthropic.com/settings/keys",
    ),
    "ollama": ApiPreset(
        "ollama", "Ollama (local)", "http://localhost:11434/v1",
        "", "openai", "free",
        "Runs on your machine; no per-token API charge. Hardware use still applies.",
        "Local · no API charge",
        "https://ollama.com/download",
    ),
    "custom": ApiPreset(
        "custom", "Custom OpenAI-compatible endpoint",
        "https://api.openai.com/v1", "ALE_API_KEY", "openai", "unknown",
        "Use an HTTPS chat-completions endpoint, or localhost for a local service.",
        "Depends on endpoint",
        "",
    ),
}


def public_presets() -> list[dict[str, str]]:
    result = []
    for item in API_PRESETS.values():
        base_url = item.base_url
        if item.id == "ollama":
            base_url = os.getenv("OLLAMA_BASE_URL", base_url).strip().rstrip("/")
            if not base_url.endswith("/v1"):
                base_url += "/v1"
        result.append({
            "id": item.id,
            "name": item.name,
            "base_url": base_url,
            "key_env": item.key_env,
            "protocol": item.protocol,
            "default_cost_class": item.default_cost_class,
            "detail": item.detail,
            "access_label": item.access_label,
            "setup_url": item.setup_url,
        })
    return result


def model_cost_class(row: dict, preset: str) -> str:
    """Use provider-reported token prices when present; never infer a model ID."""
    pricing = model_pricing(row)
    if pricing is not None:
        return "free" if (
            pricing["input_per_million_usd"] == 0
            and pricing["output_per_million_usd"] == 0
        ) else "paid"
    return API_PRESETS.get(preset, API_PRESETS["custom"]).default_cost_class


def model_pricing(row: dict) -> dict[str, float] | None:
    pricing = row.get("pricing")
    if not isinstance(pricing, dict):
        return None
    try:
        input_price = float(pricing["prompt"]) * 1_000_000
        output_price = float(pricing["completion"]) * 1_000_000
    except (KeyError, TypeError, ValueError):
        return None
    if not all(math.isfinite(value) and value >= 0 for value in (
        input_price, output_price,
    )):
        return None
    return {
        "input_per_million_usd": input_price,
        "output_per_million_usd": output_price,
    }


def api_auth_headers(api_key: str, protocol: str) -> dict[str, str]:
    if protocol == "anthropic":
        return {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        } if api_key else {"anthropic-version": "2023-06-01"}
    return {"Authorization": f"Bearer {api_key}"} if api_key else {}
