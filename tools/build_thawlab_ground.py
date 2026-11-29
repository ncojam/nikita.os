#!/usr/bin/env python3
"""Build the THAW Lab ground catalog from thaw-ground-data.json."""

import argparse
import json
import zlib
from collections import Counter
from pathlib import Path


CATALOG_DIR = Path(__file__).resolve().parents[1] / "public/apps/thawlab"


def qb_key(name):
    if name.startswith('#"0x'):
        return int(name[2:-1], 16)
    return zlib.crc32(name.lower().encode("latin-1")) ^ 0xFFFFFFFF


def build(report, base_catalog):
    grind = report["grind"]
    calls = {key.lower(): row for key, row in grind["directGrindCalls"].items()}
    aliases = {key.lower(): targets for key, targets in grind["scriptAliases"].items()}

    def resolve(script, visited=frozenset()):
        key = script.lower() if script else ""
        if key in calls:
            return {key}
        if key in visited or key not in aliases:
            return None
        branches = [resolve(alias, visited | {key}) for alias in aliases[key]]
        if branches and all(branches):
            return set().union(*branches)
        return None

    def grind_details(direct):
        tweaks = sorted({calls[key]["grindTweakOnGrindPath"] for key in direct})
        return {"tweak": tweaks} if tweaks else {}

    grinds = []
    normal = {
        key for group in grind["normalEntryPointTable"]
        for script in group for key in (resolve(script) or ())
    }
    taps = {}
    for side in ("FS", "BS"):
        for entry in grind["inputTables"][f"GrindTaps_{side}"]:
            trigger = entry["Trigger"]
            direction = trigger.get("a") or trigger["positional"][1]
            for key in resolve(entry["Scr"]) or ():
                taps.setdefault(key, set()).add(direction)

    templates = grind["specialDefinitions"]
    for key in sorted(normal | taps.keys()):
        call = calls[key]
        grinds.append({
            "id": f"grind:{key}",
            "n": call["nameInScript"],
            "c": "grind",
            "s": call["baseScoreOnGrindPath"],
            "ground": {
                **grind_details({key}),
                "events": {"grindRelease": 15, "score": 16},
                **({"tap": sorted(taps[key])} if key in taps else {}),
            },
        })
    for key, entry in templates.items():
        special = "IsSpecial" in entry.get("flags", [])
        variants = [resolve(script) for script in entry["scriptVariants"].values()]
        direct = {target for variant in variants if variant for target in variant}
        scores = {calls[target]["baseScoreOnGrindPath"] for target in direct}
        row = {
            "id": f"grind:{key.lower()}",
            "n": entry["name"],
            "c": "grind",
            # A template may dispatch to a script other than Grind.
            "ground": grind_details(direct),
        }
        if special:
            row["sp"] = True
        if len(scores) == 1 and all(variants):
            row["s"] = scores.pop()
            row["ground"]["events"] = {"grindRelease": 15, "score": 16}
        grinds.append(row)

    labels = Counter(row["n"] for row in grinds)
    variants = Counter()
    for row in grinds:
        if labels[row["n"]] > 1:
            variants[row["n"]] += 1
            row["v"] = str(variants[row["n"]])

    manual = report["manual"]
    manuals = []
    basic_ids = {"Trick_Manual", "Trick_NoseManual"}
    manual_ids = {
        qb_key(row["id"]): row["id"]
        for row in base_catalog["tricks"] if row["c"] == "manual"
    }
    for entry in manual["definitions"]:
        params = entry["params"]
        section = entry["section"]
        key = manual_ids.get(qb_key(section), section)
        if not isinstance(params.get("Score"), int):
            continue
        row = {
            "id": key,
            "n": params["Name"],
            "c": "manual",
            "s": params["Score"],
            **({"sp": True} if "IsSpecial" in params.get("positional", []) else {}),
        }
        if "arrayIndex" in entry:
            index = entry["arrayIndex"]
            row["id"] = f"manual:{key}:{index}"
            row["v"] = key if not key.startswith('#"') else f"{key[2:-1]} · {index + 1}"
        ground = {}
        if "arrayIndex" in entry:
            ground["flatland"] = True
        if "Friction" in params:
            ground["friction"] = params["Friction"]
        if key in basic_ids:
            ground["events"] = {"nextManual": 13, "score": 13}
        if key == '#"0xf17feb36"':
            ground["events"] = {"score": manual["scriptConstants"]["MANUAL_DISPLAY_WAIT"]}
        row["ground"] = ground
        manuals.append(row)

    return {"manuals": manuals, "grinds": grinds}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument(
        "--output", type=Path,
        default=CATALOG_DIR / "ground.json",
    )
    args = parser.parse_args()
    report = json.loads(args.report.read_text(encoding="utf-8"))
    base_catalog = json.loads((CATALOG_DIR / "tricks.json").read_text(encoding="utf-8"))
    result = build(report, base_catalog)
    # One entry per line makes the generated catalog easy to diff.
    groups = []
    for name, rows in result.items():
        lines = ",\n".join(
            "    " + json.dumps(row, ensure_ascii=False, separators=(",", ":"))
            for row in rows
        )
        groups.append(f'  "{name}": [\n{lines}\n  ]')
    args.output.write_text("{\n" + ",\n".join(groups) + "\n}\n", encoding="utf-8")


if __name__ == "__main__":
    main()
