"""Tiny in-memory rate limiter (sliding window). Sufficient for this single-process
internal app; swap for Redis/slowapi if ever multi-worker or deployed."""
import time
import threading

_hits: dict[str, list[float]] = {}
_lock = threading.Lock()

# Memory bound: without eviction, every distinct key (IP/email) ever seen stays in the
# dict forever, so an IP-rotating scan could grow it without limit. Above this many keys
# we drop any key idle longer than _EVICT_IDLE_S (well past every window in use), so
# only genuinely-active limiters are retained.
_MAX_KEYS = 10_000
_EVICT_IDLE_S = 3600.0


def allow(key: str, limit: int, window_s: float) -> bool:
    """Return True if `key` is under `limit` events in the last `window_s` seconds."""
    now = time.time()
    with _lock:
        q = [t for t in _hits.get(key, []) if t > now - window_s]
        if len(q) >= limit:
            _hits[key] = q
            return False
        q.append(now)
        _hits[key] = q
        if len(_hits) > _MAX_KEYS:
            for k in [k for k, ts in _hits.items() if not ts or ts[-1] < now - _EVICT_IDLE_S]:
                del _hits[k]
        return True
