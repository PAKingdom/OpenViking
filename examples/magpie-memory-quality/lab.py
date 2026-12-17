"""Isolated integration. Only image IDs and the Magpie Bun executable come from the host."""
from pathlib import Path
from subprocess import PIPE, Popen, run
import json
import os
import secrets
import sys
import uuid

ROOT = Path(__file__).resolve().parent


def docker(*args, **kwargs):
    return run(['docker', *args], cwd=ROOT, check=True, timeout=120, **kwargs)


def output(*args):
    return docker(*args, stdout=PIPE).stdout.decode().strip()


def main():
    name = 'ovq-lab-' + uuid.uuid4().hex[:10]
    ov = name + '-ov'
    image = os.getenv('LAB_IMAGE') or output('inspect', 'magpie', '--format', '{{.Image}}')
    server = os.environ['LAB_OV_IMAGE']
    bun = os.getenv('LAB_BUN', 'magpie:/config/magpie/runtimes/bun/1.4.5/magpie-bun')
    active = []
    root = secrets.token_hex(32)
    try:
        for container, network, source, extra in [
            (name, 'none', image, ['-e', 'MAGPIE_BUN=/tmp/magpie-bun']),
            (ov, 'container:' + name, server, []),
        ]:
            docker('run', '--pull=never', '-d', '--name', container, '--network', network,
                   '--entrypoint', 'sh', *extra, source, '-c', 'sleep 240', stdout=PIPE)
            active.append(container)
        if output('inspect', name, '--format', '{{.HostConfig.NetworkMode}}') != 'none':
            raise RuntimeError('network isolation required')
        with Popen(['docker', 'cp', bun, '-'], stdout=PIPE) as stream:
            docker('cp', '-', name + ':/tmp/', stdin=stream.stdout)
            if stream.wait() != 0:
                raise RuntimeError('cannot copy Bun executable')
        # Magpie ships a uv launcher, not an offline Python interpreter.
        docker('exec', name, 'mkdir', '-p', '/tmp/labpy/bin', '/tmp/labpy/lib')
        for part in ('bin/python3.13', 'lib/libpython3.13.so.1.0', 'lib/python3.13'):
            with Popen(['docker', 'cp', ov + ':/usr/local/' + part, '-'], stdout=PIPE) as stream:
                docker('cp', '-', name + ':/tmp/labpy/' + part.split('/')[0] + '/', stdin=stream.stdout)
                if stream.wait():
                    raise RuntimeError('offline Python copy failed')
        docker('exec', name, 'touch', '/tmp/ovq-disposable-lab')
        docker('exec', name, '/tmp/magpie-bun', '--version')
        docker('exec', name, 'mkdir', '-p', '/config/magpie', '/config/ov-quality/node_modules/@openviking', '/config/ov-quality/dist', '/config/ov-quality/page')
        manifest = json.loads((ROOT / 'package.json').read_text())
        for item in ['package.json', *manifest['files'], 'node_modules/@openviking/magpie-plugin', 'lab.mjs', 'lab-hermes.py']:
            if '..' in item or Path(item).is_absolute():
                raise ValueError(item)
            docker('cp', item, name + ':/config/ov-quality/' + item)
        model = dict(provider='openai', api_base='http://127.0.0.1:5433/v1', api_key='fixture', model='fixture')
        config = dict(server=dict(host='127.0.0.1', port=21933, root_api_key=root),
                      storage=dict(workspace='/tmp/ovq-data', vectordb=dict(backend='local', name='test'), agfs=dict(backend='local')),
                      embedding=dict(dense=dict(**model, dimension=128, encoding_format='float')), vlm=model)
        docker('exec', '-i', ov, 'sh', '-c', 'umask 077; cat > /tmp/ovq.conf', input=json.dumps(config).encode())
        docker('exec', '-d', ov, 'sh', '-c', 'openviking-server --config /tmp/ovq.conf > /tmp/ovq.log 2>&1')
        docker('exec', '-i', '-w', '/config/ov-quality', name, 'node', 'lab.mjs', input=root.encode())
    except Exception:
        if ov in active and run(['docker', 'exec', ov, 'test', '-f', '/tmp/ovq.log']).returncode == 0:
            log = output('exec', ov, 'tail', '-16', '/tmp/ovq.log')
            for line in log.splitlines():
                if 'Error' in line or 'ERROR' in line or 'Invalid' in line:
                    print(line.replace(root, '[redacted]')[:185])
        raise
    finally:
        failures = []
        for container in reversed(active):
            try:
                docker('rm', '-fv', container, stdout=PIPE)
            except Exception as error:
                failures.append(f'{container}: {error}')
        if failures:
            message = 'Lab cleanup failed for ' + ', '.join(failures)
            if sys.exc_info()[0] is None:
                raise RuntimeError(message)
            print(message, file=sys.stderr)


if __name__ == '__main__':
    main()