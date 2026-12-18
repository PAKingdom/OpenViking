"""Offline smoke test. Never touches an existing compose project or starts containers."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch
import init

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp) / 'fixture'
    with patch.object(sys, 'argv', ['init.py', str(root)]), patch.object(sys.stdin, 'isatty', return_value=True), patch('getpass.getpass', return_value='fixture-user-key-only'):
        if sys.platform == 'win32':
            sample = b'"host\\\xff\xfe","S-1-5-21-10-20-30-1001"\r\n'
            with patch('subprocess.check_output', return_value=sample), patch('subprocess.run', side_effect=subprocess.CalledProcessError(1, 'icacls')) as acl:
                try:
                    init.main()
                except subprocess.CalledProcessError:
                    pass
                else:
                    raise AssertionError('ignored ACL failure')
                assert '*S-1-5-21-10-20-30-1001:(OI)(CI)F' in acl.call_args.args[0]
                assert not root.exists()
        init.main()
        try:
            init.main()
        except SystemExit:
            pass
        else:
            raise AssertionError('overwrote existing path')
    cfg = json.loads(subprocess.check_output(['docker','compose','config','--format','json'], cwd=root))
    service = cfg['services']['magpie']
    env = service['environment']
    assert env['OVQ_ORGANIZE']=='0' and not env['OV_QUALITY_PUBLISH'] and len(env['OV_QUALITY_STORE_KEY'])==64
    keys=json.loads(env['OV_QUALITY_HOOK_KEYS'])
    assert len(set(keys.values()))==4 and all(len(v)==64 for v in keys.values())
    for agent in init.AGENTS:
        settings=json.loads((root/'private'/(agent+'.json')).read_bytes())
        assert settings['OVQ_SIGN_KEY']==keys[agent] and settings['OVQ_RECALL']=='0' and not settings['OVQ_HUB_TOKEN']
    assert all(p['host_ip']=='127.0.0.1' for p in service['ports'])
    assert json.loads((root/'options.json').read_bytes())['reviewMode']=='organized'
    print('PASS: compose, loopback, unique signing keys, safe defaults, overwrite guard')
