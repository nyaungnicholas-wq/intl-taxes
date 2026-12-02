"""Usage: python web/deploy/deploy_sync.py = dry run; python web/deploy/deploy_sync.py --apply = apply"""

import hashlib
import os
import subprocess
import sys
import time
import urllib.request
from huggingface_hub import CommitOperationAdd, CommitOperationDelete, HfApi

REPO = "N1CH0LAS/taxlens"
KEEP = {".gitattributes"}
KEEP_PREFIXES = ("db/",)  # runtime knowledge base + key files live only on the Space
HEALTH = "https://n1ch0las-taxlens.hf.space/api/health"
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

def git(*args) -> bytes:
    return subprocess.run(["git", "-C", ROOT, *args], check=True, capture_output=True).stdout

def main():
    tracked = {}
    for line in git("ls-tree", "-r", "HEAD").decode().splitlines():
        if line:
            meta, path = line.split("\t")
            tracked[path] = meta.split(" ")[2]

    api = HfApi()
    space = {item.path: item for item in api.list_repo_tree(REPO, repo_type="space", recursive=True, expand=True) if hasattr(item, "blob_id")}

    uploads = []
    for path, sha in tracked.items():
        if path not in space:
            uploads.append(path)
        else:
            item = space[path]
            content = git("show", f"HEAD:{path}")
            if getattr(item, "lfs", None):
                if hashlib.sha256(content).hexdigest() != item.lfs.sha256:
                    uploads.append(path)
            elif item.blob_id != sha:
                uploads.append(path)

    deletes = sorted(p for p in space if p not in tracked and p not in KEEP and not p.startswith(KEEP_PREFIXES))

    print(f"tracked {len(tracked)} | space {len(space)} | upload {len(uploads)} | delete {len(deletes)}")
    for p in sorted(uploads):
        print(f"  + {p}")
    for p in deletes:
        print(f"  - {p}")

    domains = os.environ.get("TAXLENS_ORG_DOMAINS", "").strip()
    dom_count = len([d for d in domains.split(",") if d.strip()]) if domains else 0
    if domains:
        print(f"secret will set ({dom_count} domains)")
    else:
        print("secret not set (unchanged)")

    if "--apply" not in sys.argv:
        print("DRY RUN: nothing changed. Re-run with --apply.")
        return 0

    if not uploads and not deletes and not domains:
        print("Space already matches HEAD.")
        return 0

    ops = [CommitOperationAdd(path_in_repo=p, path_or_fileobj=git("show", f"HEAD:{p}")) for p in sorted(uploads)]
    ops += [CommitOperationDelete(path_in_repo=p) for p in deletes]

    if ops:
        short_head = git("rev-parse", "--short", "HEAD").decode().strip()
        api.create_commit(repo_id=REPO, repo_type="space", operations=ops, commit_message=f"Sync to GitHub {short_head}")
        print(f"Committed {len(ops)} operations.")
    if domains:
        api.add_space_secret(repo_id=REPO, key="TAXLENS_ORG_DOMAINS", value=domains)
        print("secret set: TAXLENS_ORG_DOMAINS")

    for _ in range(60):
        try:
            with urllib.request.urlopen(HEALTH, timeout=20) as resp:
                if resp.status == 200:
                    body = resp.read().decode("utf-8", errors="ignore")[:200]
                    print(f"HEALTH OK: {body}")
                    return 0
        except Exception:
            pass
        time.sleep(15)

    print("Health check timed out. Please check the build logs.")
    return 1

if __name__ == "__main__":
    sys.exit(main())