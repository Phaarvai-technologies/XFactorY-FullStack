"""Speed (14 Dec 2026): PostgreSQL JIT is off on the app's connections (it added ~1.9 s of
compiling to every admin list query), and stays off after a connection goes back to the pool."""
import pytest
from sqlalchemy import text

from test_e2e_local import DB

pytestmark = pytest.mark.skipif(not DB, reason="E2E_DATABASE_URL not set")


async def test_jit_is_off_on_every_pooled_connection():
    from app.core.database import SessionFactory, engine
    try:
        for _ in range(3):   # the first use, then the same connections again from the pool
            async with SessionFactory() as session:
                assert await session.scalar(text("SHOW jit")) == "off"
    finally:
        await engine.dispose()   # this test's event loop ends: later tests open fresh connections
