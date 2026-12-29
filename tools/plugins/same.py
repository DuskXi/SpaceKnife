"""For explain.sh: whether what is to be signed is what the repository says at this commit, word for
word: every advisory, what is offered no more, each plugin's name, words, permissions and hosts. With
the packages compared as well, the job before can't change a letter of what goes out.

  python3 -I same.py <the repository> <the folder with explain.sh's work>

Only what comes with Python (3.11 or later). Prints what differs, with every odd sign spelled out.
"""

import json
import sys
import tomllib
from pathlib import Path
from urllib.parse import urlsplit

repo, work = Path(sys.argv[1]), Path(sys.argv[2])
wrong = 0


def same(what, here, there):
    """(1, 1.0 and true are three things here, as they are in the files.)"""
    global wrong
    mine, theirs = (json.dumps(x, sort_keys=True) for x in (here, there))
    if mine != theirs:
        wrong += 1
        # from a little before the first difference on
        at = next((i for i, (a, b) in enumerate(zip(mine, theirs)) if a != b), min(len(mine), len(theirs)))
        cut = slice(max(0, at - 60), at + 120)
        print(f"{what}\n  in the repository: {mine[cut]}\n  to be signed:      {theirs[cut]}")


def toml(path):
    with open(repo / "plugins" / path, "rb") as f:
        return tomllib.load(f)


def read(name):
    return json.loads((work / name).read_text("utf-8"))


def authority(url):
    """As a manifest's addresses are shown (crates/sk-core/src/plugins/address.rs)."""
    u = urlsplit(url)
    host = f"[{u.hostname}]" if ":" in (u.hostname or "") else u.hostname
    return host if u.port in (None, {"https": 443, "http": 80}.get(u.scheme)) else f"{host}:{u.port}"


def facts(m):
    """What a catalog says of a manifest (crates/sk-core/src/plugins/catalog.rs, `facts`)."""
    i18n = {}
    for lang, words in m.get("i18n", {}).items():
        for key in ("name", "description"):
            if words.get(key, "").strip():
                i18n.setdefault(lang.lower(), {})[key] = words[key].strip()
    needs = m["requires"]
    return {
        "id": m["id"],
        "name": m["name"].strip(),
        "description": m.get("description", "").strip(),
        "i18n": i18n,
        "repository": m.get("homepage", "").strip(),
    }, {
        "version": m["version"].strip(),
        "api": needs["api"],
        "host": needs.get("host", "").strip(),
        "platforms": needs.get("platforms", []),
        "permissions": sorted({p["use"] for p in m.get("permissions", [])}),
        "hosts": sorted({authority(e["url"]) for e in m.get("endpoints", []) if e.get("url")}),
    }


now, new = read("official.json")["plugins"], read("new.json")
out = {f"{p['id']} {v['version']}" for p in now for v in p["versions"]}
gone = {f"{v['id']} {v['version']}" for v in toml("unlisted.toml").get("versions", [])}

same("the advisories", toml("advisories.toml").get("advisories", []), read("advisories.json")["advisories"])
same("offered no more, though plugins/unlisted.toml doesn't say so", [], sorted(set(read("unlisted.json")) - gone))
same("offered still, though plugins/unlisted.toml says otherwise", [], sorted(out & gone))

old = {p["id"]: p for p in json.loads((work / "../old/official.json").read_text("utf-8"))["plugins"]}
there = {f.parent.name: facts(tomllib.loads(f.read_text("utf-8"))) for f in (repo / "plugins").glob("*/plugin.toml")}
same("left out", [], sorted({f"{listing['id']} {release['version']}" for listing, release in there.values()} - out - gone))
for p in now:
    words = {k: v for k, v in p.items() if k != "versions"}
    fresh = [v for v in p["versions"] if f"{p['id']} {v['version']}" in new]
    if not fresh:
        same(p["id"], {k: v for k, v in old[p["id"]].items() if k != "versions"}, words)
        continue
    listing, release = there[p["id"]]
    same(p["id"], listing, words)
    for v in fresh:
        same(f"{p['id']} {v['version']}", release, {k: v[k] for k in release})
sys.exit(1 if wrong else 0)
