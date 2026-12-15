"""Search and filtering helpers for the MCPShelf Python SDK."""

from __future__ import annotations

import math
from typing import Any, Iterable

from mcpshelf.cli import get_servers


def _filter_by_category(
    servers: Iterable[dict[str, Any]],
    category: str | None,
) -> list[dict[str, Any]]:
    """Return servers matching ``category`` (case-insensitive, whitespace-trimmed).

    If ``category`` is ``None`` or empty/whitespace-only, all servers are returned.
    """
    if category is None:
        return list(servers)
    if not isinstance(category, str):
        raise TypeError("category must be a string")

    normalized = category.strip().lower()
    if not normalized:
        return list(servers)

    return [
        server
        for server in servers
        if isinstance(server.get("category"), str)
        and server["category"].strip().lower() == normalized
    ]


def _filter_by_min_trust(
    servers: Iterable[dict[str, Any]],
    min_trust: float | int | None,
) -> list[dict[str, Any]]:
    """Return servers with a numeric ``trustScore >= min_trust`` on the 0-10 scale.

    Servers with missing, null, boolean, or non-finite trust scores are excluded
    when ``min_trust`` is provided.
    """
    if min_trust is None:
        return list(servers)
    if isinstance(min_trust, bool) or not isinstance(min_trust, (int, float)):
        raise TypeError("min_trust must be a number between 0 and 10")
    if math.isnan(min_trust) or math.isinf(min_trust):
        raise ValueError("min_trust must be a finite number between 0 and 10")
    if min_trust < 0 or min_trust > 10:
        raise ValueError("min_trust must be between 0 and 10")

    results: list[dict[str, Any]] = []
    for server in servers:
        score = server.get("trustScore")
        if isinstance(score, bool) or not isinstance(score, (int, float)):
            continue
        if math.isnan(score) or math.isinf(score):
            continue
        if score >= min_trust:
            results.append(server)
    return results


def search_servers(
    query: str = "",
    category: str | None = None,
    min_trust: float | int | None = None,
    limit: int | None = None,
) -> list[dict[str, Any]]:
    """Search MCP servers by keyword with optional category and minimum trust filters.

    Args:
        query: Case-insensitive substring matched against server ``id``, ``title``,
            and ``description``. Empty string matches all servers.
        category: Optional category name (case-insensitive).
        min_trust: Optional minimum ``trustScore`` threshold (0 to 10 inclusive).
        limit: Optional maximum number of results to return.

    Returns:
        List of matching server dictionaries without mutating the source records.
    """
    if not isinstance(query, str):
        raise TypeError("query must be a string")
    if limit is not None and (
        isinstance(limit, bool) or not isinstance(limit, int) or limit < 0
    ):
        raise ValueError("limit must be a non-negative integer")

    q = query.lower().strip()
    servers = get_servers()

    if q:
        matches = [
            s
            for s in servers
            if q in str(s.get("id", "")).lower()
            or q in str(s.get("title", "")).lower()
            or q in str(s.get("description", "")).lower()
        ]
    else:
        matches = list(servers)

    matches = _filter_by_category(matches, category)
    matches = _filter_by_min_trust(matches, min_trust)

    if limit is not None:
        return matches[:limit]
    return matches
