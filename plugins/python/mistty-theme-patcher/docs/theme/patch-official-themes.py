#!/usr/bin/env python3
"""Patch the official vibe-rs binary to carry the hub's own themes.

Replaces four built-in theme rows in vibe-rs's compiled table with al-paper,
al-pit, amber and amber-dark, per vibe-theme-plan.md, next to this file. Values come
from tokens.json plus the rulings of 2026-11-24 (Q1-Q6, Q8, Q10). Only
true-color rows ship here (Q8): the 256 and 16-color picks stay in MISTTy.

Mechanics, verified on Vibe 3.1.4 (arm64 Mach-O):
- each Theme row is 96 bytes: flags u32, name ptr u64 (+ 0x1_0000_0000 =
  file offset), name len u64, then 19 colors as u32, tag 0x11 first;
- every theme name string is pooled; each pooled copy is referenced by the
  registry row and by one entry of each of two static name arrays.

Every name is padded with U+0001 bytes to the victim's exact byte length, so
the rename is length-preserving: it is written into every pooled copy in
place and no pointer changes. A process started before the patch still reads
the new names correctly, because the lengths it cached still fit.

Run this again after any Vibe update, which reinstalls the stock binary.
Always restart Vibe after patching: a process started before the patch can
mix stale pointer pages with freshly faulted string pages and persist a name
with trailing NUL bytes into config.toml (seen with amber on 3.1.4).
Python 3.12 standard library only. macOS: re-signs the binary ad hoc.

Usage:
  patch-official-themes.py            # find vibe-rs, back up once, patch, sign
  patch-official-themes.py --check    # parse and report, change nothing
  patch-official-themes.py --restore  # put the backup back
"""

import argparse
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


