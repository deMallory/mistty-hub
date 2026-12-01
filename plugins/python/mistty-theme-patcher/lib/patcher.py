#!/usr/bin/env python3
"""Patch the official vibe-rs binary to carry custom themes. Stdlib only.

Replaces built-in theme rows in vibe-rs's compiled table with the themes in
themes.json (next to this file), per docs/theme/vibe-theme-plan.md in this plugin. Values
follow the rulings of 2026-11-24 (Q1-Q6, Q8, Q10). Only true-color rows ship
(Q8): the 256 and 16-color picks stay in MISTTy.

Mechanics, verified on Vibe 3.1.4 (arm64 Mach-O):
- each Theme row is 96 bytes: flags u32, name ptr u64, name len u64, then 19
  colors as u32 with tag 0x11 first (named colors on the ansi-* rows use the
  same low discriminant range);
- every theme name is padded with U+0001 to the victim's exact byte length,
  so renames are length-preserving: they are written into every pooled copy
  in place and no pointer changes. A process started before the patch still
  reads the new names correctly.

Run after any Vibe update, which reinstalls the stock binary. Restart Vibe
afterwards so colors repaint; names resolve even without a restart.
macOS: re-signs the binary ad hoc.

Usage:
  patcher.py                # apply every theme in themes.json
  patcher.py --list         # print the current table as JSON
  patcher.py --apply KEY --victim NAME   # apply one theme over one victim
  patcher.py --check        # parse and report, change nothing
  patcher.py --restore      # put the backup back
"""

import argparse
import json
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path

ROW_BYTES = 96  # flags(4) + name ptr(8) + name len(8) + 19 colors(4 each)
COLOR_COUNT = 19
COLOR_TAG = 0x11  # ratatui Color::Rgb discriminant, first byte of each color
VA_BASE = 0x100000000  # __TEXT virtual addresses = file offset + this
MIN_TABLE_ROWS = 23

# The 19 upstream slots, in struct order of Theme in
# upstream vibe/cli-rust/src/ui/theme/registry.rs:
# background, foreground, primary, accent, secondary, warning, error, success,
# text_success, text_error, surface, popup_border, selection_bg,
# input_selection_bg, block_cursor_bg, block_cursor_fg, input_cursor_bg,
# scrollbar, panel_lighten_1. The color lists in themes.json follow that order.
SLOTS = (
    "background", "foreground", "primary", "accent", "secondary",
    "warning", "error", "success", "text_success", "text_error",
    "surface", "popup_border", "selection_bg", "input_selection_bg",
    "block_cursor_bg", "block_cursor_fg", "input_cursor_bg", "scrollbar",
    "panel_lighten_1",
)


def load_themes(path: Path) -> dict[str, dict]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    for key, spec in raw.items():
        if len(spec["colors"]) != COLOR_COUNT:
            sys.exit(f"{key!r} needs {COLOR_COUNT} colors")
        for hex_color in spec["colors"]:
            if not re.fullmatch(r"[0-9A-Fa-f]{6}", hex_color):
                sys.exit(f"bad hex {hex_color!r} in {key!r}")
    return raw


def find_vibe_rs() -> Path:
    """Locate the installed vibe-rs the launcher runs."""
    import importlib.util

    spec = importlib.util.find_spec("vibe")
    if spec and spec.submodule_search_locations:
        for base in spec.submodule_search_locations:
            candidate = Path(base) / "_bin" / "vibe-rs"
            if candidate.is_file():
                return candidate
    for candidate in Path.home().glob(
        ".local/share/uv/tools/mistral-vibe/lib/python*/site-packages/vibe/_bin/vibe-rs"
    ):
        if candidate.is_file():
            return candidate
    sys.exit("cannot find vibe-rs; pass --path VIBE_RS")


def parse_sections(data: bytes) -> list[tuple[str, str, int, int, int]]:
    """(segment, section, vaddr, size, file offset) for every section."""
    if struct.unpack_from("<I", data, 0)[0] != 0xFEEDFACF:
        sys.exit("not an arm64 little-endian Mach-O")
    secs = []
    ncmds = struct.unpack_from("<I", data, 16)[0]
    offset = 32
    for _ in range(ncmds):
        cmd, size = struct.unpack_from("<II", data, offset)
        if cmd == 0x19:  # LC_SEGMENT_64
            seg = data[offset + 8 : offset + 24].rstrip(b"\0").decode()
            nsects = struct.unpack_from("<I", data, offset + 64)[0]
            so = offset + 72
            for _ in range(nsects):
                sect = data[so : so + 16].rstrip(b"\0").decode()
                addr, sec_size = struct.unpack_from("<QQ", data, so + 32)
                file_off = struct.unpack_from("<I", data, so + 48)[0]
                secs.append((seg, sect, addr, sec_size, file_off))
                so += 80
        offset += size
    return secs


