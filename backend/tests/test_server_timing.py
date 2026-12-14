"""Server-Timing header (14 Dec 2026): each answer says the server time and the database time."""
import re

import pytest

from test_e2e_local import DB, client  # noqa: F401

pytestmark = pytest.mark.skipif(not DB, reason="E2E_DATABASE_URL not set")


async def test_answers_carry_server_timing(client):  # noqa: F811
    r = await client.get("/identity/me")
    header = r.headers.get("server-timing", "")
    m = re.search(r'db;dur=(\d+);desc="(\d+) queries", app;dur=(\d+)', header)
    assert m, header
    assert int(m.group(2)) >= 1                       # the queries of this request were counted
    assert int(m.group(1)) <= int(m.group(3))         # database time is part of the server time
