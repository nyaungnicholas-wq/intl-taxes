"""Per-user multi-turn chat history for the Ask page.

Each user owns a list of `conversations`; each conversation is an ordered list of
`messages` (alternating user / assistant turns). Assistant turns store the full
AskResponse JSON so the rich answer UI can be re-rendered exactly when a past
conversation is reopened. Recent turns are also fed back to retrieval + the model
so follow-up questions ("what about Germany?") resolve in context.

Ownership is always enforced by email — a user can only ever see or mutate their
own conversations.
"""
import json
from datetime import datetime, timezone
from .db import connect, connect_rw

# How many prior turns (user + assistant) to feed back as context on a follow-up.
CONTEXT_TURNS = 8
TITLE_MAX = 80


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_schema():
    """Self-healing: create the chat tables if an older DB predates them."""
    con = connect_rw()
    try:
        con.executescript(
            """
            CREATE TABLE IF NOT EXISTS conversations(id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL,
                               title TEXT, created_at TEXT, updated_at TEXT);
            CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL,
                               role TEXT NOT NULL, content TEXT, response_json TEXT, created_at TEXT);
            CREATE INDEX IF NOT EXISTS idx_conversations_email ON conversations(email, updated_at DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
            """
        )
        con.commit()
    finally:
        con.close()


def _title_from(query: str) -> str:
    t = " ".join((query or "").split()).strip()
    return (t[: TITLE_MAX - 1] + "…") if len(t) > TITLE_MAX else (t or "New conversation")


def owns(email: str, conv_id: int) -> bool:
    con = connect()
    try:
        r = con.execute("SELECT email FROM conversations WHERE id=?", (conv_id,)).fetchone()
    finally:
        con.close()
    return bool(r) and r["email"] == (email or "").strip().lower()


def list_conversations(email: str):
    con = connect()
    try:
        rows = con.execute(
            "SELECT id, title, created_at, updated_at FROM conversations WHERE email=? "
            "ORDER BY updated_at DESC, id DESC",
            ((email or "").strip().lower(),),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def get_conversation(email: str, conv_id: int):
    """Full conversation with messages, or None if it doesn't exist / isn't owned."""
    email = (email or "").strip().lower()
    con = connect()
    try:
        c = con.execute(
            "SELECT id, title, created_at, updated_at FROM conversations WHERE id=? AND email=?",
            (conv_id, email),
        ).fetchone()
        if not c:
            return None
        msgs = con.execute(
            "SELECT id, role, content, response_json, created_at FROM messages "
            "WHERE conversation_id=? ORDER BY id",
            (conv_id,),
        ).fetchall()
    finally:
        con.close()
    out = dict(c)
    out["messages"] = [
        {
            "id": m["id"],
            "role": m["role"],
            "content": m["content"],
            "response": json.loads(m["response_json"]) if m["response_json"] else None,
            "created_at": m["created_at"],
        }
        for m in msgs
    ]
    return out


def recent_turns(conv_id: int, limit: int = CONTEXT_TURNS):
    """The last `limit` turns as [{role, content}], oldest-first, for context threading."""
    con = connect()
    try:
        rows = con.execute(
            "SELECT role, content FROM messages WHERE conversation_id=? ORDER BY id DESC LIMIT ?",
            (conv_id, limit),
        ).fetchall()
    finally:
        con.close()
    return [{"role": r["role"], "content": r["content"] or ""} for r in reversed(rows)]


def create_conversation(email: str, title: str) -> int:
    con = connect_rw()
    try:
        cur = con.execute(
            "INSERT INTO conversations(email, title, created_at, updated_at) VALUES(?,?,?,?)",
            ((email or "").strip().lower(), _title_from(title), _now(), _now()),
        )
        con.commit()
        return cur.lastrowid
    finally:
        con.close()


def append_exchange(conv_id: int, query: str, answer: str, response: dict):
    """Persist one user turn + one assistant turn and bump the conversation's updated_at."""
    con = connect_rw()
    try:
        con.execute(
            "INSERT INTO messages(conversation_id, role, content, response_json, created_at) VALUES(?,?,?,?,?)",
            (conv_id, "user", query, None, _now()),
        )
        con.execute(
            "INSERT INTO messages(conversation_id, role, content, response_json, created_at) VALUES(?,?,?,?,?)",
            (conv_id, "assistant", answer, json.dumps(response), _now()),
        )
        con.execute("UPDATE conversations SET updated_at=? WHERE id=?", (_now(), conv_id))
        con.commit()
    finally:
        con.close()


def rename_conversation(email: str, conv_id: int, title: str) -> bool:
    if not owns(email, conv_id):
        return False
    con = connect_rw()
    try:
        con.execute("UPDATE conversations SET title=? WHERE id=?", (_title_from(title), conv_id))
        con.commit()
    finally:
        con.close()
    return True


def delete_conversation(email: str, conv_id: int) -> bool:
    if not owns(email, conv_id):
        return False
    con = connect_rw()
    try:
        con.execute("DELETE FROM messages WHERE conversation_id=?", (conv_id,))
        con.execute("DELETE FROM conversations WHERE id=?", (conv_id,))
        con.commit()
    finally:
        con.close()
    return True
