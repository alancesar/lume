"""In-process event bus and Server-Sent Events wire format (ADR-03, PRD 01 section 6).

Each connected SSE client owns one bounded `asyncio.Queue` (a `Subscription`).
`publish` only ever calls `put_nowait`, so a slow or stuck client can never
block the store, a command or another client.

Overflow policy: when a client's queue is full the client is dropped, not the
event. Its backlog is discarded and replaced by a single ``resync`` event
followed by the end of its stream, and it is removed from the bus. The browser
reconnects on its own (``retry:``) and must refetch ``GET /api/state`` on every
(re)connect; that is the only recovery path, there is no ``Last-Event-ID``
replay and no persistence of missed events.

Threading: `publish` and `subscribe` must run on the event loop (the state store
calls its listeners there). Code running in a worker thread (sync routes) must use
`publish_threadsafe`, which hops onto the loop that served the first subscriber.

Shutdown: `close()` ends every open stream (and any later `subscribe`), which the
app calls from its lifespan so SSE connections do not outlive the app. `__main__` also passes
`timeout_graceful_shutdown` to uvicorn, which otherwise waits for open SSE
connections before running the lifespan shutdown.
"""

import asyncio
import json
import logging
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

RETRY_MS = 3000
DEFAULT_MAX_QUEUE = 64
DEFAULT_KEEPALIVE_SECONDS = 15.0


@dataclass(frozen=True)
class Event:
    """A named event with a JSON-serializable payload."""

    name: str
    data: dict[str, Any] = field(default_factory=dict)


RESYNC = Event("resync", {})


class Subscription:
    """One client's queue. `get()` returns ``None`` once the stream is over."""

    def __init__(self, max_queue: int) -> None:
        self._queue: asyncio.Queue[Event | None] = asyncio.Queue(maxsize=max_queue)

    @property
    def pending(self) -> int:
        return self._queue.qsize()

    async def get(self) -> Event | None:
        return await self._queue.get()

    def _offer(self, event: Event) -> bool:
        """Queue `event`; False when the queue is full (nothing is queued)."""
        try:
            self._queue.put_nowait(event)
        except asyncio.QueueFull:
            return False
        return True

    def _end(self, last: Event | None = None) -> None:
        """Discard the backlog if there is no room, then queue `last` and the end marker."""
        needed = 2 if last else 1
        if self._queue.maxsize - self._queue.qsize() < needed:
            while not self._queue.empty():
                self._queue.get_nowait()
        if last:
            self._queue.put_nowait(last)
        self._queue.put_nowait(None)


class EventBus:
    def __init__(self, max_queue: int = DEFAULT_MAX_QUEUE) -> None:
        if max_queue < 2:
            raise ValueError("max_queue must be at least 2 (resync + end marker)")
        self._max_queue = max_queue
        self._subscribers: list[Subscription] = []
        self._closed = False
        self._loop: asyncio.AbstractEventLoop | None = None

    @property
    def subscriber_count(self) -> int:
        return len(self._subscribers)

    def subscribe(self) -> Subscription:
        """Register a client (on the event loop). After `close()` it is already ended."""
        self._loop = asyncio.get_running_loop()
        sub = Subscription(self._max_queue)
        if self._closed:
            sub._end()
        else:
            self._subscribers.append(sub)
            logger.debug("SSE client connected (%d active)", len(self._subscribers))
        return sub

    def unsubscribe(self, sub: Subscription) -> None:
        if sub in self._subscribers:
            self._subscribers.remove(sub)
            logger.debug("SSE client disconnected (%d active)", len(self._subscribers))

    def publish(self, event: Event) -> None:
        """Queue `event` for every client without ever waiting (event loop only)."""
        for sub in list(self._subscribers):
            if not sub._offer(event):
                logger.warning("SSE client too slow; dropping it with a resync")
                self.unsubscribe(sub)
                sub._end(RESYNC)

    def publish_threadsafe(self, event: Event) -> None:
        """`publish` from any thread. A no-op when nobody ever subscribed."""
        loop = self._loop
        if loop is None:
            return
        try:
            loop.call_soon_threadsafe(self.publish, event)
        except RuntimeError:  # loop already closed
            logger.debug("event loop closed; dropping %s", event.name)

    def close(self) -> None:
        """End every open stream and refuse new ones (app shutdown)."""
        self._closed = True
        for sub in self._subscribers:
            sub._end()
        self._subscribers.clear()


def format_sse(event: Event) -> str:
    """``event:`` line, one-line JSON ``data:`` line, blank line."""
    data = json.dumps(event.data, separators=(",", ":"), ensure_ascii=False)
    return f"event: {event.name}\ndata: {data}\n\n"


async def event_stream(bus: EventBus, keepalive: float) -> AsyncGenerator[str, None]:
    """SSE body: ``retry:`` hint, a ``: connected`` comment, events, idle keep-alives.

    Ends when the bus closes or the client is dropped for being slow. The
    subscription is released in ``finally`` whether the stream ends, the client
    disconnects (cancellation) or the generator is closed.
    """
    sub = bus.subscribe()
    try:
        yield f"retry: {RETRY_MS}\n\n: connected\n\n"
        while True:
            try:
                event = await asyncio.wait_for(sub.get(), keepalive)
            except TimeoutError:
                yield ": keep-alive\n\n"
                continue
            if event is None:
                return
            yield format_sse(event)
    finally:
        bus.unsubscribe(sub)
