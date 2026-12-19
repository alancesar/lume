import asyncio

import pytest

from smarthouse.events import Event, EventBus, event_stream, format_sse

pytestmark = pytest.mark.anyio


def ev(name: str = "lamp.updated", **data: object) -> Event:
    return Event(name, dict(data))


def test_format_sse_is_standard_one_line_json() -> None:
    assert format_sse(ev("lamp.online", id="a", online=False)) == (
        'event: lamp.online\ndata: {"id":"a","online":false}\n\n'
    )


async def test_publish_reaches_every_subscriber_in_order() -> None:
    bus = EventBus()
    first, second = bus.subscribe(), bus.subscribe()
    bus.publish(ev(n=1))
    bus.publish(ev(n=2))
    for sub in (first, second):
        assert (await sub.get()) == ev(n=1)
        assert (await sub.get()) == ev(n=2)


async def test_unsubscribe_stops_delivery_and_is_idempotent() -> None:
    bus = EventBus()
    sub = bus.subscribe()
    assert bus.subscriber_count == 1
    bus.unsubscribe(sub)
    bus.unsubscribe(sub)
    assert bus.subscriber_count == 0
    bus.publish(ev())
    assert sub.pending == 0


async def test_slow_client_is_resynced_and_dropped_without_affecting_others() -> None:
    bus = EventBus(max_queue=3)
    slow, fast = bus.subscribe(), bus.subscribe()
    for n in range(5):
        bus.publish(ev(n=n))  # never blocks, even though `slow` never reads
        assert (await fast.get()) == ev(n=n)
    # slow overflowed on the 4th event: backlog replaced by one resync, then end
    assert (await slow.get()) == Event("resync", {})
    assert (await slow.get()) is None
    assert bus.subscriber_count == 1  # the slow one was removed
    bus.publish(ev(n=99))
    assert (await fast.get()) == ev(n=99)
    assert slow.pending == 0


async def test_close_ends_every_stream_and_rejects_new_ones() -> None:
    bus = EventBus()
    sub = bus.subscribe()
    bus.publish(ev(n=1))
    bus.close()
    assert (await sub.get()) == ev(n=1)
    assert (await sub.get()) is None
    assert bus.subscriber_count == 0
    late = bus.subscribe()
    assert (await late.get()) is None


async def test_publish_threadsafe_from_another_thread() -> None:
    bus = EventBus()
    sub = bus.subscribe()
    await asyncio.to_thread(bus.publish_threadsafe, ev(n=1))
    assert (await asyncio.wait_for(sub.get(), 1)) == ev(n=1)


async def test_publish_threadsafe_without_any_subscriber_is_a_noop() -> None:
    EventBus().publish_threadsafe(ev())


async def test_stream_opens_with_retry_and_connected_comment() -> None:
    bus = EventBus()
    stream = event_stream(bus, keepalive=60)
    assert await anext(stream) == "retry: 3000\n\n: connected\n\n"
    await stream.aclose()


async def test_stream_forwards_events_and_ends_on_close() -> None:
    bus = EventBus()
    stream = event_stream(bus, keepalive=60)
    await anext(stream)
    bus.publish(ev("lamp.online", id="a", online=True))
    assert await anext(stream) == 'event: lamp.online\ndata: {"id":"a","online":true}\n\n'
    bus.close()
    with pytest.raises(StopAsyncIteration):
        await anext(stream)


async def test_stream_sends_keepalive_comments_when_idle() -> None:
    bus = EventBus()
    stream = event_stream(bus, keepalive=0.01)
    await anext(stream)
    assert await anext(stream) == ": keep-alive\n\n"
    await stream.aclose()


async def test_stream_unsubscribes_when_the_client_goes_away() -> None:
    bus = EventBus()
    stream = event_stream(bus, keepalive=60)
    await anext(stream)
    assert bus.subscriber_count == 1
    await stream.aclose()
    assert bus.subscriber_count == 0


async def test_stream_unsubscribes_when_cancelled_while_waiting() -> None:
    bus = EventBus()
    stream = event_stream(bus, keepalive=60)
    await anext(stream)
    task = asyncio.ensure_future(anext(stream))
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert bus.subscriber_count == 0
