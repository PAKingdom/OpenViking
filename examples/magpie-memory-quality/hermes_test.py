"""Run with python -B -m unittest hermes_test from this directory."""
import json
import os
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import hermes_flow


class FlowTests(unittest.TestCase):
    def use_patch(self, patcher):
        self.addCleanup(patcher.stop)
        return patcher.start()

    def setUp(self):
        self.provider = SimpleNamespace(_writes_enabled=True, _shutting_down=False)
        self.env = dict(OVQ_SCOPE="synthetic", OVQ_SIGN_KEY="fixture", OVQ_HUB_TOKEN="dummy")
        self.turn: dict = dict(session_id="s", agent_context="primary", message_start=0,
                         message_ids=["u", "a"], sender="", agent="", event_id="e",
                         messages=[dict(role="user", content="测试"),
                                   dict(role="assistant", content="done")])
        self.spawn = self.use_patch(patch("subprocess.run"))
        self.use_patch(patch.dict(os.environ, {"PATH": "fixture-path", "NODE_OPTIONS": "unsafe",
                                                  "OPENVIKING_API_KEY": "unrelated"}, clear=True))

    def flow(self):
        return hermes_flow.Flow(self.provider, env=self.env)

    def test_completed_turn_only_on_stdin(self):
        self.env["OTHER"] = "private"
        self.assertEqual(self.flow().run("turnEnd", self.turn), "")
        self.spawn.assert_called_once()
        args, kw = self.spawn.call_args
        self.assertEqual(args[0], ["node", str(Path(__file__).resolve().with_name("client.mjs")), "hermes"])
        self.assertEqual(json.loads(kw["input"]), self.turn)
        self.assertEqual(kw["env"], dict(PATH="fixture-path", OVQ_SCOPE="synthetic",
                                        OVQ_SIGN_KEY="fixture", OVQ_HUB_TOKEN="dummy"))
        self.assertEqual(kw["timeout"], 7.0)
        self.assertEqual(kw["stdout"], subprocess.DEVNULL)
        self.assertEqual(kw["stderr"], subprocess.DEVNULL)

    def test_no_dispatch_outside_configured_primary_turn_end(self):
        flow = self.flow()
        for event in ("prompt", "start", "compactSoon", "end", "unknown"):
            self.assertEqual(flow.run(event, self.turn), "")
        for key in self.env:
            for value in (None, " "):
                hermes_flow.Flow(self.provider, env={**self.env, key: value}).run("turnEnd", self.turn)
        for context in ("cron", "flush", "subagent", None):
            flow.run("turnEnd", dict(self.turn, agent_context=context))
        self.provider._writes_enabled = False
        flow.run("turnEnd", self.turn)
        self.provider._writes_enabled = True
        self.provider._shutting_down = True
        flow.run("turnEnd", self.turn)
        self.spawn.assert_not_called()

    def test_incomplete_turns_are_skipped(self):
        flow = self.flow()
        user, answer = self.turn["messages"]
        for changes in (dict(session_id=""), dict(interrupted=True), dict(completed=False),
                        dict(status="cancelled"), dict(messages=[]), dict(messages=[answer]),
                        dict(messages=[user, user, answer]), dict(messages=[user, None])):
            flow.run("turnEnd", dict(self.turn, **changes))
        for changes in (dict(content=" "), dict(tool_calls=[{}]), dict(role="tool"),
                        dict(finish_reason="length"), dict(interrupted=True)):
            flow.run("turnEnd", dict(self.turn, messages=[user, dict(answer, **changes)]))
        self.spawn.assert_not_called()

    @patch("hermes_flow.time.monotonic", return_value=100)
    def test_deadline_caps_wait(self, clock):
        flow = self.flow()
        for deadline in (99, 100, float("nan")):
            flow.run("turnEnd", self.turn, deadline=deadline)
        self.spawn.assert_not_called()
        for deadline, expected in ((101, 1), (115, 7)):
            flow.run("turnEnd", self.turn, deadline=deadline)
            self.assertEqual(self.spawn.call_args.kwargs["timeout"], expected)

    def test_failed_delivery_is_silent_without_retry(self):
        flow = self.flow()
        with self.assertNoLogs(level="DEBUG"):
            self.spawn.side_effect = [OSError("fixture"), subprocess.TimeoutExpired("dummy", 1),
                                      subprocess.CompletedProcess([], 1, stdout="private")]
            for _ in range(3):
                self.assertEqual(flow.run("turnEnd", self.turn), "")
            self.assertEqual(flow.run("turnEnd", dict(self.turn, bad=object())), "")
        self.assertEqual(self.spawn.call_count, 3)
