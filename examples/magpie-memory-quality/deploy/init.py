"""Generate a fresh, private configuration outside the checkout. No server changes."""
import getpass
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys

AGENTS = ['codex', 'claude-code', 'hermes', 'dsh']


def main():
    if len(sys.argv) != 2 or not sys.stdin.isatty():
        raise SystemExit('Use an interactive terminal: python deploy/init.py ABSOLUTE_NEW_DIRECTORY')
    root = Path(sys.argv[1]).expanduser()
    if not root.is_absolute() or root.exists() or any((p / '.git').exists() for p in root.resolve().parents):
        raise SystemExit('Choose a new absolute path outside any repository.')
    key = getpass.getpass('OpenViking user key (hidden): ').strip()
    if len(key) < 16 or not key.isascii() or not key.isprintable():
        raise SystemExit('Invalid user key')
    if os.name == 'nt':
        import re
        # Read only the final CSV field. The account name uses the local code page.
        system = Path(os.environ['SystemRoot']) / 'System32'
        raw = subprocess.check_output([str(system / 'whoami.exe'), '/user', '/fo', 'csv', '/nh'])
        match = re.fullmatch(rb'"[^\r\n]*","(S-1-[0-9]+(?:-[0-9]+)+)"', raw.strip())
        if not match:
            raise SystemExit('Cannot identify the current Windows user SID')
        user = '*' + match[1].decode('ascii')
    root.mkdir(mode=0o700, parents=True)
    if os.name == 'nt':
        try:
            subprocess.run([str(system / 'icacls.exe'), str(root), '/inheritance:r', '/grant:r',
                            user + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F'], check=True)
        except (OSError, subprocess.CalledProcessError):
            root.rmdir()  # Only the new, still-empty directory.
            raise
    private = root / 'private'
    private.mkdir(mode=0o700)
    (root / 'release').mkdir()
    keys = {agent: secrets.token_hex(32) for agent in AGENTS}
    values = dict(MAGPIE_WEB_KEY=secrets.token_hex(32), OVQ_ADMIN_SPEC='/config/ov-quality',
                  OVQ_ADMIN_DIR='/config/ov-quality', OVQ_ADMIN_NODE='/usr/local/bin/node',
                  OV_QUALITY_DIR='/config/ovq-data-b', OV_QUALITY_OWNER='personal',
                  OV_QUALITY_URL='http://host.docker.internal:21933', OV_QUALITY_API_KEY=key,
                  OV_QUALITY_STORE_KEY=secrets.token_hex(32),
                  OV_QUALITY_HOOK_KEYS=json.dumps(keys, separators=(',', ':')),
                  OVQ_ORGANIZE='0', OVQ_EDITOR_KEY='', OV_QUALITY_PUBLISH='')
    with (private / 'ovq.env').open('x', encoding='utf8', newline='\n') as output:
        for name, value in values.items():
            output.write(f'{name}={value}\n')
    for agent in AGENTS:
        values = dict(OVQ_SIGN_KEY=keys[agent], OVQ_SCOPE='personal', OVQ_RECALL='0', OVQ_HUB_TOKEN='')
        if agent in AGENTS[:2]:
            values['OVQ_TRANSCRIPT_ROOT'] = str(Path.home() / ('.codex/sessions' if agent == 'codex' else '.claude/projects'))
        (private / f'{agent}.json').write_text(json.dumps(values), encoding='utf8')
    base = Path(__file__).resolve().parent
    for name in ['compose.yaml', 'options.json']:
        (root / name).write_bytes((base / name).read_bytes())
    print('Created a fresh configuration. Keep private/ out of version control.')


if __name__ == '__main__':
    main()
