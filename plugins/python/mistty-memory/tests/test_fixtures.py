"""Run every shared memory fixture through the real hook and CLI.

Fixtures live in plugins/fixtures/mistty-memory/ so the TypeScript twin runs the
same inputs: <area>/*.json holds {target, input, stage?, repo_files?, env?,
stage_mtime?, expect}, where target is hook or cli. Placeholders /vibe-home and
/repo stand for the per-test temp VIBE_HOME and repo, @REPO_HASH@ for the repo's
memory folder hash, and @TODAY@ for the current UTC date; @state/<name> reads
plugins/fixtures/mistty-memory/state/<name>. repo_files writes files into the
temp repo (for import indexes). The mistral/ area holds recorded model replies
for test_mistral.py and is skipped here.

Run from the hub root: python3 -m unittest discover -s plugins/python/mistty-memory/tests
"""

from __future__ import annotations

from datetime import UTC, datetime
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

PLUGIN = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "mistty-memory"
TARGETS = {
    "hook": PLUGIN / "hooks" / "memory_recall.py",
    "session-start": PLUGIN / "hooks" / "memory_session_start.py",
    "capture": PLUGIN / "hooks" / "memory_capture.py",
    "rule-check-call": PLUGIN / "hooks" / "rule_check_call.py",
    "rule-check-reply": PLUGIN / "hooks" / "rule_check_reply.py",
    "cli": PLUGIN / "bin" / "mistty-memory.py",
}
sys.path.insert(0, str(PLUGIN / "lib"))

import memory_store as ms  # noqa: E402

STATE_REF = re.compile(r"@state/([A-Za-z0-9_.-]+)")


def today() -> str:
    return datetime.now(UTC).date().isoformat()


def resolve_refs(value: str) -> str:
    return STATE_REF.sub(lambda m: (FIXTURES / "state" / m.group(1)).read_text(encoding="utf-8"), value)


class MemoryFixtures(unittest.TestCase):
    def setUp(self) -> None:
        self._dir = tempfile.TemporaryDirectory()
        root = Path(self._dir.name)
        self.home = root / "vibe-home"
        self.repo = root / "repo"
        (self.repo / ".git").mkdir(parents=True)
        self.hash = ms.repo_hash(self.repo)
        self._env = os.environ.get("VIBE_HOME")
        os.environ["VIBE_HOME"] = str(self.home)

    def tearDown(self) -> None:
        if self._env is None:
            os.environ.pop("VIBE_HOME", None)
        else:
            os.environ["VIBE_HOME"] = self._env
        self._dir.cleanup()

    def sub(self, value: str) -> str:
        value = resolve_refs(value)
        return (value.replace("@REPO_HASH@", self.hash)
                    .replace("/vibe-home", str(self.home))
                    .replace("@REPO@", str(self.repo))
                    .replace("@TODAY@", today()))

    def sub_deep(self, value: object) -> object:
        if isinstance(value, str):
            return self.sub(value)
        if isinstance(value, list):
            return [self.sub_deep(item) for item in value]
        if isinstance(value, dict):
            return {self.sub_deep(k): self.sub_deep(v) for k, v in value.items()}
        return value

    def stage(self, fixture: dict) -> None:
        for relpath, value in (fixture.get("stage") or {}).items():
            target = self.home / self.sub(str(relpath))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(self.sub(str(value)), encoding="utf-8")
        for relpath, value in (fixture.get("repo_files") or {}).items():
            target = self.repo / self.sub(str(relpath))
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(self.sub(str(value)), encoding="utf-8")
        for relpath, mtime in (fixture.get("stage_mtime") or {}).items():
            os.utime(self.home / self.sub(str(relpath)), (mtime, mtime))

    def run_fixture(self, path: Path) -> None:
        fixture = json.loads(path.read_text(encoding="utf-8"))
        self.stage(fixture)
        target = TARGETS[fixture["target"]]
        env = {**os.environ, "VIBE_HOME": str(self.home), "TZ": "UTC"}
        for key, value in (fixture.get("env") or {}).items():
            env[key] = self.sub(str(value))
        if fixture["target"] == "cli":
            argv = [self.sub(str(a)) for a in fixture["input"]]
            done = subprocess.run([sys.executable, str(target), *argv], capture_output=True, text=True,
                                  env=env, cwd=self.repo, check=False)
        else:
            stdin = self.sub(fixture["stdin"]) if "stdin" in fixture else json.dumps(self.sub_deep(fixture["input"]))
            done = subprocess.run([sys.executable, str(target)], input=stdin, capture_output=True, text=True,
                                  env=env, cwd=self.repo, check=False)
        expect = fixture["expect"]
        self.assertEqual(expect["exit_code"], done.returncode, f"{path.name}: stderr: {done.stderr}")
        if fixture["target"] in ("hook", "session-start", "capture", "rule-check-call", "rule-check-reply"):
            reply = json.loads(done.stdout) if done.stdout.strip() else None
            self.assertEqual(expect.get("reply"), reply, path.name)
        else:
            self.assertEqual(self.sub(expect.get("stdout", "")), done.stdout, path.name)
            if "stderr" in expect:
                self.assertEqual(self.sub(expect["stderr"]), done.stderr, path.name)
        for relpath, content in (expect.get("files") or {}).items():
            actual = self.home / self.sub(str(relpath))
            self.assertTrue(actual.is_file(), f"{path.name}: {relpath} missing")
            self.assertEqual(self.sub(str(content)), actual.read_text(encoding="utf-8"), f"{path.name}: {relpath}")
        for relpath in expect.get("absent") or []:
            self.assertFalse((self.home / self.sub(str(relpath))).exists(), f"{path.name}: {relpath} should not exist")


def _make_test(path: Path):
    def test(self: MemoryFixtures) -> None:
        self.run_fixture(path)

    test.__name__ = f"test_{path.parent.name}_{path.stem}"
    test.__doc__ = f"memory fixture {path.parent.name}/{path.name}"
    return test


for _area in sorted(p.name for p in FIXTURES.iterdir() if p.is_dir() and p.name not in ("state", "mistral")):
    for _fixture in sorted((FIXTURES / _area).glob("*.json")):
        setattr(MemoryFixtures, f"test_{_area}_{_fixture.stem}", _make_test(_fixture))


if __name__ == "__main__":
    unittest.main()
