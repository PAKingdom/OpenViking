"""Capture-first replacement for the Hermes OpenViking Flow.

In an isolated harness, import this module from the trusted directory next
to client.mjs. Before provider.initialize(), replace (do not chain) the flow:

    if managed is True:
        provider._flow = hermes_flow.Flow(provider, env=profile_env)

Leave the original in place only for unmanaged providers. Pass a trusted,
profile-specific mapping containing OVQ_SIGN_KEY, OVQ_HUB_TOKEN and OVQ_SCOPE;
never use another profile's process credentials. Recreate on profile change.
Use a trusted Node installation and search path. No auto-install or fallback.

With OVQ_RECALL=1, prompt sends only session_id and query to the client.
For capture, only sync_turn's current turn goes to the client as one JSON document, including
any intermediate tool messages. Completion is inferred from primary turnEnd
and a final text reply; the host must suppress unmarked partial turns. No
retries or delivery acknowledgement. This does not intercept MCP,
on_memory_write or legacy pending session recovery: disable those separately
or use an isolated harness without those paths. Do not double-capture at
the gateway. This module does not install or register itself.
"""
import json
import os
from pathlib import Path
import subprocess
import time

CLIENT = Path(__file__).resolve().with_name("client.mjs")
REQUIRED = ("OVQ_SIGN_KEY", "OVQ_HUB_TOKEN", "OVQ_SCOPE")
DEADLINE_SECONDS = 7.0


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _completed(payload):
    messages = payload.get("messages")
    if not _text(payload.get("session_id")) or not isinstance(messages, list) or len(messages) < 2:
        return False
    if not all(isinstance(m, dict) for m in messages):
        return False
    user, final = messages[0], messages[-1]
    if user.get("role") != "user" or not _text(user.get("content")):
        return False
    if any(m.get("role") not in ("assistant", "tool") for m in messages[1:-1]):
        return False
    if final.get("role") != "assistant" or not _text(final.get("content")):
        return False
    for item in (payload, final):
        if any(item.get(k) for k in ("interrupted", "aborted", "cancelled", "error", "tool_calls", "function_call")):
            return False
        if item.get("completed", True) is not True or item.get("status") not in (None, "completed"):
            return False
        if item.get("finish_reason") not in (None, "stop", "end_turn"):
            return False
    return True


class Flow:
    def __init__(self, provider, *, env):
        self.provider = provider
        self._settings = {key: env.get(key) for key in REQUIRED}
        self._recall = env.get("OVQ_RECALL") == "1"

    def run(self, event, payload, *, deadline=None):
        if self.provider._shutting_down or not all(map(_text, self._settings.values())):
            return ""
        if not isinstance(payload, dict) or payload.get("agent_context") != "primary":
            return ""
        prompt = event == "prompt"
        if prompt:
            if not self._recall or not _text(payload.get("session_id")) or not _text(payload.get("query")):
                return ""
            payload = {key: payload[key] for key in ("session_id", "query")}
        elif event != "turnEnd" or not self.provider._writes_enabled or not _completed(payload):
            return ""
        command = ["node", str(CLIENT), "hermes"]
        child = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "WINDIR") if k in os.environ}
        child.update(self._settings)
        if prompt:
            command.append("prompt")
            child["OVQ_RECALL"] = "1"
        try:
            body = json.dumps(payload, allow_nan=False).encode()
            timeout = DEADLINE_SECONDS
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if not remaining > 0:
                    return ""
                timeout = min(timeout, remaining)
            result = subprocess.run(
                command, input=body, env=child, timeout=timeout,
                stdout=subprocess.PIPE if prompt else subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, check=False, start_new_session=True,
            )
            if prompt and result.returncode == 0 and (deadline is None or time.monotonic() < deadline):
                return result.stdout.decode("utf-8").strip()
        except (OSError, subprocess.TimeoutExpired, TypeError, ValueError, RecursionError):
            # Never surface client diagnostics or serialized turn content.
            pass
        return ""