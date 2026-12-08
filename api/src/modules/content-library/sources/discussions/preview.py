"""Read only the 115 DISCUSS index, group metadata and recorded signal state. Requires PyYAML."""
import argparse
import hashlib
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

import yaml

TARGETS = {"beike": "default", "jiangsu": "99wiki"}
NODE = re.compile(r"DISCUSS-\d+")


def fingerprint(value):
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def read_header(path):
    with path.open(encoding="utf-8-sig") as stream:
        if stream.readline().strip() != "---":
            raise ValueError("missing frontmatter")
        lines = []
        for line in stream:
            if line.strip() == "---":
                header = yaml.safe_load("".join(lines))
                if isinstance(header, dict):
                    return header
                break
            lines.append(line)
            if len(lines) > 1000:
                break
    raise ValueError("invalid frontmatter")


def tag_id(meta):
    tag = meta.get("groupTag") or {}
    if not isinstance(tag, dict):
        raise ValueError("invalid group metadata")
    return tag.get("id") or None


def preview(root):
    config = json.loads((root / "group-mappings.json").read_text())
    physical, categories, private = defaultdict(set), defaultdict(set), set()
    for mapping in config["mappings"]:
        groups = set(mapping.get("groupIds", []))
        categories[mapping["id"]].update(groups)
        if mapping.get("isDM"):
            private.update(groups | {mapping["id"]})
        for group in groups:
            physical[group].add(mapping["domain"])
    approved = {domain: sorted(g for g, owners in physical.items() if owners == {domain} and g not in private)
                for domain in TARGETS}
    desired = {g for groups in approved.values() for g in groups}
    counts, matched, review = Counter(), [], []
    folders = root / "docs/discussions"
    nodes = sorted(folders.glob("DISCUSS-*.md"))
    node_names = {p.stem for p in nodes}
    states = {p.name.removesuffix(".state.json") for p in (folders / ".state").glob("DISCUSS-*.state.json")}
    signal_policy = config.get("filter") or {}

    def outcome(key, code, group_ids=()):
        counts[code] += 1
        if code not in ("excluded_private", "outside_scope"):
            review.append({"id": key, "reason": code, "candidateGroups": sorted(group_ids & desired) if group_ids else []})

    def restricted(tag):
        return tag in private or bool(tag and str(tag).startswith(("ou_", "dm:")))

    for path in nodes:
        key = path.stem
        if not NODE.fullmatch(key):
            raise ValueError("noncanonical DISCUSS filename requires review")
        try:
            header = read_header(path)
            tag = tag_id(header)
            if restricted(tag) or header.get("isDM"):
                outcome(key, "excluded_private")
                continue
            if header.get("id") != key:
                outcome(key, "identity_mismatch")
                continue
            state_path = folders / ".state" / (key + ".state.json")
            state = json.loads(state_path.read_text()) if key in states else {}
            second = tag_id(state)
            if restricted(second) or state.get("isDM"):
                outcome(key, "excluded_private")
                continue
        except (ValueError, yaml.YAMLError, AttributeError, TypeError):
            outcome(key, "invalid_metadata")
            continue

        tags = {t for t in [tag, second] if t}
        if not tags:
            outcome(key, "missing_tag")
            continue
        # inferGroupTag can return a mapping ID that is also its first physical group ID.
        # Expand both interpretations before accepting any one-to-one match.
        options = [categories.get(t, set()) | ({t} if t in physical else set()) for t in tags]
        possible = set.intersection(*options)
        if not possible:
            outcome(key, "conflicting_tags" if len(tags) > 1 else "unknown_tag", set.union(*options))
            continue
        if possible & private:
            outcome(key, "excluded_private")
            continue
        if not possible & desired:
            outcome(key, "outside_scope")
            continue
        if len(possible) != 1:
            outcome(key, "ambiguous_group", possible)
            continue
        group = next(iter(possible))
        if group not in tags:
            outcome(key, "inferred_only", possible)
            continue
        domain = next(iter(physical[group]))
        global_policy = signal_policy.get("global", {}) if signal_policy else config
        domain_policy = signal_policy.get("byDomain", {}).get(domain, {})
        drop_low = domain_policy.get("dropLowSignal", global_policy.get("dropLowSignal", False))
        tier = state.get("signalTier")
        counts["matched"] += 1
        matched.append({"id": key, "workspace": TARGETS[domain], "groupId": group,
                        "signalTier": tier, "archived": bool(state.get("archivedBySelfHeal")),
                        "dropRecordedLowSignal": bool(drop_low and tier == "low")})

    return {"files": len(nodes), "groupSetSha256": fingerprint(approved), "approvedGroups": approved,
            "matchedCounts": {ws: sum(n["workspace"] == ws for n in matched) for ws in TARGETS.values()},
            "counts": dict(sorted(counts.items())), "matched": matched, "review": review,
            "orphanStateCount": len(states - node_names), "orphanStateIds": sorted(states - node_names)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--expect-groups", help="SHA-256 of the approved physical group set")
    args = parser.parse_args()
    report = preview(args.root)
    if [len(report["approvedGroups"][d]) for d in TARGETS] != [5, 6]:
        parser.error("group inventory differs from the authorized five and six groups")
    if args.expect_groups and report["groupSetSha256"] != args.expect_groups:
        parser.error("group identities changed")
    print(json.dumps(report, ensure_ascii=False, sort_keys=True, indent=2))
