# MCPShelf ⚡
> The Open Model Context Protocol (MCP) Registry, Marketplace & Security Directory

[![CI](https://github.com/RitualDev-Lab/MCPShelf/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/RitualDev-Lab/MCPShelf/actions/workflows/ci.yml)
[![PRs Welcome](https://img.shields.io/badge/PRs-Add_Your_MCP_Server_in_30s-brightgreen?style=flat-square&logo=github)](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=mcp_server_submission.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/RitualDev-Lab/MCPShelf/badge)](https://securityscorecards.dev/viewer/?repo=github.com/RitualDev-Lab/MCPShelf)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/9834/badge)](https://www.bestpractices.dev/projects/9834)
[![Live Registry](https://img.shields.io/badge/Live_Registry-mcp.ritualdev.in-22c55e.svg?style=flat-square&logo=googlechrome&logoColor=white)](https://mcp.ritualdev.in)
[![npm](https://img.shields.io/npm/v/@ritualdev-lab/mcpshelf.svg?style=flat-square&color=cb3837&logo=npm)](https://www.npmjs.com/package/@ritualdev-lab/mcpshelf)
[![PyPI](https://img.shields.io/pypi/v/mcpshelf.svg?style=flat-square&color=3775A9&logo=pypi&logoColor=white)](https://pypi.org/project/mcpshelf/)
[![Coverage](https://img.shields.io/badge/Coverage-100%25-brightgreen.svg?style=flat-square)](tests/)
[![Trust Rubric](https://img.shields.io/badge/Trust_Rubric-5--Factor_Audited-emerald.svg?style=flat-square)](TRUST_SCORE.md)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg?style=flat-square)](LICENSE)
[![MCP Protocol](https://img.shields.io/badge/MCP_Protocol-v1.1.0-6366f1.svg?style=flat-square)](https://modelcontextprotocol.io)

### Zero-Friction 30-Second Quickstart (Search & Safely Install MCP Servers)

- **Supported Runtimes & Platforms:** Node.js `>= 20.0.0` (`@ritualdev-lab/mcpshelf`) or Python `>= 3.10` (`mcpshelf` on PyPI) across Linux, macOS, and Windows.
- **Run vs Install:** Run once with `npx -y @ritualdev-lab/mcpshelf` / `uvx mcpshelf`, or install globally (`npm install -g @ritualdev-lab/mcpshelf` / `pip install mcpshelf`).

```bash
npx -y @ritualdev-lab/mcpshelf search postgres
# Compare 2-3 servers side-by-side as a copy-pasteable Trust Score Markdown table:
npx -y @ritualdev-lab/mcpshelf compare agentshield dbshield --markdown
# Minimal MCP config (~/.cursor/mcp.json):
# { "mcpServers": { "mcpshelf": { "command": "npx", "args": ["-y", "@ritualdev-lab/mcpshelf-mcp"] } } }
```

<p align="center">
  <img src="assets/demo.gif" alt="MCPShelf Live Terminal Demo" width="820" />
</p>

> 9-second terminal demo (see [`assets/demo.tape`](assets/demo.tape)): replaces unvetted MCP server guesswork with audited 5-factor Trust Scores and 1-click Cursor/Claude/Windsurf installation.

## ⚖️ Comparison: Hard Benchmarks & Alternatives

| Developer Workflow | Without `MCPShelf` | With `MCPShelf` | Improvement |
| :--- | :---: | :---: | :---: |
| **Server discovery & security vetting** | Manual GitHub hunting, zero permission audit | **400+ servers graded by 5-factor Trust Rubric** | **Instant `1.5–10.0` risk rating** |
| **Privilege visibility** | Hidden `shell_execution` / `credential_access` flags | **Automated AST & schema sandbox badges** | **Explicit risk tier before install** |
| **Client setup (Cursor, Claude, Windsurf, VS Code)** | Hand-editing 4+ OS JSON config files | **`npx @ritualdev-lab/mcpshelf install <id>`** | **1 command + URI deep links** |


**MCPShelf** is an open-source, decentralized registry and web marketplace for **Model Context Protocol (MCP)** servers. Hosted live at **[mcp.ritualdev.in](https://mcp.ritualdev.in)**, it mirrors the official Model Context Protocol registry while providing instant fuzzy search, 1-click install snippets, verified multi-factor security audit scores, community ratings, and a creator claim & badge loop.

> **🚀 Built an MCP server? Add it in 30 seconds — unlock 4 creator launch perks free:**
> 1. **Free 14-Day Category Spotlight** — pinned visibility automatically triggered on merge or when you claim & embed the badge
> 2. **Verified Trust Score Badge** — embeddable live SVG for your GitHub `README.md`
> 3. **X / LinkedIn Launch Shoutout** — pre-filled launch cards + Weekly AI Agent Digest feature (5,200+ subscribers)
> 4. **Live Click & Install Analytics** — real-time outbound click, badge referral & install copy telemetry via `cloudflare/worker.ts` + auto-sync to **[DevShelf](https://devshelf.ritualdev.in)**
>
> 👉 [**Add Your MCP Server in 30s**](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=mcp_server_submission.yml) · [**5-Line JSON PR (`data/community/`)**](CONTRIBUTING.md) · [**Already Listed? Claim & Copy Badge**](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=02_claim_or_update_server.yml)

---

## 🌟 Key Features

- **⚡ 400+ Verified MCP Servers**: Continuously deduplicated and synchronized with [`registry.modelcontextprotocol.io`](https://registry.modelcontextprotocol.io) nightly via automated GitHub Actions.
- **🛡️ 5-Factor Security Audit Scores & Trust Rubric**: Granular trust ratings (1.5 to 10.0) evaluating Code Provenance, Package Distribution, Permission Sandboxing, Documentation Compliance, and Automated AST Auditing. Read the full [Trust Scoring Rubric](TRUST_SCORE.md).
- **🖱️ 1-Click Install Formats & Deep Links**: Instant copy-paste JSON configurations and native URI scheme 1-click links (`cursor://...`, `vscode:...`) for:
  - **Cursor IDE** (`~/.cursor/mcp.json` & 1-Click Deeplink)
  - **Anthropic Claude Desktop** (`claude_desktop_config.json`)
  - **Windsurf** (`~/.codeium/windsurf/mcp_config.json`)
  - **Cline** (Cline MCP settings)
  - **Zed Editor** (`~/.config/zed/settings.json`)
  - **VS Code / Roo Code** (`~/.vscode/mcpSettings.json` & 1-Click Deeplink)
  - **Terminal / CLI** (`npx -y ...`, `uvx ...`)
- **🛠️ Automated MCP Schema & Capability Introspector**: Live tool schema inspection (`#schemaDrawer` on web, automated stdio/SSE probe via `@modelcontextprotocol/sdk` in CI), parameter schemas, and context token overhead meter.
- **🛡️ Sandbox Risk Scanner & Standardized Badges**: Automated detection of privilege flags (`shell_execution`, `fs_write`, `network_outbound`, `credential_access`), risk tiers (`Low`, `Moderate`, `Elevated`, `High`), transport badges (`stdio`, `sse`), and runtime badges (`npx`, `uvx`, `docker`, `python`).
- **📦 Multi-Server Config Bundler**: Interactive Cart/Stack Configurator allowing developers to bundle multiple servers, customize required environment variables in real time, and export unified client configs.
- **🌐 Versioned Static Registry & DevShelf Cross-Sync**: Permanent semantic endpoints at `https://mcp.ritualdev.in/v1/servers.json` and scheduled cross-sync pipeline sharing verified tools with [DevShelf](https://github.com/RitualDev-Lab/DevShelf).
- **🚀 Creator Self-Serve Boosting ("LinkedIn / X Promoted Spots")**:
  - Transparent promoted placements with `rel="sponsored"` compliance.
  - Self-serve checkout powered by Dodo Payments & Stripe (via [`@ritualdev-lab/mcp-monetize`](https://www.npmjs.com/package/@ritualdev-lab/mcp-monetize)).
  - Tiers: **Category Spotlight** ($19/mo), **Homepage Hero** ($49/mo), and **Enterprise Partner** ($99/mo).
- **🤖 AEO / GEO & AI Search Native**: Machine discovery manifests (`/llms.txt`, `/sitemap.xml`, `/robots.txt`) optimized for AI search engines like Perplexity, ChatGPT, and Claude.

---

## 🤖 Submit or Claim Your MCP Server (30-Second Loop)

No need to touch compiled `data/catalog.json` or rebuild 400+ HTML files under `site/`:

### Option A: 30-Second No-Code GitHub Issue Form
1. Go to **[New Issue &rarr; Submit an MCP Server](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=mcp_server_submission.yml)** (or [mcp.ritualdev.in/submit.html](https://mcp.ritualdev.in/submit.html)).
2. Paste your server identifier, title, short description, repo URL, category, and optional `npx`/`uvx` command (`server.json` is **optional**).
3. Our **MCPShelf Bot** validates capabilities, evaluates the 5-factor Trust Score, and opens a tiny `data/community/<slug>.json` PR with you credited as **Co-Author**.

### Option B: 5-Line Community Drop-In PR (`data/community/<slug>.json`)
Add one tiny JSON file at `data/community/<your-server>.json` (see [CONTRIBUTING.md](CONTRIBUTING.md)) — CI validates only your file and GitHub Pages builds the web pages, SVG badges, and feeds automatically on merge!

### What Unlocks Automatically When You Claim or Merge:
- 🚀 **Free 14-Day Category Spotlight**: Highlighted placement in `mcp.ritualdev.in` search and category views for 14 days at \$0.
- 🏷️ **Verified & Trust Score SVG Badges**: Ready-to-paste README badges pointing to `https://mcp.ritualdev.in/servers/<slug>.html`.
- 📣 **X / LinkedIn Launch Shoutout + Weekly Outreach**: Automated share links on merge plus weekly click/install digests.
- 📊 **Live Click & Install Analytics**: Outbound click, badge referral & install copy telemetry via `cloudflare/worker.ts`.
- 🔗 **Automatic DevShelf Cross-Sync**: Verified servers sync automatically to [DevShelf](https://github.com/RitualDev-Lab/DevShelf) via `cross-sync-devshelf.yml`.

- 🌱 Want starter code/docs/security tasks? Check **[Good First Issues](https://github.com/RitualDev-Lab/MCPShelf/labels/good%20first%20issue)**!
- 🏷️ Already listed? Every server page (`https://mcp.ritualdev.in/servers/<slug>.html`) has a **"Are you the creator? Claim / Fix Trust Score / Copy Verified Badge"** box — or open **[Claim / Update Listed MCP Server](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=02_claim_or_update_server.yml)**!

---

## 🏷️ Embed Verification Badges in your GitHub README

Every server page at `https://mcp.ritualdev.in/servers/<server-slug>.html` includes 1-click copyable badges and a pre-filled Claim/Update box. Paste either SVG badge into your own `README.md` to showcase official verification and drive referral traffic back to `mcp.ritualdev.in`:

### 1. Verified on MCPShelf Badge
```markdown
[![Verified on MCPShelf](https://mcp.ritualdev.in/api/v1/badges/verified/<server-slug>.svg)](https://mcp.ritualdev.in/servers/<server-slug>.html)
```
*(Preview: `⚡ MCPShelf | ✓ Verified` or `★ 9.5/10`)*

### 2. Live Trust Score Badge
```markdown
[![Trust Score](https://mcp.ritualdev.in/api/v1/badges/trust/<server-slug>.svg)](https://mcp.ritualdev.in/servers/<server-slug>.html)
```
*(Preview: `🛡️ Trust Score | 9.5/10` color-coded Emerald, Amber, or Rose based on risk analysis)*

### 3. Protocol Ready Badges
```markdown
[![Model Context Protocol](https://mcp.ritualdev.in/api/v1/badges/protocol.svg)](https://mcp.ritualdev.in)
[![Zero-Leak Audited](https://mcp.ritualdev.in/api/v1/badges/zero-leak.svg)](https://mcp.ritualdev.in)
[![Claude & Cursor Ready](https://mcp.ritualdev.in/api/v1/badges/mcp-ready.svg)](https://mcp.ritualdev.in)
```

---

## 💰 Self-Serve Creator Boosting Tiers

To promote your MCP server to thousands of AI developers building with Claude and Cursor:

| Tier | Price | Placement & Visibility Perks |
| :--- | :---: | :--- |
| **🚀 Category Spotlight** | **\$19 / mo** | • Pinned to top 3 slots in its category<br>• Transparent "Promoted" badge<br>• 2x search relevance multiplier |
| **⚡ Homepage Hero Boost** | **\$49 / mo** | • Featured in the Homepage Hero Spotlight Grid<br>• Highlighted card across all search queries<br>• Featured in weekly newsletter to 5,000+ AI developers |
| **🛡️ Enterprise Verified Partner** | **\$99 / mo** | • Gold Verification Shield checkmark<br>• Dedicated Security Audit report badge<br>• Featured in curated Enterprise AI Agent stack |

Visit **[mcp.ritualdev.in/boost.html](https://mcp.ritualdev.in/boost.html)** to activate instant boosting.

### ⚡ Automated Webhook Integration (Dodo Payments)

MCPShelf includes an automated webhook fulfillment engine for instant, self-serve boosting upon checkout:

- **Webhook Endpoint**: `POST https://mcp.ritualdev.in/api/v1/webhooks/dodo`
- **Supported Events**:
  - `payment.succeeded`: Automatically activates server placement boost in `data/sponsors.json`.
  - `subscription.active` / `subscription.renewed`: Enforces recurring monthly boost visibility.
  - `subscription.cancelled` / `payment.refunded`: Deactivates boost immediately upon cancellation.
- **Enterprise Security**:
  - **Fail Closed**: Strictly rejects unverified webhooks if `DODO_WEBHOOK_SECRET` is unset.
  - **Cryptographic HMAC-SHA256**: Validates header signatures with constant-time equality checks (`timingSafeEqual`).
  - **Replay Attack Protection**: Deduplicates events by event ID and rejects stale timestamps (>300s).
  - **Atomic File Persistence**: Updates `data/sponsors.json` via atomic rename to eliminate race conditions.

---

## 📰 Weekly AI Agent Digest & RSS / JSON Feeds

Stay ahead of the Model Context Protocol ecosystem with the curated **Weekly AI Agent Digest**, delivered every Friday morning to 5,200+ engineers building autonomous agents:

- **Web Portal & Newsletter**: [mcp.ritualdev.in/digest.html](https://mcp.ritualdev.in/digest.html)
- **RSS 2.0 Feed** (with 1200x630 preview card enclosures): `https://mcp.ritualdev.in/feed.xml`
- **JSON Feed 1.1** (Agent-ready machine consumable feed): `https://mcp.ritualdev.in/feed.json`
- **Programmatic Feed API**: `GET https://mcp.ritualdev.in/api/v1/digest`
- **Subscriber Ingestion API**: `POST https://mcp.ritualdev.in/api/v1/subscribe`

```bash
# Subscribe programmatically to the weekly digest
curl -X POST https://mcp.ritualdev.in/api/v1/subscribe \
  -H "Content-Type: application/json" \
  -d '{"email": "developer@example.com", "source": "terminal"}'
```

---

## 📦 Multi-Language Ecosystem & CLI

### NPM CLI & Direct Execution
MCPShelf is available directly via npm:
```bash
# Connect as official Model Context Protocol (MCP) server
npx @ritualdev-lab/mcpshelf mcp

# Launch interactive keyboard-driven terminal explorer (TUI)
npx @ritualdev-lab/mcpshelf explore

# Instant search across all verified MCP servers (--markdown, --share, --json)
npx @ritualdev-lab/mcpshelf search <query> [--markdown] [--share] [--json]

# Compare 2-3 servers side-by-side with Trust Score breakdown + shareable link
npx @ritualdev-lab/mcpshelf compare <slug1> <slug2> [slug3] [--markdown|--json]

# Generate 1-click install snippets for Claude, Cursor, Windsurf, Zed, or VS Code
npx @ritualdev-lab/mcpshelf install <server-id> [--client=claude|cursor|windsurf|zed|vscode|terminal]

# Run trust & multi-factor security compliance audit (see TRUST_SCORE.md)
npx @ritualdev-lab/mcpshelf audit <server-id> [--markdown] [--share] [--json]
```

## ⚙️ Configuration (Cursor, Claude Desktop, Windsurf, VS Code)
You can connect the MCPShelf registry directly into Claude Desktop, Cursor, or VS Code so your AI assistant can discover and install MCP servers on the fly:

```json
{
  "mcpServers": {
    "mcpshelf": {
      "command": "npx",
      "args": ["-y", "@ritualdev-lab/mcpshelf", "mcp"]
    }
  }
}
```

### Python SDK & PyPI Package
```bash
pip install mcpshelf

# Search servers via Python CLI
mcpshelf search database

# Run local MCP server over stdio
python -m mcpshelf.server
# or
mcpshelf mcp
```

---

## 🔌 Unified Developer Submission API (MCPShelf & DevShelf)

Developers and agent frameworks can programmatically submit MCP servers and developer tools to both **MCPShelf** and **DevShelf** using the unified ingestion API or CLI.

### Option 1: Via CLI
```bash
# Submit to MCPShelf
npx @ritualdev-lab/mcpshelf submit ./server.json --target=mcpshelf

# Submit to DevShelf
npx @ritualdev-lab/mcpshelf submit ./tool.json --target=devshelf
```

### Option 2: Via REST API (`POST /api/v1/submit`)
```bash
curl -X POST https://mcp.ritualdev.in/api/v1/submit \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <OPTIONAL_API_KEY>" \
  -d '{
    "target": "mcpshelf",
    "server": {
      "id": "io.github.example/my-server",
      "name": "My MCP Server",
      "description": "Enterprise database and cache proxy",
      "category": "databases",
      "homepage": "https://example.com",
      "packages": [
        { "registry": "npm", "name": "my-mcp-server", "version": "1.0.0" }
      ],
      "remotes": [
        { "type": "git", "url": "https://github.com/example/my-server" }
      ]
    }
  }'
```

---

## 🛡️ Production Guardrails & Team Compliance (AgentShield + DBShield)

Try the 45-second disaster-prevention demos locally in one command:

```bash
npx @ritualdev-lab/agentshield demo   # Blocks .env exfil & redacts Stripe keys live
npx @ritualdev-lab/dbshield demo      # Blocks DROP TABLE / PII leaks & dispatches Slack [Approve / Reject]
```

Install the **AgentShield** security firewall into Claude Desktop:

```json
{
  "mcpServers": {
    "agentshield": {
      "command": "npx",
      "args": ["-y", "@ritualdev-lab/agentshield"]
    }
  }
}
```

Or install **DBShield** database guardrail into Cursor:

```json
{
  "mcpServers": {
    "dbshield": {
      "command": "npx",
      "args": ["-y", "@ritualdev-lab/dbshield"],
      "env": {
        "DBSHIELD_DIALECT": "sqlite"
      }
    }
  }
}
```

### 🏢 Team Rollout / AI Agent Security & SOC 2 Audit Setup (\$299–\$999/team)

Auditing your company's **Cursor, Claude Code, Copilot, and MCP servers** for **SOC 2, HIPAA, PCI-DSS v4.0, GDPR, or EU AI Act** compliance?

- **Turnkey Team Rollout (\$299–\$999/team):** Org-wide AgentShield + DBShield + MCPShelf Allowlist configuration, Slack/Teams Two-Man SQL Approvals, SIEM streaming, and custom signed **SOC 2 / HIPAA / PCI-DSS / GDPR / EU AI Act PDF evidence packs**.
- 👉 [**Book Team Rollout / SOC 2 Audit Setup (`security@ritualdev.in`)**](mailto:security@ritualdev.in?subject=MCPShelf%20%2B%20AgentShield%20%2B%20DBShield%20Team%20Rollout%20%26%20SOC%202%20Setup) &nbsp;·&nbsp; [**AgentShield Team Plans**](https://ritualdev.in/pricing/) &nbsp;·&nbsp; [**DBShield Enterprise**](https://github.com/RitualDev-Lab/DBShield#-team-rollout--ai-agent-security--soc-2-audit-setup-299999team)

---

## 🌐 Custom Domain & Cloudflare Setup

To route `mcp.ritualdev.in` to MCPShelf on GitHub Pages:
1. Log in to your **Cloudflare Dashboard** and select domain `ritualdev.in`.
2. Go to **DNS** > **Records** > **Add Record**:
   - **Type**: `CNAME`
   - **Name**: `mcp`
   - **Target**: `ritualdev-lab.github.io`
   - **Proxy Status**: *DNS Only (Gray Cloud)* or *Proxied (Orange Cloud)*.
3. If using **Proxied (Orange Cloud)**:
   - Ensure **SSL/TLS Encryption Mode** is set to **Full** or **Full (Strict)** to avoid SSL redirect loops with GitHub Pages.
4. GitHub Pages is already pre-configured with `mcp.ritualdev.in` and SSL certificate approval.

---

## ⚡ GitHub Action (`RitualDev-Lab/MCPShelf`)

Automatically validate `.mcpshelf.yml` and sync your MCP server release metadata with **MCPShelf** from any repository using our reusable GitHub Action.

1. Add a `.mcpshelf.yml` manifest at the root of your repository:

```yaml
id: io.github.example/weather-mcp
title: Weather MCP Server
description: Real-time forecast lookup and severe weather alerts over MCP stdio.
repositoryUrl: https://github.com/example/weather-mcp
category: developer-tools
installCommand: npx -y @example/weather-mcp
transportType: stdio
license: MIT
```

2. Add the workflow to `.github/workflows/mcpshelf-sync.yml`:

```yaml
name: Sync to MCPShelf
on:
  release:
    types: [published]
  push:
    branches: [main]
    paths: ['.mcpshelf.yml']

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: RitualDev-Lab/MCPShelf@v1
        with:
          manifest_path: '.mcpshelf.yml'
          # Optional: PAT with repo scope to open a direct PR (falls back to Edge API / Issue link)
          # github_token: ${{ secrets.MCPSHELF_TOKEN }}
```

| Input / Output | Kind | Default | Description |
| :--- | :---: | :--- | :--- |
| `manifest_path` | Input | `.mcpshelf.yml` | Path to the manifest file in your repository |
| `github_token` | Input | `""` | Optional PAT to open a direct PR on `RitualDev-Lab/MCPShelf` |
| `submission_endpoint` | Input | `https://mcp.ritualdev.in/api/v1/mcpshelf/submit` | Submission API fallback endpoint |
| `dry_run` | Input | `false` | Validate and normalize manifest without network calls |
| `server_id`, `valid`, `sync_mode`, `pr_url`, `issue_url` | Output | — | Server identifier, sync mode, PR URL, and prefilled submission URL |

---

## 🛠️ Local Development & Contributing

### Requirements
- Node.js >= 20.0.0
- npm / pnpm

### Setup
```bash
# Clone the repository
git clone https://github.com/RitualDev-Lab/MCPShelf.git
cd MCPShelf

# Install dependencies
npm install

# Synchronize latest servers from official MCP registry
npm run sync

# Build static site and SEO manifests
npm run build:site
npm run build:seo

# Run automated integrity test suite
npm test

# Preview locally at http://localhost:3000
npm run dev
```

---

## 👥 Team & Contributors

MCPShelf is initiated by the team at [RitualDev Lab](https://github.com/RitualDev-Lab) and expanded by the global open-source community.

### 🛡️ Core Team & Maintainers

<table align="center">
  <tr>
    <td align="center" width="180">
      <a href="https://github.com/divyanshujethi">
        <img src="https://github.com/divyanshujethi.png" width="80" style="border-radius: 50%;" alt="Divyanshu Jethi"/><br />
        <sub><b>Divyanshu Jethi</b></sub>
      </a><br />
      <sub>🚀 Founder & Lead</sub>
    </td>
    <td align="center" width="180">
      <a href="https://github.com/Sakshisharma1616">
        <img src="https://github.com/Sakshisharma1616.png" width="80" style="border-radius: 50%;" alt="Sakshi Sharma"/><br />
        <sub><b>Sakshi Sharma</b></sub>
      </a><br />
      <sub>🎨 Core Maintainer & Product</sub>
    </td>
    <td align="center" width="180">
      <a href="https://github.com/Ritual-Dev-Git">
        <img src="https://github.com/Ritual-Dev-Git.png" width="80" style="border-radius: 50%;" alt="RitualDev"/><br />
        <sub><b>RitualDev</b></sub>
      </a><br />
      <sub>⚙️ Core Maintainer & Infra</sub>
    </td>
    <td align="center" width="180">
      <a href="https://github.com/Divyanshu-hub-dotcom">
        <img src="https://github.com/Divyanshu-hub-dotcom.png" width="80" style="border-radius: 50%;" alt="Divyanshu-hub-dotcom"/><br />
        <sub><b>Divyanshu-hub-dotcom</b></sub>
      </a><br />
      <sub>🛠️ Core Member</sub>
    </td>
    <td align="center" width="180">
      <a href="https://github.com/ayushxx01">
        <img src="https://github.com/ayushxx01.png" width="80" style="border-radius: 50%;" alt="Ayush"/><br />
        <sub><b>Ayush</b></sub>
      </a><br />
      <sub>🛡️ Core Maintainer & Triage</sub>
    </td>
  </tr>
</table>

### 🌟 Community Contributors & Builders

<table align="center">
  <tr>
    <td align="center" width="160">
      <a href="https://github.com/NginxL">
        <img src="https://github.com/NginxL.png" width="70" style="border-radius: 50%;" alt="NginxL"/><br />
        <sub><b>NginxL</b></sub>
      </a><br />
      <sub>🧪 Trust Breakdown Tests (PR #68)</sub>
    </td>
  </tr>
</table>

<div align="center">

<a href="https://github.com/RitualDev-Lab/MCPShelf/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=RitualDev-Lab/MCPShelf" alt="MCPShelf Contributors" width="800" />
</a>

</div>

---

## 💖 Sponsor & Support Open-Source Development

MCPShelf is 100% free and open-source under the Apache-2.0 License. Your sponsorship directly supports nightly MCP registry synchronization, automated security & schema probing, and edge hosting infrastructure.

<div align="center">

[![GitHub Sponsors](https://img.shields.io/badge/GitHub_Sponsors-RitualDev--Lab-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/RitualDev-Lab)
[![Sponsor on Dodo Payments](https://img.shields.io/badge/Sponsor_via_Dodo-Payments-8b5cf6?style=for-the-badge&logo=shield&logoColor=white)](https://checkout.dodopayments.com/buy/pdt_0NpjONGugY5QkrFDUaPva)
[![Interactive Donation Portal](https://img.shields.io/badge/Donation_Portal-Cards%20%7C%20UPI%20%7C%20Apple%20Pay-ff5964?style=for-the-badge&logo=heart&logoColor=white)](https://ritualdev.in/donate)

<br/>

[**❤️ GitHub Sponsors**](https://github.com/sponsors/RitualDev-Lab) &nbsp;•&nbsp; [**⚡ Dodo Payments Checkout**](https://checkout.dodopayments.com/buy/pdt_0NpjONGugY5QkrFDUaPva) &nbsp;•&nbsp; [**🎁 Interactive Donation Portal (USD & INR UPI)**](https://ritualdev.in/donate)

<sub>🔒 *Instant digital sponsorship with global payment methods (GitHub Sponsors, Cards, UPI, Apple Pay) and zero paywalls.*</sub>

</div>

---

## 📜 License & Governance

MCPShelf is open-source software licensed under the [Apache-2.0 License](LICENSE). Maintained by [RitualDev Lab](https://github.com/RitualDev-Lab). See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
