<p align="center">
  <a href="https://sellbird.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/brand/ale-wordmark-white.svg">
      <img src="docs/brand/ale-wordmark.svg" alt="Ale" width="300">
    </picture>
  </a>
</p>

<p align="center"><strong>The open-source outreach platform that runs on your Claude or ChatGPT plan.</strong></p>

<p align="center">
Ale finds companies that need what you sell, finds the person who decides, checks their email address, writes each one a personal cold email, sends it and handles the replies.
It runs on your own machine, and by default nothing goes out until you approve it.
</p>

<p align="center">
  <a href="https://x.com/ale"><img alt="Follow @ale on X" src="https://img.shields.io/badge/follow-%40ale-000000?logo=x&logoColor=white"></a>
  <a href="https://github.com/ethanplusai/sellbird/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/ethanplusai/sellbird?style=flat&logo=github&label=stars&color=244b62&cacheSeconds=3600"></a>
  <a href="https://github.com/ethanplusai/sellbird/actions/workflows/tests.yml"><img alt="Tests" src="https://github.com/ethanplusai/sellbird/actions/workflows/tests.yml/badge.svg"></a>
  <a href="https://www.gnu.org/licenses/agpl-3.0.html"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-244b62"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-244b62?logo=python&logoColor=white">
  <a href="https://sellbird.ai"><img alt="Hosted at sellbird.ai" src="https://img.shields.io/badge/hosted-sellbird.ai-244b62"></a>
  <a href="https://sellbird.ai/harvey/"><img alt="Formerly Harvey" src="https://img.shields.io/badge/formerly-Harvey-8aa0ad"></a>
</p>

<p align="center">
  <a href="https://trendshift.io/repositories/303676?utm_source=repository-badge&amp;utm_medium=badge&amp;utm_campaign=badge-repository-303676" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/repositories/303676" alt="ethanplusai%2Fsellbird | Trendshift" width="250" height="55"/></a>
</p>

