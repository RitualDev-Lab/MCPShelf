import copy
import unittest
from unittest.mock import patch

from mcpshelf import search_servers
from mcpshelf.search import _filter_by_category, _filter_by_min_trust


SAMPLE_SERVERS = [
    {
        "id": "io.github.example/postgres-mcp",
        "title": "Postgres MCP",
        "description": "Query PostgreSQL databases safely.",
        "category": "databases",
        "trustScore": 9.2,
    },
    {
        "id": "io.github.example/sqlite-mcp",
        "title": "SQLite MCP",
        "description": "Lightweight SQLite database server.",
        "category": "databases",
        "trustScore": 8.0,
    },
    {
        "id": "io.github.example/mysql-mcp",
        "title": "MySQL MCP",
        "description": "MySQL database connector.",
        "category": "databases",
        "trustScore": 6.5,
    },
    {
        "id": "io.github.example/vault-mcp",
        "title": "Vault Secrets",
        "description": "Manage secrets and postgres credentials.",
        "category": "security",
        "trustScore": 9.5,
    },
    {
        "id": "io.github.example/no-category",
        "title": "No Category Server",
        "description": "Missing category metadata.",
        "trustScore": 9.0,
    },
    {
        "id": "io.github.example/null-trust",
        "title": "Null Trust Server",
        "description": "Database server with null trustScore.",
        "category": "databases",
        "trustScore": None,
    },
    {
        "id": "io.github.example/missing-trust",
        "title": "Missing Trust Server",
        "description": "Database server without trustScore.",
        "category": "databases",
    },
    {
        "id": "io.github.example/bad-trust",
        "title": "Malformed Trust Server",
        "description": "Database server with string trustScore.",
        "category": "databases",
        "trustScore": "9.9",
    },
]


class TestCategoryFilter(unittest.TestCase):
    def test_exact_and_case_insensitive_match(self):
        res = _filter_by_category(SAMPLE_SERVERS, "databases")
        self.assertEqual(
            [s["id"] for s in res],
            [
                "io.github.example/postgres-mcp",
                "io.github.example/sqlite-mcp",
                "io.github.example/mysql-mcp",
                "io.github.example/null-trust",
                "io.github.example/missing-trust",
                "io.github.example/bad-trust",
            ],
        )
        res_upper = _filter_by_category(SAMPLE_SERVERS, "  DATABASES  ")
        self.assertEqual(res, res_upper)

    def test_none_or_blank_returns_all(self):
        self.assertEqual(len(_filter_by_category(SAMPLE_SERVERS, None)), len(SAMPLE_SERVERS))
        self.assertEqual(len(_filter_by_category(SAMPLE_SERVERS, "")), len(SAMPLE_SERVERS))
        self.assertEqual(len(_filter_by_category(SAMPLE_SERVERS, "   ")), len(SAMPLE_SERVERS))

    def test_unknown_category_and_empty_input(self):
        self.assertEqual(_filter_by_category(SAMPLE_SERVERS, "nonexistent"), [])
        self.assertEqual(_filter_by_category([], "databases"), [])

    def test_invalid_category_type_raises(self):
        with self.assertRaises(TypeError):
            _filter_by_category(SAMPLE_SERVERS, 123)  # type: ignore[arg-type]

    def test_does_not_mutate_input(self):
        snapshot = copy.deepcopy(SAMPLE_SERVERS)
        _filter_by_category(SAMPLE_SERVERS, "security")
        self.assertEqual(SAMPLE_SERVERS, snapshot)


class TestMinTrustFilter(unittest.TestCase):
    def test_threshold_inclusion_and_exact_equality(self):
        res = _filter_by_min_trust(SAMPLE_SERVERS, 8.0)
        ids = [s["id"] for s in res]
        self.assertIn("io.github.example/postgres-mcp", ids)
        self.assertIn("io.github.example/sqlite-mcp", ids)
        self.assertIn("io.github.example/vault-mcp", ids)
        self.assertNotIn("io.github.example/mysql-mcp", ids)

    def test_excludes_missing_null_and_malformed_scores(self):
        res = _filter_by_min_trust(SAMPLE_SERVERS, 0)
        ids = [s["id"] for s in res]
        self.assertNotIn("io.github.example/null-trust", ids)
        self.assertNotIn("io.github.example/missing-trust", ids)
        self.assertNotIn("io.github.example/bad-trust", ids)

    def test_none_returns_all(self):
        self.assertEqual(len(_filter_by_min_trust(SAMPLE_SERVERS, None)), len(SAMPLE_SERVERS))

    def test_boundary_values_and_validation(self):
        self.assertEqual(_filter_by_min_trust(SAMPLE_SERVERS, 10), [])
        self.assertEqual(_filter_by_min_trust([], 5.0), [])

        for bad_val in (-0.1, 10.1, float("nan"), float("inf"), float("-inf")):
            with self.assertRaises(ValueError):
                _filter_by_min_trust(SAMPLE_SERVERS, bad_val)

        for bad_type in (True, False, "8.0"):
            with self.assertRaises(TypeError):
                _filter_by_min_trust(SAMPLE_SERVERS, bad_type)  # type: ignore[arg-type]

    def test_does_not_mutate_input(self):
        snapshot = copy.deepcopy(SAMPLE_SERVERS)
        _filter_by_min_trust(SAMPLE_SERVERS, 9.0)
        self.assertEqual(SAMPLE_SERVERS, snapshot)


class TestSearchServers(unittest.TestCase):
    @patch("mcpshelf.search.get_servers", return_value=SAMPLE_SERVERS)
    def test_query_only_backward_compatible(self, _mock_get):
        res = search_servers("postgres")
        self.assertEqual(
            [s["id"] for s in res],
            ["io.github.example/postgres-mcp", "io.github.example/vault-mcp"],
        )

    @patch("mcpshelf.search.get_servers", return_value=SAMPLE_SERVERS)
    def test_combined_category_and_min_trust(self, _mock_get):
        res = search_servers("postgres", category="databases", min_trust=8.0)
        self.assertEqual([s["id"] for s in res], ["io.github.example/postgres-mcp"])

        # Positional arguments also work
        res_pos = search_servers("", "databases", 8.0)
        self.assertEqual(
            [s["id"] for s in res_pos],
            ["io.github.example/postgres-mcp", "io.github.example/sqlite-mcp"],
        )

    @patch("mcpshelf.search.get_servers", return_value=SAMPLE_SERVERS)
    def test_limit_and_invalid_inputs(self, _mock_get):
        res = search_servers("", category="databases", limit=1)
        self.assertEqual(len(res), 1)
        self.assertEqual(res[0]["id"], "io.github.example/postgres-mcp")

        with self.assertRaises(ValueError):
            search_servers("", limit=-1)
        with self.assertRaises(TypeError):
            search_servers(123)  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
