"""Claude Code status line: prints a short line and saves plan usage for Herdr.

Claude Code pipes session JSON on stdin. `rate_limits` (Pro/Max) holds the
same numbers /usage shows: five_hour (session) and seven_day (weekly), each
with used_percentage and resets_at (Unix seconds). We keep the latest copy in
~/.claude/usage.json so Herdr's status bar can read it.
"""
import json
import os
import sys
import time

try:
    data = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
except Exception:
    data = {}

limits = data.get("rate_limits") or {}
if limits:
    path = os.path.join(os.path.expanduser("~"), ".claude", "usage.json")
    tmp = path + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"updated_at": int(time.time()), "rate_limits": limits}, f)
        os.replace(tmp, path)
    except OSError:
        pass

model = (data.get("model") or {}).get("display_name") or ""
parts = [model] if model else []
for key, name in (("five_hour", "session"), ("seven_day", "week")):
    w = limits.get(key)
    if w and w.get("used_percentage") is not None:
        parts.append(f"{name} {round(w['used_percentage'])}%")
sys.stdout.buffer.write(" · ".join(parts).encode("utf-8"))
