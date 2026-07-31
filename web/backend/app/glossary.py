"""Parse GLOSSARY.md → terms + aliases + definitions for hover-to-define."""
import os
import re
import functools

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
# Resolve across layouts: repo checkout (ROOT/GLOSSARY.md) for local dev, and the
# Docker image where the app lives at /app/app and the file is copied to /app/GLOSSARY.md.
_CANDIDATES = [os.path.join(ROOT, "GLOSSARY.md"), "/app/GLOSSARY.md"]
_LINE = re.compile(r"^\s*-\s+\*\*(.+?)\*\*\s*[—–-]\s*(.+?)\s*$")


def glossary_path():
    return os.environ.get("TAXLENS_GLOSSARY") or next(
        (p for p in _CANDIDATES if os.path.exists(p)), _CANDIDATES[0])


def _aliases(term: str):
    """Match keys for a term: the plain name(s) + any parenthesised acronyms (PE, WHT, DTA…)."""
    out = set()
    for seg in term.split("/"):
        seg = seg.strip()
        for ac in re.findall(r"\(([A-Za-z][A-Za-z0-9/&. ]+)\)", seg):
            for a in ac.split("/"):
                a = a.strip()
                if a:
                    out.add(a)
        base = re.sub(r"\s*\(.*?\)\s*", " ", seg).strip()
        if base:
            out.add(base)
    return sorted(out, key=len, reverse=True)


@functools.lru_cache(1)
def terms():
    out = []
    try:
        with open(glossary_path(), encoding="utf-8") as f:
            for line in f:
                m = _LINE.match(line)
                if m:
                    term, definition = m.group(1).strip(), m.group(2).strip()
                    out.append({"term": term, "aliases": _aliases(term), "definition": definition})
    except Exception:
        pass
    return out