class Binary:
    def __init__(self, data: bytes):
        self.data = bytearray(data)
        self.sections = parse_sections(self.data)
        self.const_spans = [
            (off, off + size)
            for _seg, name, _addr, size, off in self.sections
            if name == "__const" and size
        ]
        self.text_spans = [
            (off, off + size)
            for seg, name, _addr, size, off in self.sections
            if seg == "__TEXT" and size
        ]
        if not self.const_spans:
            sys.exit("no __const sections")

    def va_to_file(self, va: int) -> int | None:
        for _seg, _name, addr, size, off in self.sections:
            if addr <= va < addr + size:
                return off + (va - addr)
        return None

    def name_at(self, row: int) -> str:
        ptr = struct.unpack_from("<Q", self.data, row + 4)[0]
        length = struct.unpack_from("<Q", self.data, row + 12)[0]
        f = self.va_to_file(ptr)
        if f is None or not 0 < length < 32:
            return ""
        raw = bytes(self.data[f : f + length]).decode("latin-1")
        return raw if re.fullmatch(r"[a-z0-9-\x01]+", raw) else ""

    def valid_row(self, row: int) -> bool:
        if not any(lo <= row and row + ROW_BYTES <= hi for lo, hi in self.const_spans):
            return False
        if struct.unpack_from("<I", self.data, row)[0] > 1:
            return False
        if not self.name_at(row):
            return False
        return all(
            self.data[row + 20 + i * 4] <= 0x12 for i in range(COLOR_COUNT)
        )

    def find_table(self) -> dict[str, int]:
        """Scan the __const sections for the theme table: name -> row offset."""
        for lo, hi in self.const_spans:
            row = lo
            while row + ROW_BYTES <= hi:
                if self.valid_row(row) and self.valid_row(row + ROW_BYTES):
                    names = {}
                    probe = row
                    while self.valid_row(probe):
                        names[self.name_at(probe)] = probe
                        probe += ROW_BYTES
                    probe = row - ROW_BYTES
                    while self.valid_row(probe):
                        names[self.name_at(probe)] = probe
                        probe -= ROW_BYTES
                    if len(names) >= MIN_TABLE_ROWS:
                        return names
                row += 4
        sys.exit("could not locate the theme table in the __const sections")

    def pooled_copies(self, name: bytes) -> list[int]:
        """File offsets of every pooled copy of this string in __TEXT."""
        return [
            m.start()
            for m in re.finditer(re.escape(name), bytes(self.data))
            if any(lo <= m.start() < hi for lo, hi in self.text_spans)
        ]

    def row_colors(self, row: int) -> list[str]:
        return [
            "".join(f"{self.data[row + 20 + i * 4 + k]:02X}" for k in (1, 2, 3))
            for i in range(COLOR_COUNT)
        ]

    def list_rows(self) -> list[dict]:
        out = []
        for name, row in sorted(self.find_table().items()):
            out.append(
                {
                    "name": name.rstrip("\x01"),
                    "stored": name,
                    "dark": bool(struct.unpack_from("<I", self.data, row)[0]),
                    "colors": self.row_colors(row),
                }
            )
        return out


def padded_name(victim: str, name: str) -> bytes:
    """The theme name padded with U+0001 to the victim's exact byte length."""
    raw = name.encode()
    pad = len(victim.encode()) - len(raw)
    if pad < 0:
        sys.exit(f"{name!r} is longer than victim {victim!r}; pick a shorter name")
    return raw + b"\x01" * pad


