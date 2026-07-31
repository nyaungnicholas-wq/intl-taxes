"""Per-request LLM context, carried in a contextvar.

The request middleware (wired in main.py) resolves the signed-in user's active
BYOK provider/key/model once per request and stashes it here via `set_ctx`, so
downstream LLM calls (llm.complete / llm.answer / llm.explain) can pick it up
without threading the key through every function. Always `clear()` at the end of
the request so a key never leaks into an unrelated request on a reused worker.

ctx shape: {"provider": str, "key": str, "model": str}  — or None when the user
has no usable key configured.
"""
import contextvars

# default=None so an unset context (e.g. background task, startup) reads cleanly.
_ctx = contextvars.ContextVar("llm_ctx", default=None)


def set_ctx(ctx):
    """Store the per-request LLM context (a dict {provider,key,model}) or None."""
    _ctx.set(ctx)


def get_ctx():
    """Return the current request's LLM context, or None if unset/cleared."""
    return _ctx.get()


def clear():
    """Drop the context — MUST be called when the request finishes so the key
    does not bleed into the next request handled by the same worker."""
    _ctx.set(None)
