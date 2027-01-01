# MCPShelf Community Drop-In Submissions (`data/community/`)

Submit your MCP server in **one tiny PR** by adding a single JSON file here:

`data/community/<your-server-slug>.json`

**Do NOT edit `data/catalog.json` or rebuild the 400+ HTML files under `site/`** — CI automatically validates your JSON drop-in on the pull request, and the release pipeline builds the static directory, trust score, SVG badges, and feeds upon merge!

## Pick a launch command

Copy **one** example into your JSON file. Replace the sample project details,
repository URL and package or image name with your own before submitting.
Keep the command in one string. The [submission schema](../../schemas/community-submission.schema.json)
describes the required fields.

### npm package with `npx`

```json
{
  "id": "io.github.your-org/docs-mcp", "title": "Docs Search",
  "description": "Search project documentation by keyword.", "category": "developer-tools",
  "repositoryUrl": "https://github.com/your-org/docs-mcp", "installCommand": "npx -y @your-org/docs-mcp"
}
```

### Python package with `uvx`

```json
{
  "id": "io.github.your-org/notes-mcp", "title": "Notes Search",
  "description": "Find notes by title or tag.", "category": "productivity",
  "repositoryUrl": "https://github.com/your-org/notes-mcp", "installCommand": "uvx your-org-notes-mcp"
}
```

### Container image with `docker`

Use `-i` to keep standard input open for the MCP client and `--rm` to remove
the container when the session ends.

```json
{
  "id": "io.github.your-org/schema-mcp", "title": "Schema Explorer",
  "description": "List tables and inspect column types.", "category": "databases",
  "repositoryUrl": "https://github.com/your-org/schema-mcp", "installCommand": "docker run --rm -i ghcr.io/your-org/schema-mcp"
}
```

## Supported Categories
`security` · `databases` · `developer-tools` · `ai-agents` · `cloud-infra` · `productivity` · `web-automation` · `monetization`