def apply_one(
    patched: bytearray,
    binary: Binary,
    rows: dict[str, int],
    victim: str,
    spec: dict,
) -> str:
    if victim not in rows:
        sys.exit(f"victim {victim!r} is not in the current table")
    row = rows[victim]
    new = padded_name(victim, spec["name"])
    old = victim.encode()
    assert len(new) == len(old)
    copies = binary.pooled_copies(old)
    if not copies:
        sys.exit(f"pooled copy of {victim!r} not found")
    struct.pack_into("<I", patched, row, 1 if spec.get("dark") else 0)
    for i, hex_color in enumerate(spec["colors"]):
        r, g, b = (int(hex_color[k * 2 : k * 2 + 2], 16) for k in range(3))
        base = row + 20 + i * 4
        patched[base : base + 4] = bytes([COLOR_TAG, r, g, b])
    for copy_off in copies:
        assert bytes(patched[copy_off : copy_off + len(old)]) == old
        patched[copy_off : copy_off + len(old)] = new
    shown = spec["name"] + "\\u0001" * (len(old) - len(spec["name"].encode()))
    pad = len(old) - len(spec["name"].encode())
    warning = (
        f"warning: {spec['name']!r} is {pad} byte(s) shorter than {victim!r}; "
        f"padded with {pad} invisible U+0001 so the name keeps the victim's length"
        if pad
        else ""
    )
    return f"{victim} -> {shown} ({len(new)} bytes, {len(copies)} pooled copies, row {hex(row)})" + (
        f"\n  {warning}" if warning else ""
    )


def sign_and_check(path: Path) -> None:
    subprocess.run(["codesign", "-f", "-s", "-", str(path)], check=True,
                   capture_output=True)
    subprocess.run(["codesign", "-v", str(path)], check=True, capture_output=True)
    run = subprocess.run([str(path), "--version"], capture_output=True, text=True)
    if run.returncode != 0:
        sys.exit(f"the patched binary does not launch: {run.stderr.strip()}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--path", type=Path, help="path to vibe-rs")
    ap.add_argument("--themes", type=Path,
                    default=Path(__file__).resolve().parent / "themes.json")
    ap.add_argument("--list", action="store_true", help="print the table as JSON")
    ap.add_argument("--apply", metavar="KEY", help="apply one theme from themes.json")
    ap.add_argument("--victim", help="built-in theme to overwrite with --apply")
    ap.add_argument("--check", action="store_true", help="parse and report only")
    ap.add_argument("--restore", action="store_true", help="restore the backup")
    args = ap.parse_args()

    path = args.path or find_vibe_rs()
    backup = path.with_suffix(path.suffix + ".bak")

    if args.restore:
        if not backup.is_file():
            sys.exit(f"no backup at {backup}")
        shutil.copy2(backup, path)
        print(f"restored {backup}")
        return

    themes = load_themes(args.themes)
    data = path.read_bytes()
    binary = Binary(data)
    rows = binary.find_table()

    if args.list:
        print(json.dumps(binary.list_rows(), indent=1))
        return

    if args.check:
        print(f"{path}: {len(rows)} rows: {', '.join(sorted(r.rstrip(chr(1)) for r in rows))}")
        return

    if args.apply:
        if not args.victim:
            sys.exit("--apply needs --victim")
        if args.victim not in rows:
            sys.exit(f"victim {args.victim!r} is not in the current table")
        if args.apply not in themes:
            sys.exit(f"unknown theme key {args.apply!r}; have: {', '.join(sorted(themes))}")
        selected = {args.victim: themes[args.apply]}
    else:
        defaults = (
            ("solarized-light", "amber-dark"),
            ("textual-light", "al-paper"),
            ("flexoki", "amber"),
            ("monokai", "al-pit"),
        )
        selected = {}
        for victim, key in defaults:
            if key in themes and victim in rows:
                selected[victim] = themes[key]
        if not selected:
            sys.exit("nothing to apply: every default victim is already replaced; use --apply/--victim")

    if not backup.is_file():
        shutil.copy2(path, backup)
        print(f"backup written: {backup}")

    patched = bytearray(data)
    for victim, spec in selected.items():
        print("  " + apply_one(patched, binary, rows, victim, spec))

    post = Binary(bytes(patched))
    after = post.find_table()
    for victim, spec in selected.items():
        if padded_name(victim, spec["name"]).decode("latin-1") not in after:
            sys.exit(f"post-patch parse does not resolve {spec['name']!r}")
        if victim in after:
            sys.exit(f"victim {victim!r} still resolves after the patch")

    path.write_bytes(bytes(patched))
    print("patch written")
    sign_and_check(path)
    print("ad-hoc signature verified, launch check passed")


if __name__ == "__main__":
    main()
