from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
import urllib.error
import urllib.request

def _get_api_key(root: Path) -> str:
    key = os.getenv("NVIDIA_API_KEY")
    if key:
        return key.strip()
    env_path = root / "web" / "backend" / ".env"
    if env_path.is_file():
        for line in env_path.read_text().splitlines():
            if line.startswith("NVIDIA_API_KEY="):
                value = line.split("=", 1)[1].strip()
                if (value.startswith('"') and value.endswith('"')) or (
                    value.startswith("'") and value.endswith("'")
                ):
                    value = value[1:-1]
                return value
    print(
        "Error: NVIDIA_API_KEY not set in environment or web/backend/.env",
        file=sys.stderr,
    )
    sys.exit(2)

def _collect_pinned(llm_mod, digest_mod) -> list[tuple[str, str]]:
    seen = set()
    pinned: list[tuple[str, str]] = []
    # llm.SUGGESTED_MODELS["nvidia"] (index each)
    suggested = llm_mod.SUGGESTED_MODELS.get("nvidia", [])
    for idx, model in enumerate(suggested):
        if model not in seen:
            seen.add(model)
            pinned.append((model, f"llm.SUGGESTED_MODELS['nvidia'][{idx}]"))
    # llm.VISION_MODEL["nvidia"]
    vision = llm_mod.VISION_MODEL.get("nvidia")
    if vision and vision not in seen:
        seen.add(vision)
        pinned.append((vision, "llm.VISION_MODEL['nvidia']"))
    # llm._PROBE_MODEL["nvidia"]
    probe = llm_mod._PROBE_MODEL.get("nvidia")
    if probe and probe not in seen:
        seen.add(probe)
        pinned.append((probe, "llm._PROBE_MODEL['nvidia']"))
    # digest._DIGEST_MODEL
    digest_model = getattr(digest_mod, "_DIGEST_MODEL", None)
    if digest_model and digest_model not in seen:
        seen.add(digest_model)
        pinned.append((digest_model, "digest._DIGEST_MODEL"))
    # env NVIDIA_MODEL
    env_model = os.getenv("NVIDIA_MODEL")
    if env_model and env_model not in seen:
        seen.add(env_model)
        pinned.append((env_model, "env NVIDIA_MODEL"))
    return pinned

def _fetch_listed_models(key: str) -> set[str]:
    url = "https://integrate.api.nvidia.com/v1/models"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.load(resp)
    except urllib.error.HTTPError as e:
        print(f"Failed to fetch model list: {e}", file=sys.stderr)
        sys.exit(2)
    except Exception as e:
        print(f"Unexpected error fetching model list: {e}", file=sys.stderr)
        sys.exit(2)
    return {item.get("id") for item in data.get("data", []) if item.get("id")}

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--list", action="store_true")
    args = parser.parse_args()

    root = Path(__file__).resolve().parent.parent
    sys.path.insert(0, str(root / "web" / "backend"))
    from app import llm, digest  # type: ignore

    key = _get_api_key(root)
    pinned = _collect_pinned(llm, digest)
    listed = _fetch_listed_models(key)

    results: list[tuple[str, str, str]] = []  # where, model, status
    any_dead = False
    for model, where in pinned:
        if model not in listed:
            status = "not listed"
            any_dead = True
        else:
            ok, info = llm.test_key("nvidia", key, model)  # type: ignore
            if ok:
                status = "OK"
            else:
                any_dead = True
                msg = info.get("message", "")
                msg = msg.replace("\n", " ").replace("\r", " ")
                if len(msg) > 60:
                    msg = msg[:60]
                status = msg
        results.append((where, model, status))

    # Print table
    print(f"{'where':<40}{'model':<42}status")
    print("-" * (40 + 42 + 5))
    for where, model, status in results:
        print(f"{where:<40}{model:<42}{status}")

    if args.list:
        callable_ids = sorted(listed)
        for mid in callable_ids:
            print(f"  {mid}")
        print(f"({len(callable_ids)} callable)")

    if any_dead:
        print(
            "\nSummary: One or more pinned NVIDIA model IDs are retired or non‑callable.\n"
            "The app will answer in degraded (deterministic, non‑AI) mode wherever those IDs are used.\n"
            "Fix: Re‑benchmark with current models and update llm.SUGGESTED_MODELS,\n"
            "llm._PROBE_MODEL, digest._DIGEST_MODEL and web/deploy/deploy_hf.py,\n"
            "then redeploy so the Space's NVIDIA_MODEL secret changes too.\n",
            file=sys.stderr,
        )
        return 1
    else:
        print("ALL PINNED MODELS OK")
        return 0

if __name__ == "__main__":
    raise SystemExit(main())