def find_vibe_rs() -> Path:
    """Locate the installed vibe-rs the launcher runs."""
    import importlib.util

    spec = importlib.util.find_spec("vibe")
    if spec and spec.submodule_search_locations:
        for base in spec.submodule_search_locations:
            candidate = Path(base) / "_bin" / "vibe-rs"
            if candidate.is_file():
                return candidate
    # not importable under this interpreter: try the uv tool install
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
        # sections named __const, whichever segment holds them: the theme
        # table sits in __DATA_CONST,__const, the pooled names in __TEXT,__const
        self.const_spans = [
            (off, off + size) for _seg, name, _addr, size, off in self.sections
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
        if not (0 <= row and row + ROW_BYTES <= len(self.data)):
            return False
        if struct.unpack_from("<I", self.data, row)[0] > 1:
            return False
        if not self.name_at(row):
            return False
        # RGB rows carry tag 0x11; the ansi-* rows carry named colors, whose
        # discriminants sit in the same low range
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
        found = []
        for m in re.finditer(re.escape(name), bytes(self.data)):
            if any(lo <= m.start() < hi for lo, hi in self.text_spans):
                found.append(m.start())
        return found

    def refs_to(self, file_off: int) -> list[int]:
        """Fat pointers whose ptr half targets this file offset."""
        pattern = struct.pack("<Q", VA_BASE + file_off)
        return [m.start() for m in re.finditer(re.escape(pattern), bytes(self.data))]


# The 19 upstream slots, in struct order of Theme in
# upstream vibe/cli-rust/src/ui/theme/registry.rs:
# background, foreground, primary, accent, secondary, warning, error, success,
# text_success, text_error, surface, popup_border, selection_bg,
# input_selection_bg, block_cursor_bg, block_cursor_fg, input_cursor_bg,
# scrollbar, panel_lighten_1. The lists below follow that order.

# victim -> replacement. Slot values per the plan's mapping (section 3)
# with the ruled amber values: surface #F5C15F (Q6), ramp steps (Q2, Q3, Q10).
THEMES = {
    "solarized-light": {
        "name": "amber-dark",
        "dark": True,
        "colors": [
            "1B120E", "FFFFC1", "F3B44B", "F3B44B", "CEA253",
            "D7831C", "D7831C", "CEA253", "CEA253", "D7831C",
            "451E0D", "FFFFC1", "7A2809", "7A2809", "FFFFC1",
            "1B120E", "FEAE36", "FFFFC1", "451E0D",
        ],
    },
    "textual-light": {
        "name": "al-paper",
        "dark": False,
        "colors": [
            "EFE3C6", "110C14", "110C14", "110C14", "5D535F",
            "110C14", "110C14", "110C14", "110C14", "110C14",
            "EFE3C6", "110C14", "CE8797", "CE8797", "110C14",
            "EFE3C6", "AE2C68", "110C14", "EFE3C6",
        ],
    },
    "flexoki": {
        "name": "amber",
        "dark": False,
        "colors": [
            "FFFFC1", "1B120E", "451E0D", "451E0D", "6D4F2D",
            "7A2809", "7A2809", "6D4F2D", "6D4F2D", "7A2809",
            "F5C15F", "1B120E", "CEA253", "CEA253", "1B120E",
            "FFFFC1", "A35F21", "1B120E", "F5C15F",
        ],
    },
    "dracula": {
        "name": "tweakcc",
        "dark": True,
        "colors": [
            "1A0B2E", "EDE6FF", "FF2E88", "FF71CE", "01CDFE",
            "FFFB96", "FF3E5E", "05FFA1", "AAFFD1", "FF9FB6",
            "2A1B41", "9575C9", "5C2A6E", "4A2456", "FF2E88",
            "14061F", "EDE6FF", "8A3A7A", "3D2A57",
        ],
    },
    "monokai": {
        "name": "al-pit",
        "dark": True,
        "colors": [
            "110C14", "EFE3C6", "EFE3C6", "EFE3C6", "948A9C",
            "EFE3C6", "EFE3C6", "EFE3C6", "EFE3C6", "EFE3C6",
            "110C14", "EFE3C6", "7C3056", "7C3056", "EFE3C6",
            "110C14", "E8559A", "EFE3C6", "110C14",
        ],
    },
}


def padded_name(victim: str, name: str) -> bytes:
    """The theme name padded with U+0001 to the victim's exact byte length."""
    raw = name.encode()
    pad = len(victim.encode()) - len(raw)
    if pad < 0:
        sys.exit(f"{name!r} is longer than victim {victim!r}; pick a shorter name")
    return raw + b"\x01" * pad


def validate_spec(binary: Binary, rows: dict[str, int]) -> None:
    if all(padded_name(v, s["name"]).decode("latin-1") in rows for v, s in THEMES.items()):
        sys.exit("already patched: every replacement resolves in the current table")
    for victim, spec in THEMES.items():
        if victim not in rows:
            sys.exit(f"victim {victim!r} missing from the table; re-anchor the patcher")
        padded_name(victim, spec["name"])
        if len(spec["colors"]) != COLOR_COUNT:
            sys.exit(f"{spec['name']!r} needs {COLOR_COUNT} colors")
        for hex_color in spec["colors"]:
            if not re.fullmatch(r"[0-9A-Fa-f]{6}", hex_color):
                sys.exit(f"bad hex {hex_color!r} in {spec['name']!r}")


def patch(data: bytes, rows: dict[str, int], binary: Binary) -> bytearray:
    patched = bytearray(data)
    for victim, spec in THEMES.items():
        row = rows[victim]
        new = padded_name(victim, spec["name"])
        old = victim.encode()
        assert len(new) == len(old)
        copies = binary.pooled_copies(old)
        if not copies:
            sys.exit(f"pooled copy of {victim!r} not found")
        struct.pack_into("<I", patched, row, 1 if spec["dark"] else 0)
        for i, hex_color in enumerate(spec["colors"]):
            r, g, b = (int(hex_color[k * 2 : k * 2 + 2], 16) for k in range(3))
            base = row + 20 + i * 4
            patched[base : base + 4] = bytes([COLOR_TAG, r, g, b])
        for copy_off in copies:
            assert bytes(patched[copy_off : copy_off + len(old)]) == old
            patched[copy_off : copy_off + len(old)] = new
        shown = spec["name"] + "\\u0001" * (len(old) - len(spec["name"].encode()))
        print(f"  {victim} -> {shown} ({len(new)} bytes, {len(copies)} copies, row {hex(row)})")
    return patched


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--path", type=Path, help="path to vibe-rs")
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

    data = path.read_bytes()
    binary = Binary(data)
    rows = binary.find_table()
    print(f"vibe-rs: {path} ({len(data)} bytes)")
    print("table rows:", ", ".join(sorted(rows)))
    validate_spec(binary, rows)

    if args.check:
        for victim, spec in THEMES.items():
            row = rows[victim]
            dark = struct.unpack_from("<I", data, row)[0]
            copies = binary.pooled_copies(victim.encode())
            refs = sum(len(binary.refs_to(o)) for o in copies)
            print(f"  {victim} -> {spec['name']}: row {hex(row)}, dark={dark}, "
                  f"copies={len(copies)}, refs={refs}")
        return

    if not backup.is_file():
        shutil.copy2(path, backup)
        print(f"backup written: {backup}")
    else:
        print("backup already exists: keeping it")

    patched = patch(data, rows, binary)

    # reparse from the patched bytes before touching the file
    post = Binary(bytes(patched))
    post_rows = post.find_table()
    after = sorted(post_rows)
    for victim, spec in THEMES.items():
        if padded_name(victim, spec["name"]).decode("latin-1") not in after:
            sys.exit(f"post-patch parse does not resolve {spec['name']!r}")
    for victim in THEMES:
        if victim in after:
            sys.exit(f"victim {victim!r} still resolves after the patch")
    print(f"post-patch table: {', '.join(after)}")

    path.write_bytes(bytes(patched))
    print("patch written")

    subprocess.run(["codesign", "-f", "-s", "-", str(path)], check=True,
                   capture_output=True)
    subprocess.run(["codesign", "-v", str(path)], check=True, capture_output=True)
    print("ad-hoc signature verified")

    run = subprocess.run([str(path), "--version"], capture_output=True, text=True)
    out = (run.stdout + run.stderr).strip()
    print(f"launch check: {out} (exit {run.returncode})")
    if run.returncode != 0:
        sys.exit("the patched binary does not launch")


if __name__ == "__main__":
    main()
