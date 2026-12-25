#!/usr/bin/env python3
"""Claude Code hook that reports session activity to holonet.

Register it for SessionStart, UserPromptSubmit, PostToolUse, Stop, Notification
and SessionEnd. It prints nothing (UserPromptSubmit output would reach the model)
and never fails. Claude Code waits for a hook to exit, so the POST happens in
a detached child: the hook itself returns in a few milliseconds even when
holonet cannot be reached.

Config (environment, or files):
  HOLONET_URL         or the file ~/.config/holonet/url (e.g. https://holonet.example.org)
  HOLONET_HOOK_TOKEN  or the file ~/.config/holonet/token
  HOLONET_HOST        default: this machine's short hostname, lowercased
"""

import glob
import json
import os
import socket
import sys
import time
import urllib.request

FIELDS = ("session_id", "cwd", "hook_event_name", "prompt", "message", "notification_type", "source")
REGISTRY_FIELDS = ("kind", "entrypoint", "name", "nameSource", "bridgeSessionId", "version", "cwd")
TEXT_LIMIT = 1000  # holonet shows a line of the prompt, never the whole thing


def clip(value):
    if isinstance(value, str) and len(value) > TEXT_LIMIT:
        return value[:TEXT_LIMIT] + "…"
    return value


def setting(env, name):
    """An environment variable, or else the file ~/.config/holonet/<name>."""
    value = os.environ.get(env, "")
    if value:
        return value
    try:
        with open(os.path.expanduser(f"~/.config/holonet/{name}"), encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""


def build_request():
    try:
        event = json.load(sys.stdin)
    except Exception:
        return None
    token = setting("HOLONET_HOOK_TOKEN", "token")
    base = setting("HOLONET_URL", "url")
    if not token or not base:
        return None
    url = base.rstrip("/") + "/api/hook"
    host = os.environ.get("HOLONET_HOST") or socket.gethostname().split(".")[0].lower()

    # The session registry says whether Remote Control is on for this session.
    registry = None
    config_dir = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    for path in glob.glob(os.path.join(config_dir, "sessions", "*.json")):
        try:
            with open(path, encoding="utf-8") as f:
                entry = json.load(f)
        except Exception:
            continue
        if entry.get("sessionId") == event.get("session_id"):
            registry = {k: clip(entry.get(k)) for k in REGISTRY_FIELDS}
            break

    body = {
        "host": host,
        # Lets holonet drop a report that arrives after a newer one.
        "sentAt": int(time.time() * 1000),
        "event": {k: clip(event.get(k)) for k in FIELDS},
        "registry": registry,
    }
    return urllib.request.Request(
        url,
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST",
    )


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib would send the token along to wherever a redirect points."""

    def redirect_request(self, *args, **kwargs):
        return None


def send(request) -> None:
    try:
        urllib.request.build_opener(NoRedirect).open(request, timeout=5).close()
    except Exception:
        pass


def detach() -> bool:
    """Fork a child that outlives the hook; True in the child."""
    if not hasattr(os, "fork"):
        return False
    if os.fork() != 0:
        return False
    os.setsid()
    if os.fork() != 0:
        os._exit(0)
    # Let go of the pipes Claude Code reads, or it would wait for the child.
    devnull = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(devnull, fd)
    return True


def main() -> None:
    try:
        request = build_request()
    except Exception:
        return
    if request is None:
        return
    if not hasattr(os, "fork"):
        send(request)
        return
    try:
        child = detach()
    except OSError:
        send(request)
        return
    if child:
        send(request)
        os._exit(0)


if __name__ == "__main__":
    main()
