"""The Node floor stays one number across the hub.

The hook twins check NODE_FLOOR at run time and the root package.json states
the same floor to npm, so the two must not drift.
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


class NodeFloorTest(unittest.TestCase):
    def test_floor_matches_package_engines(self) -> None:
        source = (ROOT / "shared/javascript/node-floor.ts").read_text(encoding="utf-8")
        floor = re.search(r"NODE_FLOOR\s*=\s*'([^']+)'", source)
        self.assertIsNotNone(floor)
        engines = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["engines"]
        self.assertEqual(engines["node"], f">={floor.group(1)}")

    def test_build_comment_names_the_floor(self) -> None:
        source = (ROOT / "scripts/build.py").read_text(encoding="utf-8")
        self.assertIn("Node 24.1.0", source)

    def test_floor_comparison_at_boundaries(self) -> None:
        script = (
            "import { nodeFloorMet } from './shared/javascript/node-floor.ts';"
            "const cases = [['24.0.9', false], ['24.1.0', true], ['24.1.1', true],"
            " ['v24.1.0', true], ['24.2.0', true], ['25.0.0', true], ['23.9.9', false]];"
            "for (const [v, want] of cases) if (nodeFloorMet(v) !== want)"
            " { console.error(v, want); process.exit(1); }"
        )
        result = subprocess.run(
            ["node", "--input-type=module", "--eval", script],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
