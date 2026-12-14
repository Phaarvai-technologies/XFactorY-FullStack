"""Server-Timing (14 Dec 2026): every API answer says how long the server worked and how much of
that was the database, e.g.  Server-Timing: db;dur=812;desc="6 queries", app;dur=905
The browser shows it in DevTools (Network > Timing), so a slow page can be told apart from a slow
network without reading the server logs. Requests slower than SLOW_MS are also written to the log
with the time of each query. Only timings are sent: no data, no SQL."""
from __future__ import annotations

import contextvars
import logging
import time

from sqlalchemy import event

log = logging.getLogger("xy.timing")
SLOW_MS = 1500
_current: contextvars.ContextVar[dict | None] = contextvars.ContextVar("xy_timing", default=None)


def install(engine) -> None:
    """Count the time of every query run for the current request."""
    @event.listens_for(engine.sync_engine, "before_cursor_execute")
    def _before(conn, cursor, statement, params, context, executemany):  # noqa: ANN001
        conn.info.setdefault("xy_t0", []).append(time.perf_counter())

    @event.listens_for(engine.sync_engine, "after_cursor_execute")
    def _after(conn, cursor, statement, params, context, executemany):  # noqa: ANN001
        stack = conn.info.get("xy_t0") or []
        if not stack:
            return
        ms = (time.perf_counter() - stack.pop()) * 1000
        current = _current.get()
        if current is not None:
            current["n"] += 1
            current["ms"] += ms
            if len(current["queries"]) < 40:
                current["queries"].append((round(ms), " ".join(statement.split())[:80]))


class ServerTiming:
    """ASGI middleware: adds the Server-Timing header and logs slow requests."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        stats = {"n": 0, "ms": 0.0, "queries": []}
        token = _current.set(stats)
        start = time.perf_counter()

        async def timed_send(message):
            if message["type"] == "http.response.start":
                total = (time.perf_counter() - start) * 1000
                value = f'db;dur={stats["ms"]:.0f};desc="{stats["n"]} queries", app;dur={total:.0f}'
                headers = list(message.get("headers") or [])
                headers += [(b"server-timing", value.encode()), (b"timing-allow-origin", b"*")]
                message = {**message, "headers": headers}
                if total >= SLOW_MS:
                    log.warning("Slow %s %s: %.0f ms, database %.0f ms in %d queries: %s",
                                scope.get("method"), scope.get("path"), total, stats["ms"], stats["n"],
                                "; ".join(f"{ms} ms {q}" for ms, q in stats["queries"]))
            await send(message)

        try:
            await self.app(scope, receive, timed_send)
        finally:
            _current.reset(token)
