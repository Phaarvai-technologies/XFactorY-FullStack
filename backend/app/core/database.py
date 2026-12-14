from collections.abc import AsyncIterator

from sqlalchemy import event
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import get_settings


settings = get_settings()

engine = create_async_engine(
    settings.database_url,
    # No extra "is the connection alive?" query before every request (one round trip saved);
    # connections are replaced every few minutes instead. See DB_POOL_* in config.py.
    pool_pre_ping=settings.db_pool_pre_ping,
    pool_recycle=settings.db_pool_recycle_seconds,
)



# Speed (14 Dec 2026): PostgreSQL's JIT compiler is switched off for this app's connections.
# The admin views (admin_manufacturer_overview over ~22,000 companies) have a high estimated cost,
# so Postgres compiled every such query with JIT first: about 1.9 s of compiling for a query that
# runs in about 30 ms without it. That was most of the time of Overview, Manufacturers, Review,
# Users and Analytics. DB_JIT=on turns it back on.
if not settings.db_jit:
    @event.listens_for(engine.sync_engine, "connect")
    def _no_jit(dbapi_connection, _record) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("SET jit = off")
        finally:
            cursor.close()
        # SET belongs to the transaction the driver opened for it: commit, or the pool's
        # rollback when the connection is first returned would undo it.
        dbapi_connection.commit()


SessionFactory = async_sessionmaker(
    engine,
    expire_on_commit=False,
)


async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionFactory() as session:
        yield session