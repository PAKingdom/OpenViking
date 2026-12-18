"""Local Codex and Claude Code launcher. Install beside dist/ and private/."""
import json
import os
from pathlib import Path
import subprocess
import sys


def main():
    base = Path(__file__).resolve().parent
    agent, event = sys.argv[1:]
    if agent not in ('codex', 'claude-code') or event not in ('UserPromptSubmit', 'Stop'):
        raise ValueError()
    payload = sys.stdin.buffer.read(2000001)
    if len(payload) > 2000000 or json.loads(payload)['hook_event_name'] != event:
        raise ValueError()
    config = json.loads((base / 'private' / (agent + '.json')).read_bytes())
    env = {k: os.environ[k] for k in ('SYSTEMROOT', 'WINDIR') if k in os.environ}
    for k in ('OVQ_SCOPE', 'OVQ_HUB_TOKEN', 'OVQ_SIGN_KEY', 'OVQ_RECALL', 'OVQ_TRANSCRIPT_ROOT'):
        if not isinstance(config[k], str) or not config[k].strip():
            raise ValueError()
        env[k] = config[k]
    node = base / ('node.exe' if os.name == 'nt' else 'node')
    result = subprocess.run([str(node), str(base / 'dist' / 'client.mjs'), agent],
                            input=payload, cwd=base, env=env, capture_output=True,
                            check=True, timeout=10)
    if event == 'UserPromptSubmit' and result.stdout:
        context = json.loads(result.stdout)['hookSpecificOutput']['additionalContext']
        if not isinstance(context, str) or len(context) > 8500:
            raise ValueError()
        print(json.dumps({'hookSpecificOutput': {'hookEventName': event, 'additionalContext': context}}))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.exit('OVQ hook unavailable')
