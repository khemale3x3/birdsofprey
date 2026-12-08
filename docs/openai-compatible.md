# AI API providers

The dashboard's **AI & Agents** page configures Ale's existing text-only
Brain gateway. The provider cards offer a **Configure** shortcut that fills in
the provider endpoint and key name. Save the connection, refresh the live
model catalog, choose a model, then activate it. Model IDs are read from the
provider rather than pinned in Ale. The dashboard reports whether a key is
saved, but never returns or displays the key itself.

Supported API connections:

| Provider | API protocol | Key environment variable |
|---|---|---|
| Google Gemini | OpenAI-compatible | `GEMINI_API_KEY` |
| Groq | OpenAI-compatible | `GROQ_API_KEY` |
| OpenRouter | OpenAI-compatible | `OPENROUTER_API_KEY` |
| DeepSeek | OpenAI-compatible | `DEEPSEEK_API_KEY` |
| OpenAI | OpenAI-compatible | `OPENAI_API_KEY` |
| Anthropic Claude API | Messages API | `ANTHROPIC_API_KEY` |
| Ollama | OpenAI-compatible, local | none by default |
| Custom endpoint | OpenAI-compatible | `ALE_API_KEY` or a custom `ALE_AI_KEY_*` name |

The dashboard stores API keys in the local `.env` file. Keys are masked in
the form, cleared after saving, and never returned by settings or provider
status APIs. Provider connection tests only read the model catalog; they do
not send an inference prompt.

## Spend controls

Choose **Free Only**, **Free First**, **Lowest Cost**, or **Manual provider
selection**. The first two only run an API model classified as Free; unknown
pricing is not assumed to be free. If the provider reports per-model pricing,
Ale uses that catalog data. Otherwise, set the selected model's classification
yourself after checking the provider's current account/model pricing. Free
quotas vary, and a provider may require billing details.

Gemini and Groq offer free tiers under current eligibility and rate limits;
OpenRouter lists models that may be free; Ollama runs locally without an API
charge. A provider having a free tier does not make every model free. Select
the exact model and verify its current terms before classifying it as Free.

Paid models require the explicit paid-use checkbox. Ale does not silently
switch to a paid provider or model. The daily API call limit is separate from
provider billing. **Free First currently uses the one selected API connection;
it stops on provider failure rather than falling back to a paid connection.**
The dashboard cannot estimate API spend when a provider does not publish
pricing, and token charges still depend on that provider's account and terms.

## Local Ollama

Install and start Ollama, then download a model supported by your machine.
Choose **Configure** on the Ollama provider card, refresh the catalog, and
choose the exact installed model. The
default endpoint is `http://localhost:11434/v1`; set `OLLAMA_BASE_URL` in
`.env` to override it. No API key is needed by default. Local model quality,
speed, and hardware use vary.

## Configuration outside the dashboard

For an OpenAI-compatible provider, `ale.yaml` can contain:

```yaml
brain:
  provider: openai-compatible
  model: your-provider-model-id
  base_url: https://api.example.com/v1
  api_key_env: ALE_API_KEY
  api_protocol: openai
  ai_execution_mode: manual
  api_cost_class: unknown
  paid_usage_consent: false
  api_daily_limit: 0
```

Anthropic uses `api_protocol: anthropic` and the Messages API. Keep API keys
in `.env`, not in `ale.yaml`. Base URLs must use HTTPS except for localhost.
Calls are text-only, use bounded retries for transient failures, and record
token counts plus provider-reported costs when available.

A ChatGPT web subscription is not an OpenAI API key or API credit. To use a
ChatGPT plan supported by Codex, configure `codex` instead; OpenAI API billing
is separate.

For an MCP-compatible AI client, use `ale mcp` as its stdio server; see
[Your coding agent (MCP)](configuration.md#your-coding-agent-mcp). MCP agents
are separate from the direct API provider configured under `brain`.
