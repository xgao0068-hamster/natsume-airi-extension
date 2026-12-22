#!/usr/bin/env python3
"""Compare AIRI v1 exports locally or prepare new copies for v0.16.2."""

import argparse
import base64
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
from zipfile import BadZipFile, ZipFile


PERSONA_FIELDS = (
    "name", "nickname", "description", "personality", "scenario",
    "first_mes", "alternate_greetings", "creator_notes", "system_prompt",
    "post_history_instructions",
)


def unique_object(items):
    value = {}
    for key, item in items:
        if key in value:
            raise ValueError
        value[key] = item
    return value


def read_json(path):
    with path.open("r", encoding="utf-8-sig") as source:
        return json.load(source, object_pairs_hook=unique_object)


def digest(value):
    encoded = json.dumps(
        value, sort_keys=True, ensure_ascii=True, separators=(",", ":"), allow_nan=False
    ).encode("utf-8")
    return hashlib.sha256(encoded).digest()


def check_format(value, name, version=None):
    if value["format"] != name or (version is not None and value["version"] != version):
        raise ValueError


def read_card(path):
    with ZipFile(path) as package:
        if package.namelist().count("manifest.json") != 1 or package.namelist().count("card.json") != 1:
            raise ValueError
        manifest = json.loads(package.read("manifest.json"), object_pairs_hook=unique_object)
        check_format(manifest, "airi-character-card", 1)
        card = json.loads(package.read("card.json"), object_pairs_hook=unique_object)
    if manifest["card"]["path"] != "card.json" or card["spec"] != "chara_card_v3":
        raise ValueError
    data = card["data"]
    persona = {key: data.get(key, [] if key == "alternate_greetings" else "") for key in PERSONA_FIELDS}
    return digest(data["name"]), digest(persona), int("displayModel" in manifest.get("resources", {}))


def compare_cards(before, after):
    original = [read_card(path) for path in before]
    imported = [read_card(path) for path in after]
    names = Counter(row[0] for row in original) & Counter(row[0] for row in imported)
    personas = Counter(row[1] for row in original) & Counter(row[1] for row in imported)
    return {
        "cards_before": len(original),
        "cards_after": len(imported),
        "names_equal": sum(names.values()),
        "personas_equal": sum(personas.values()),
        "packages_with_model_before": sum(row[2] for row in original),
        "packages_with_model_after": sum(row[2] for row in imported),
    }


def read_chats(path):
    value = read_json(path)
    check_format(value, "chat-sessions-index:v1")
    return value


def image_checks(messages):
    images = Counter()
    inline = Counter()
    for message in messages:
        content = message.get("content")
        if not isinstance(content, list):
            continue
        for part in content:
            if part.get("type") != "image_url":
                continue
            url = part["image_url"]["url"]
            marker, separator, payload = url.partition(",")
            if separator and marker.lower().startswith("data:image/") and marker.lower().endswith(";base64"):
                try:
                    data = base64.b64decode(payload, validate=True)
                except ValueError:
                    data = b""
                if data:
                    key = hashlib.sha256(data).digest()
                    inline[key] += 1
                    images[key] += 1
                    continue
            images[digest(url)] += 1
    return images, inline


def last_message(messages):
    if not messages:
        return None
    return {key: messages[-1].get(key) for key in ("role", "content")}


def check_session(before, after):
    original = before["messages"]
    imported = after["messages"] if after else []
    images_before, inline_before = image_checks(original)
    images_after, inline_after = image_checks(imported)
    return {
        "present": int(after is not None),
        "messages_before": len(original),
        "messages_after": len(imported),
        "all_messages_equal": int(after is not None and digest(original) == digest(imported)),
        "last_equal": int(after is not None and digest(last_message(original)) == digest(last_message(imported))),
        "character_equal": int(after is not None and before["meta"]["characterId"] == after["meta"]["characterId"]),
        "images_before": sum(images_before.values()),
        "images_after": sum(images_after.values()),
        "inline_images_equal": sum((inline_before & inline_after).values()),
        "images_without_inline_bytes_before": sum(images_before.values()) - sum(inline_before.values()),
        "images_without_inline_bytes_after": sum(images_after.values()) - sum(inline_after.values()),
    }


def chat_groups(value):
    return {
        (character_id, session_id)
        for character_id, partition in value["index"]["characters"].items()
        for session_id in partition["sessions"]
    }


def compare_chats(before, after):
    original = read_chats(before)
    imported = read_chats(after)
    old_sessions = original["sessions"]
    new_sessions = imported["sessions"]
    groups = chat_groups(original)
    target_groups = chat_groups(imported)
    return {
        "sessions_before": len(old_sessions),
        "sessions_after": len(new_sessions),
        "missing_sessions": len(old_sessions.keys() - new_sessions.keys()),
        "additional_sessions": len(new_sessions.keys() - old_sessions.keys()),
        "session_groups_before": len(groups),
        "session_groups_equal": len(groups & target_groups),
        "offline_owner_before": int(original["index"]["userId"] == "local"),
        "offline_owner_after": int(imported["index"]["userId"] == "local"),
        "sessions": [
            {"row": ordinal, **check_session(old_sessions[key], new_sessions.get(key))}
            for ordinal, key in enumerate(sorted(old_sessions), start=1)
        ],
    }