> **Ale is the new name for Sellbird, previously Harvey.** Same project and capabilities, with a new name. Existing Sellbird and Harvey setups carry over; see [Upgrading](#upgrading-from-sellbird-and-harvey).

**New releases, features and the roadmap go out first on X: [follow @ale](https://x.com/).**

**Prefer not to run it yourself? [sellbird.ai](https://sellbird.ai) is the hosted version, with sending domains, inboxes and warmup set up for you. It's in early access.**

![Ale's dashboard: the Today screen, a conversation that needs you, approving a drafted reply in the Outbox, the signals to confirm, searching contacts, then dark mode](docs/dashboard.gif)

<sub>The demo data is invented: "Bookwell" selling online booking to roofers, dental practices and HVAC shops, on `.test` domains.</sub>

## What it does

Ale is a pipeline you can run end to end, or stop at any step.

| | What happens | More |
|---|---|---|
| **Find companies** | Searches for businesses that match your customer: free on OpenStreetMap, or on a paid source you pick. Every paid search shows its cost before it runs. | [Discovery](docs/signals-and-pipeline.md#1-discover--who-exists) |
| **Learn why they'd buy** | Reads each company's own website for the buying signals you confirmed, like no online booking, ads running or a role they're hiring for. No model calls, no cost. | [Signals](docs/signals-and-pipeline.md) |
| **Find who decides** | Finds the owner or manager named on the company's own pages, two people per company at most. | [Enrich](docs/signals-and-pipeline.md#3-enrich--who-decides) |
| **Check the address** | Learns the company's email pattern and verifies one address. Every address is marked verified, risky, guess or invalid, and only deliverable ones are ever sent to. | [Verify](docs/signals-and-pipeline.md#4-verify--can-you-reach-them) |
| **Write and send** | Writes a short sequence for each person from what it found, then sends from your Gmail, Microsoft 365 or SMTP mailbox inside your daily limit and their office hours. | [Sending](docs/approval-and-sending.md) |
| **Handle replies** | Reads every reply, drafts an answer, sets auto-replies aside, honours opt-outs at once, and hands you anything it shouldn't answer alone. | [Dashboard](docs/dashboard.md) |
| **Book meetings** | Checks Google Calendar or Microsoft 365 availability and books only after a prospect clearly confirms a free time. | [Calendar booking](docs/calendar-booking.md) |

Only want the list? Stop after verifying and run `ale export` for a sequencer-ready CSV of everything it found.

```
$ ale run

============================================================
Ale is online.
============================================================
Checking pipeline state...
Decision: write_campaign (3 new prospects with no drafts)
  handler   → Elena Park, Harbor Dental Studio     interested, answer drafted
  handler   → Priya Nair, Highline Roofing         objection, answer drafted
  writer    → 2-email sequence: Phoenix HVAC hiring a dispatcher
  outbox    → 5 emails waiting for your approval
Cycle complete. Sleeping for 15 minutes.
```

## Choose an AI provider

Claude Code and Codex can use their respective subscriptions. Alternatively,
configure Gemini, Groq, OpenRouter, DeepSeek, OpenAI, Anthropic, Ollama, or a
custom compatible endpoint under AI & Agents. Model catalogs are fetched
dynamically. API pricing and free-tier limits vary; a ChatGPT web subscription
is not API access. Free modes reject unknown/paid models, and Ale never
silently switches to paid usage. See [AI API providers](docs/openai-compatible.md)
and [Codex setup](docs/codex.md).

| | |
|---|---|
| Claude Pro or Max, or a ChatGPT plan with Codex | the subscription you already have |
| Direct AI APIs | provider-dependent; may be billed per token |
| Finding businesses | **$0** on the default source, or about $0.37 per 1,000 on the cheapest paid one |
| Reading their websites | **$0**: three HTTP requests each, no model call |
| Writing and sending | your subscription and a mailbox (about $7 a month for Google Workspace) |
| Prospecting tools | **None.** No Apollo, ZoomInfo, Clearbit or Clay. |

How the loop, the budget and the isolation work: [How Ale works](docs/how-it-works.md).

## Quick start

You need:

- **Python 3.11 or newer.** macOS ships 3.9, so run `brew install python@3.13` first if `python3 --version` says so.
- **Claude Pro or Max** with the CLI signed in (`claude login`), a **ChatGPT plan with the Codex CLI** ([Codex setup](docs/codex.md)), or a supported AI API provider ([setup](docs/openai-compatible.md)).
- **A mailbox to send from**, ideally Google Workspace on a separate sending domain. [Microsoft 365](docs/microsoft365.md) and SMTP work too.
- **Warmup on that mailbox.** We recommend [TrulyInbox](https://trulyinbox.com/?via=sellbird): it warms a new mailbox before cold email and keeps it out of spam after, and Ale reads its inbox rate to tell you when you're ready.

### Let Claude set it up

```bash
git clone https://github.com/ethanplusai/sellbird.git
cd sellbird
claude
```

Then say **"set up Ale for me"**. The repo's `CLAUDE.md` turns Claude Code into the setup guide: it checks where you are, installs what's missing, asks what it needs and trains Ale on your product.

### Or do it yourself

```bash
# 1. Install. Use python3.13, not python3: on macOS bare python3 is 3.9.
python3.13 -m venv .venv && source .venv/bin/activate && pip install -e .

# 2. Add credentials. Every variable is documented inline.
cp .env.example .env && $EDITOR .env

# 3. Learn your product from your website (writes ale.local.yaml).
ale train https://your-company.com

# 4. Confirm what makes a good prospect.
ale signals --confirm free

# 5. Find businesses. The default source is free and needs no account.
ale discover

# 6. Open the dashboard and start the loop.
ale dashboard          # prints a private link to http://127.0.0.1:5555
ale run
```

On Linux you can also [run it with Docker](docs/docker.md).

## Nothing sends without you

Every outgoing email waits in the Outbox for your approval until you turn on autopilot yourself. Before anything leaves, a pre-send check with no model involved rejects unfilled merge tags, banned phrases, overlong emails, extra links and undeliverable addresses. Autopilot still holds back any email that links to a domain that isn't yours or quotes Ale's own instructions. `ale sending pause` stops everything at once.

Details: [Approval and sending](docs/approval-and-sending.md) and [Legal and deliverability](docs/deliverability.md).

## Upgrading from Sellbird and Harvey

Harvey was renamed Sellbird in 0.4.0; Sellbird is now Ale. Your configuration,
database, and dashboard sign-in carry over:

```bash
git pull
source .venv/bin/activate
pip install -e .         # once, to install Ale and refresh its command
ale dashboard
```

- On first run, Ale moves `sellbird.yaml`, `sellbird.local.yaml`,
  `data/sellbird.db` (including SQLite WAL/SHM files), logs, and dashboard
  tokens to Ale's names. Harvey-era config, database, and log names are moved
  directly to Ale's names too. Files are never overwritten; if an Ale-named
  destination already exists, compare the two files and choose which to keep.
  Stop an older Ale, Sellbird, or Harvey process before running the migration.
- `SELLBIRD_*` and `HARVEY_*` environment variables still work when their
  `ALE_*` equivalent is unset. Rename them to `ALE_*` when convenient.
- The `sellbird` and `harvey` commands, `python -m sellbird`, and
  `python -m harvey` remain compatibility entry points. Use `ale` and
  `python -m ale` for new scripts.
- If you edited the tracked `sellbird.yaml` or older `harvey.yaml` directly,
  preserve those changes when pulling. Better still, put your settings in
  `ale.local.yaml`, which Git ignores.
- Docker's Compose service is now `ale`. Run `docker compose down`, `git pull`,
  `docker compose build`, then `docker compose up -d`. The old `SELLBIRD_UID`,
  `SELLBIRD_GID`, `HARVEY_UID`, and `HARVEY_GID` build arguments remain accepted.

Links to the previous Harvey repository continue to redirect to the project repository.

## Where your files live

Your config, knowledge and data live in one home folder. Which one, first match wins:

1. `ALE_HOME`, if you set it (the Docker image sets it to `/app`).
2. A checkout: the checkout folder itself, as before.
3. Otherwise, for an installed package (`pip` or `pipx`), your user data folder:

| | Home folder |
|---|---|
| macOS | `~/Library/Application Support/ale` |
| Windows | `%APPDATA%\ale` |
| Linux | `~/.local/share/ale` (or `$XDG_DATA_HOME/ale`) |

Inside it are `ale.yaml` (and `ale.local.yaml` once you train), `.env`,
`prompts/` and `skills/`, all yours to edit. An installed package copies the defaults in on
first run and never overwrites them, so your edits survive upgrades. `data/` holds the
database, the logs and the dashboard token.

## Documentation

| Guide | What's in it |
|---|---|
| [How Ale works](docs/how-it-works.md) | The heartbeat loop, the subscription budget, project structure and the ideas behind it |
| [Signals and the prospecting pipeline](docs/signals-and-pipeline.md) | The 29 signals, cohorts, and the discover, profile, enrich and verify stages |
| [Skills and sub-agents](docs/skills-and-agents.md) | The editable sales playbooks and which agent uses which |
| [Approval and sending](docs/approval-and-sending.md) | The Outbox, autopilot, office hours and email signatures |
| [The dashboard and the data](docs/dashboard.md) | Every screen, how sign-in works, and how the data is stored |
| [Configuration and commands](docs/configuration.md) | `.env`, `ale.yaml` and every command |
| [Inbound form webhooks](docs/inbound-forms.md) | Capture consented form leads and send bounded AI replies |
| [Social outreach through your agent](docs/social-outreach.md) | Give an external social MCP tool a read-only prospect brief |
| [Extensions](docs/extensions.md) | Adding routes, heartbeat steps and commands from a separate package |
| [Using a ChatGPT plan (Codex)](docs/codex.md) | Running on Codex instead of Claude |
| [OpenAI-compatible APIs](docs/openai-compatible.md) | Connecting a direct API endpoint |
| [Legal and deliverability](docs/deliverability.md) | The rules you're sending under, and warmup |
| [Microsoft 365](docs/microsoft365.md) · [Precleared](docs/precleared.md) | Provider setup guides |
| [Docker](docs/docker.md) · [Troubleshooting](docs/troubleshooting.md) · [Roadmap](docs/roadmap.md) | Running, fixing and what's next |

## Contributing

Before opening a pull request, run the local checks:

```bash
python3.13 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
python scripts/check_docs.py
python -m pytest -q
```

Or run the documentation step through the CLI after installation:

```bash
ale docs check
```

Pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it covers keeping real contact data out of the repo, test email, and signing off your commits. Found a security problem? Follow [SECURITY.md](SECURITY.md) instead of opening an issue.

See [CHANGELOG.md](CHANGELOG.md) for what changed in each release, and [follow @ale on X](https://x.com/ale) to hear about new ones first.

## License

Ale is licensed under the [GNU Affero General Public License v3.0](https://www.gnu.org/licenses/agpl-3.0.html). Harvey releases up to 0.3.x were released under MIT, and that code keeps its MIT notice in [NOTICE](NOTICE).

TrulyInbox links in this project are affiliate links: the maintainer may earn a commission, at no extra cost to you.
