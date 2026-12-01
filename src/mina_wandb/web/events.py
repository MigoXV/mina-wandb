"""Process-local notifications for committed changes to the live workspace."""

import asyncio
import json
from threading import Lock

from fastapi.responses import StreamingResponse


SYNC = 'event: sync\nretry: 1500\ndata: {}\n\n'


class WorkspaceEvents:
    def __init__(self):
        self._lock = Lock()
        self._subscribers = {}

    @staticmethod
    def _offer(queue, message):
        if queue.full():
            while not queue.empty():
                queue.get_nowait()
            message = SYNC
        queue.put_nowait(message)

    def publish(self, event, data):
        with self._lock:
            subscribers = tuple(self._subscribers.items())
        if not subscribers:
            return
        message = f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"
        for queue, loop in subscribers:
            try:
                loop.call_soon_threadsafe(self._offer, queue, message)
            except RuntimeError:
                # The event loop can close after its subscribers were copied.
                continue

    async def stream(self):
        queue = asyncio.Queue(maxsize=64)
        with self._lock:
            self._subscribers[queue] = asyncio.get_running_loop()
        try:
            yield SYNC
            while True:
                try:
                    message = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    message = ": heartbeat\n\n"
                yield message
        finally:
            with self._lock:
                self._subscribers.pop(queue, None)

    def response(self):
        return StreamingResponse(self.stream(), media_type="text/event-stream", headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        })