def read_modules(path):
    value = read_json(path)
    check_format(value, "airi-module-settings", 1)
    return value


def memory_records(value):
    entries = value["data"]["memory"]["entries"]
    by_id = {entry["id"]: entry for entry in entries}
    if len(entries) != len(by_id):
        raise ValueError
    return by_id


def memory_personas(entries):
    return {entry["persona"] for entry in entries.values() if entry.get("persona")}


def compare_memory(before, after, mapping):
    original = read_modules(before)
    imported = read_modules(after)
    if mapping is not None:
        remap_memories(original, mapping)
    old = memory_records(original)
    new = memory_records(imported)
    shared = old.keys() & new.keys()
    assignments_equal = sum(old[key].get("persona") == new[key].get("persona") for key in shared)
    targets = set(mapping.values()) if mapping is not None else set()
    payloads = []
    for records in (old, new):
        payloads.append(Counter(
            digest([entry["description"].strip(), entry["body"].strip(), entry.get("persona")])
            for entry in records.values()
        ))
    return {
        "memories_before": len(old),
        "memories_after": len(new),
        "bound_before": sum(bool(entry.get("persona")) for entry in old.values()),
        "bound_after": sum(bool(entry.get("persona")) for entry in new.values()),
        "contents_equal": sum(
            all(old[key][field] == new[key][field] for field in ("body", "description"))
            for key in shared
        ),
        "assignments_equal": assignments_equal,
        "contents_and_card_equal": sum((payloads[0] & payloads[1]).values()),
        "unknown_target_personas": len(memory_personas(new) - targets) if mapping is not None else 0,
        "target_card_mapping_checked": int(mapping is not None),
        "enabled_equal": int(original["data"]["memory"]["enabled"] == imported["data"]["memory"]["enabled"]),
    }


def read_mapping(path):
    if path is None:
        return None
    mapping = read_json(path)
    if not isinstance(mapping, dict) or any(
        not isinstance(target, str) or not source or not target
        for source, target in mapping.items()
    ):
        raise ValueError
    if len(set(mapping.values())) != len(mapping):
        raise ValueError
    return mapping


def remap_chats(value, mapping):
    index = value["index"]
    characters = index["characters"]
    old_ids = set(characters)
    records = [row["meta"] for row in value["sessions"].values()]
    records.extend(meta for group in characters.values() for meta in group["sessions"].values())
    old_ids.update(meta["characterId"] for meta in records if meta["characterId"])
    if old_ids - mapping.keys():
        raise ValueError
    index["characters"] = {mapping[old_id]: group for old_id, group in characters.items()}
    for meta in records:
        if meta["characterId"]:
            meta["characterId"] = mapping[meta["characterId"]]
    return sum(mapping[old_id] != old_id for old_id in old_ids)


def remap_memories(value, mapping):
    entries = memory_records(value)
    if memory_personas(entries) - mapping.keys():
        raise ValueError
    for entry in entries.values():
        persona = entry.get("persona")
        if persona:
            entry["persona"] = mapping[persona]


def private_directory(path):
    resolved = path.resolve(strict=True)
    info = resolved.stat()
    return (
        stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700
        and info.st_uid == os.getuid()
        and not any((parent / ".git").exists() for parent in (resolved, *resolved.parents))
    )


def save_copy(output, value):
    if not private_directory(output.parent):
        raise PermissionError
    content = json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + "\n"
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as destination:
        destination.write(content)


def prepare_chats(source, output, mapping):
    value = read_chats(source)
    changed = remap_chats(value, mapping)
    save_copy(output, value)
    return {"card_ids_changed": changed}


class SafeArgumentParser(argparse.ArgumentParser):
    def error(self, _message):
        print('{"error": 2}')
        self.exit(2)


def parse_args():
    parser = SafeArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    cards = commands.add_parser("cards")
    cards.add_argument("--before", type=Path, nargs="+", required=True)
    cards.add_argument("--after", type=Path, nargs="+", required=True)
    for name in ("chats", "memory"):
        compare = commands.add_parser(name)
        compare.add_argument("before", type=Path)
        compare.add_argument("after", type=Path)
        if name == "memory":
            compare.add_argument("--map", type=Path)
    copy = commands.add_parser("prepare")
    copy.add_argument("kind", choices=("chats",))
    copy.add_argument("source", type=Path)
    copy.add_argument("output", type=Path)
    copy.add_argument("--map", required=True, type=Path)
    return parser.parse_args()


def main():
    args = parse_args()
    try:
        mapping = read_mapping(getattr(args, "map", None))
        if args.action == "cards":
            result = compare_cards(args.before, args.after)
        elif args.action == "chats":
            result = compare_chats(args.before, args.after)
        elif args.action == "memory":
            result = compare_memory(args.before, args.after, mapping)
        else:
            result = prepare_chats(args.source, args.output, mapping)
    except (AttributeError, BadZipFile, KeyError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        print('{"error": 1}')
        return 1
    print(json.dumps(result, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
