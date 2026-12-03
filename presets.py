"""
presets.py
----------
Demo scenarios for the dashboard's "try a demo" list: a name, a caption, and
the fixture files under tests/fixtures that get fed to the graph builder.
Single source of truth for the UI and for running a demo from the shell.

    python presets.py --json                 # list presets as JSON
    python graph_builder.py --events $(python presets.py --paths daily-rollup)
"""

from __future__ import annotations

import argparse
import json
import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(ROOT, "tests", "fixtures")

PRESETS: list[dict] = [
    {
        "id": "daily-rollup",
        "name": "Daily fuel rollup",
        "tag": "clean report",
        "kind": "clean",
        "files": ["example_report.txt"],
        "caption": "One day of fuel movements across a depot, two bases, and two posts. "
                   "Every number is stated once, so all three agents should agree.",
    },
    {
        "id": "two-channels",
        "name": "Radio net + receiving email",
        "tag": "two sources, one network",
        "kind": "merge",
        "files": ["two_channels/radio_net.txt", "two_channels/receiving_email.txt"],
        "caption": "The same day reported twice: dispatch over the radio, receivers by email. "
                   "Sender and receiver counts stay separate claims on the same edge.",
    },
    {
        "id": "ammo-report",
        "name": "Ammo rollup with short counts",
        "tag": "three disagreements",
        "kind": "merge",
        "files": ["ammo_report.txt"],
        "caption": "One day of ammo movements where the paperwork and the pallets do not match: a "
                   "convoy arrives four cans short, a post gets re-counted by a second soldier, and "
                   "two dented cans are refused at a gate. Each one should light up red.",
    },
    {
        "id": "three-channels",
        "name": "Dispatch log + manifests + SITREP",
        "tag": "three sources, seven sites",
        "kind": "merge",
        "files": ["three_channels/dispatch_log.txt", "three_channels/driver_manifests.txt",
                  "three_channels/receiving_sitrep.txt"],
        "caption": "Medical kits reported three ways: movement control, the drivers' manifests, and "
                   "the evening receiving SITREP. Most numbers agree across all three. Convoy 23 "
                   "does not, and the manifest note says why. DEPOT's opening and closing counts "
                   "also show up as a stock disagreement.",
    },
    {
        "id": "breaking-report",
        "name": "Water radio log",
        "tag": "aliases, a correction, a cycle",
        "kind": "corruption",
        "files": ["breaking_report.txt"],
        "caption": "Site nicknames, one count split across two posts, a late correction, and a "
                   "shipment going backwards. V1 is expected to come out weird here.",
        "warning": "known V1 failure case",
    },
]


def get_preset(preset_id: str) -> dict:
    for p in PRESETS:
        if p["id"] == preset_id:
            return p
    raise KeyError(f"unknown preset: {preset_id}")


def preset_paths(preset_id: str) -> list[str]:
    return [os.path.join(FIXTURES, rel) for rel in get_preset(preset_id)["files"]]


def as_json() -> list[dict]:
    out = []
    for p in PRESETS:
        out.append({
            **p,
            "warning": p.get("warning"),
            "paths": p["files"],                       # relative to tests/fixtures
            "files": [os.path.basename(f) for f in p["files"]],
        })
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="List demo presets.")
    ap.add_argument("--json", action="store_true", help="print the preset list as JSON")
    ap.add_argument("--paths", metavar="ID", help="print the fixture paths for one preset")
    args = ap.parse_args()

    if args.paths:
        print("\n".join(preset_paths(args.paths)))
        return 0
    print(json.dumps(as_json(), indent=None if args.json else 2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
