# mcpshelf ⚡

> **Open-source Model Context Protocol (MCP) registry client, CLI, and 5-factor security auditor for 400+ verified MCP servers (`py.typed`).**

[![PyPI version](https://img.shields.io/pypi/v/mcpshelf.svg?style=flat-square&color=3775A9)](https://pypi.org/project/mcpshelf/)
[![Python Versions](https://img.shields.io/pypi/pyversions/mcpshelf.svg?style=flat-square)](https://pypi.org/project/mcpshelf/)
[![Typed](https://img.shields.io/badge/Typing-py.typed-blue?style=flat-square)](https://typing.python.org/)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg?style=flat-square)](https://github.com/RitualDev-Lab/MCPShelf/blob/main/LICENSE)

<p align="center">
  <img src="https://raw.githubusercontent.com/RitualDev-Lab/MCPShelf/main/assets/demo.gif" alt="MCPShelf Live Terminal Demo" width="820" />
</p>

## Quickstart

```bash
pip install mcpshelf

# Search verified MCP servers or run stdio MCP discovery server
mcpshelf search postgres
mcpshelf audit io.github.RitualDev-Lab/agentshield
mcpshelf-mcp
```

Or zero-install with `uv`:

```bash
uvx mcpshelf search secret
```

```python
from mcpshelf import search_servers

results = search_servers("postgres")
filtered = search_servers("postgres", category="databases", min_trust=8.0)
print(filtered)
```

## Features

- **400+ Audited MCP Servers**: Instant fuzzy search synced nightly from `registry.modelcontextprotocol.io` and `mcp.ritualdev.in`.
- **5-Factor Trust Score Audit**: Checks provenance, packaging hygiene, permission sandboxing (`shell_execution`, `fs_write`, `credential_access`), docs, and AST scan results.
- **Built-In Stdio MCP Server (`mcpshelf-mcp`)**: Plug directly into Claude Desktop, Cursor, Windsurf, Zed, and VS Code.
- **PEP 561 Typed SDK (`py.typed`)**: Ships full type markers for static verification in `mypy` and `pyright`.

## Configuration

Connect `mcpshelf-mcp` in Cursor (`.cursor/mcp.json`) or Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "mcpshelf": {
      "command": "uvx",
      "args": ["--from", "mcpshelf", "mcpshelf-mcp"]
    }
  }
}
```

## Comparison with Alternatives

| Capability | `mcpshelf` | Manual GitHub Awesome Lists | Unaudited Raw Registries |
| :--- | :---: | :---: | :---: |
| **5-Factor Security Trust Score** | ✅ `1.5–10.0` graded | ❌ None | ❌ None |
| **Permission Flag Visibility** | ✅ `shell_execution`, `credential_access` | ❌ None | ❌ None |
| **Local Stdio MCP Server (`mcpshelf-mcp`)** | ✅ Built-in | ❌ Markdown only | ⚠️ Web only |

## Official Links

- **Live Registry:** [https://mcp.ritualdev.in](https://mcp.ritualdev.in)
- **GitHub Repository:** [https://github.com/RitualDev-Lab/MCPShelf](https://github.com/RitualDev-Lab/MCPShelf)
- **Issues:** [https://github.com/RitualDev-Lab/MCPShelf/issues](https://github.com/RitualDev-Lab/MCPShelf/issues)
- **Official MCP Registry ID:** `mcp-name: io.github.RitualDev-Lab/mcpshelf`
