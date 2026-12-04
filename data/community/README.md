# MCPShelf Community Drop-In Submissions (`data/community/`)

Submit your MCP server in **one tiny PR** by adding a single JSON file here:

`data/community/<your-server-slug>.json`

**Do NOT edit `data/catalog.json` or rebuild the 400+ HTML files under `site/`** — CI automatically validates your JSON drop-in on the pull request, and the release pipeline builds the static directory, trust score, SVG badges, and feeds upon merge!

## Minimal 6-Line Example

```json
{
  "id": "io.github.your-org/your-mcp-server",
  "title": "Your MCP Server",
  "description": "Concise summary of what your MCP server does and the tools it exposes.",
  "repositoryUrl": "https://github.com/your-org/your-mcp-server",
  "category": "developer-tools",
  "installCommand": "npx -y @your-org/your-mcp-server"
}
```

### Supported Categories
`security` · `databases` · `developer-tools` · `ai-agents` · `cloud-infra` · `productivity` · `web-automation` · `monetization`
