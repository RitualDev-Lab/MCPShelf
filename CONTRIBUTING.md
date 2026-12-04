# Contributing to MCPShelf ⚡

Thank you for helping make **MCPShelf** the clearest, safest open-source Model Context Protocol (MCP) registry!
Every accepted contribution publishes across **[mcp.ritualdev.in](https://mcp.ritualdev.in)**, the public JSON API (`v1/servers.json`), the terminal CLI (`npx @ritualdev-lab/mcpshelf search`), and the MCP server (`npx @ritualdev-lab/mcpshelf mcp`).

---

## 💡 Two 30-Second Ways to Submit an MCP Server

### Option A: No-Code GitHub Issue Form (Zero Git Needed)
1. Open **[Submit an MCP Server](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=mcp_server_submission.yml)** (or use [mcp.ritualdev.in/submit.html](https://mcp.ritualdev.in/submit.html)).
2. Paste your identifier, title, description, repo URL, category, and optional `npx`/`uvx` command (`server.json` is **optional**).
3. Our automated GitHub Actions bot scans capabilities & opens a PR with you credited as Co-Author.

### Option B: Direct 5-Line JSON Pull Request (No `catalog.json` Edits Needed!)
You do **not** have to edit the large compiled `data/catalog.json` or regenerate 400+ HTML files in `site/`. Just add one tiny JSON file inside **`data/community/<your-server-slug>.json`**:

```json
{
  "id": "io.github.your-org/your-mcp-server",
  "title": "Your MCP Server",
  "description": "Concise 1-2 sentence explanation of what your MCP server does and its tools.",
  "repositoryUrl": "https://github.com/your-org/your-mcp-server",
  "category": "developer-tools",
  "installCommand": "npx -y @your-org/your-mcp-server"
}
```

> **Wait — why no `site/` changes in PRs?**  
> PR CI (`validate-submission.yml`) validates your `data/community/<slug>.json` against `schemas/community-submission.schema.json` and runs introspection checks automatically. After merge, GitHub Pages rebuilds all HTML pages, SVG Trust badges, RSS/JSON feeds, and sitemaps cleanly.

---

## 🛠️ Good First Issues & Code Contributions

Want to contribute features, client config snippets (Goose, Cline, Windsurf, Zed, VS Code), accessibility fixes, or security rubric audits?

- 🌱 Browse starter tasks: **[Good First Issues](https://github.com/RitualDev-Lab/MCPShelf/labels/good%20first%20issue)**
- 🤝 Propose a task: **[Open Good First Issue Form](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=04_good_first_issue.yml)**
- 🏷️ Claim / improve a server listing: **[Claim or Update Server](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=02_claim_or_update_server.yml)**
- 🔗 Report a dead repo / security flag: **[Report Broken Server](https://github.com/RitualDev-Lab/MCPShelf/issues/new?template=03_report_broken_server.yml)**

### Local Verification Commands
```bash
git clone https://github.com/<your-username>/MCPShelf.git
cd MCPShelf
npm ci

# Run version sync check + full unit & integration test suite
npm test

# Validate PR submission changes against schemas/
npx tsx scripts/validate-and-introspect-pr.ts --file data/community/your-server.json
```

---

## 🛡️ Quality & Security Standards
- Open, verifiable source repository (`https://github.com/...` or `https://gitlab.com/...`) or clearly documented official endpoint.
- Accurate descriptions — no misleading paywall/spam text or hidden credential exfiltration.
- All automated security & schema tests (`npm test`) must pass.
