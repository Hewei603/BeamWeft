"""In-process execution handles and a bounded progress stream for workbench jobs."""
import asyncio
from collections import deque
from threading import Condition, Event, Lock, Thread

_registry = {}
_lock = Lock()
# Each accepted update can invalidate at most one in-flight model request.
MAX_STEERING = 8


class RunProgress:
    def __init__(self, lease):
        self.lease = lease
        self.stopped = Event()
        self.changed = Condition()
        self.sequence = 0
        self.history = deque(maxlen=128)
        self.active = None
        self.client = None
        self.closed = False
        # Separate the decision gate from SSE and cancellation. Only the POST
        # handler holds it across an insert. The worker never waits on a model,
        # a tool or a database transaction with the gate held.
        self.steering_gate = Lock()
        self.steering = []
        self.sealed = False

    def updates_since(self, cursor):
        with self.steering_gate:
            return self.steering[cursor:]

    def claim_decision(self, cursor, *, final):
        """Linearization point for starting a tool or accepting the final reply."""
        with self.steering_gate:
            if len(self.steering) != cursor:
                return False
            self.sealed = final
            return True

    def seal(self, value=True):
        with self.steering_gate:
            self.sealed = value

    def send(self, kind, **data):
        with self.changed:
            if self.closed:
                return
            self.closed = kind == "done"
            self.sequence += 1
            self.history.append((self.sequence, {"type": kind, **data}))
            self.changed.notify_all()

    def after(self, cursor):
        with self.changed:
            self.changed.wait_for(lambda: self.sequence > cursor or self.closed, timeout=12)
            return [item for item in self.history if item[0] > cursor]

    async def watch(self, awaitable):
        task = asyncio.ensure_future(awaitable)
        with self.changed:
            self.active = task
            if self.stopped.is_set():
                task.cancel()
        try:
            return await task
        except asyncio.CancelledError:
            if not self.stopped.is_set():
                raise
            raise RuntimeError("任务已停止") from None
        finally:
            with self.changed:
                self.active = None

    def bind_client(self, client):
        if not callable(getattr(client, "close", None)):
            return
        with self.changed:
            if not self.stopped.is_set():
                self.client = client
                return
        Thread(target=client.close, daemon=True).start()

    def stop(self):
        self.stopped.set()
        with self.changed:
            if self.active is not None and not self.active.done():
                self.active.get_loop().call_soon_threadsafe(self.active.cancel)
            client, self.client = self.client, None
        self.lease.close()
        self.send("done", status="cancelled")
        if client is not None:
            Thread(target=client.close, daemon=True).start()


def register(task_id, lease):
    with _lock:
        _registry[task_id] = RunProgress(lease)


def current(task_id):
    with _lock:
        return _registry.get(task_id)


def finish(task_id):
    with _lock:
        progress = _registry.pop(task_id, None)
    if progress:
        progress.send("done")
