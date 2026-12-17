"""Drive the packaged Flow with a synthetic turn inside the disposable lab."""
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace

assert Path('/tmp/ovq-disposable-lab').is_file()
sys.path.insert(0, str(Path(__file__).resolve().parent / 'dist'))
from hermes_flow import Flow

provider = SimpleNamespace(_writes_enabled=True, _shutting_down=False)
Flow(provider, env=os.environ).run('turnEnd', json.load(sys.stdin))
