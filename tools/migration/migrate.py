#!/usr/bin/env python3
"""用 AIRI v0.16.2 的应用接口补录记忆或导出可移植角色卡。"""

import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import plistlib
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time

from check_migration import SafeArgumentParser, memory_records, private_directory, read_mapping, read_modules


VERSION = "0.16.2"
OFFICIAL = "ai.moeru.airi"
FORK = "dev.natsume.airi"
PORT = 16181
HELPER = "airi-migration-helper"
STATE_NAME = ".airi-migration-state"
STATE_FORMAT = "airi-migration-helper-state-v1"
BRIDGE = Path(__file__).resolve().with_name("bridge.mjs")
ERRORS = {
    "input": "输入文件或卡对照表无效。",
    "unconfirmed_export": "先在应用确认导出无敏感提示。",
    "profile": "请指定权限 0700 的现有数据目录。路径不能经过符号链接或位于 Git 仓库内。",
    "default_profile": "选择默认目录时须显式确认。",
    "version": "请选择指定应用的 v0.16.2 版本。",
    "busy": "目标应用仍在运行、监听端口已占用，或已有搬家进程。",
    "state": "目标目录还有上次搬家的临时状态。应用退出后执行 recover。",
    "config": "扩展状态文件无效或在演练期间被其他进程改动。",
    "launch": "隔离启动或退出未完成。应用退出后执行 recover。",
    "offline": "目标必须是未登录的本地档案。",
    "missing_card": "目标档案缺少对照表指定的角色卡。",
    "memory_storage": "目标记忆存储已有无法读取的记录。",
    "bridge": "应用没有完成操作，请停止正式迁移并在隔离档案核查。",
    "output": "请在权限 0700 的目录指定尚不存在的输出文件。",
}


class MigrationError(Exception):
    pass


def read_memory_plan(source, mapping_file, confirmed):
    if not confirmed:
        raise MigrationError("unconfirmed_export")
    exported = read_modules(source)
    mapping = read_mapping(mapping_file)
    entries = []
    for item in memory_records(exported).values():
        description, body = item["description"], item["body"]
        if not isinstance(description, str) or not isinstance(body, str) or not body.strip():
            raise MigrationError("input")
        entry = {"description": description, "body": body}
        if item.get("persona"):
            entry["persona"] = mapping[item["persona"]]
        entries.append(entry)
    recipes = exported["data"]["recipes"]["recipes"]
    names = [recipe["name"] for recipe in recipes]
    if not all(isinstance(name, str) for name in names):
        raise MigrationError("input")
    return entries, names


def app_identity(app_path, expected_id):
    with (app_path / "Contents" / "Info.plist").open("rb") as handle:
        info = plistlib.load(handle)
    if info.get("CFBundleIdentifier") != expected_id or info.get("CFBundleShortVersionString") != VERSION:
        raise MigrationError("version")
    return info


def default_profiles():
    base = Path.home() / "Library" / "Application Support"
    return [(base / name).resolve() for name in (OFFICIAL, "NatsumeAIRI")]


def target_profile(path, allow_default):
    expanded = Path(os.path.abspath(path.expanduser()))
    resolved = expanded.resolve(strict=True)
    if resolved != expanded or not private_directory(resolved):
        raise MigrationError("profile")
    defaults = default_profiles()
    if any(
        str(resolved).casefold() in {str(parent).casefold() for parent in default.parents}
        for default in defaults
    ):
        raise MigrationError("profile")
    selected = {str(parent).casefold() for parent in (resolved, *resolved.parents)}
    if not allow_default and any(str(default).casefold() in selected for default in defaults):
        raise MigrationError("default_profile")
    return resolved


def exists(path):
    return os.path.lexists(path)


def actual_directory(path):
    if exists(path) and (path.is_symlink() or not path.is_dir()):
        raise MigrationError("config")
    path.mkdir(mode=0o700, exist_ok=True)


def ordinary_file(path):
    if exists(path) and (path.is_symlink() or not path.is_file()):
        raise MigrationError("config")


def singleton_active(profile):
    lock = profile / "SingletonLock"
    if not exists(lock):
        return False
    if not lock.is_symlink():
        return True
    host, separator, pid = os.readlink(lock).rpartition("-")
    if not separator or host != socket.gethostname() or not pid.isdecimal() or int(pid) < 1:
        return True
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def ensure_stopped(profile):
    if singleton_active(profile):
        raise MigrationError("busy")
    locks = [profile / "Local Storage" / "leveldb" / "LOCK", profile / "Session Storage" / "LOCK"]
    locks.extend((profile / "IndexedDB").glob("*/LOCK"))
    files = [str(lock) for lock in locks if lock.is_file()]
    if files:
        holders = subprocess.run(["lsof", "-t", "--", *files], capture_output=True, timeout=10)
        if holders.stdout or holders.returncode != 1:
            raise MigrationError("busy")


def port_available():
    check = subprocess.run(
        ["lsof", "-nP", f"-iTCP:{PORT}", "-sTCP:LISTEN"], capture_output=True,
    )
    if check.returncode != 1:
        raise MigrationError("busy")


def atomic_write(path, data, mode):
    fd, temporary = tempfile.mkstemp(prefix=".migration-write-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            os.fchmod(handle.fileno(), mode)
            handle.write(data)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def write_json(path, value):
    atomic_write(path, json.dumps(value, ensure_ascii=False).encode("utf-8"), 0o600)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


@contextmanager
def state_lock(state):
    fd = os.open(state / "lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise MigrationError("busy") from error
        yield
    finally:
        os.close(fd)


def state_paths(profile):
    return (
        profile / STATE_NAME,
        profile / "extensions-v1.json",
        profile / "extensions" / "v1" / HELPER,
    )


def stage(profile, state, config, extension, job):
    for folder in (extension.parent.parent, extension.parent):
        actual_directory(folder)
    if exists(extension):
        raise MigrationError("config")
    ordinary_file(config)
    if config.exists():
        current = read_json(config)
        if (
            not isinstance(current, dict) or not isinstance(current.get("enabled"), list)
            or HELPER in current["enabled"]
        ):
            raise MigrationError("config")
        shutil.copy2(config, state / "original-config")
    write_json(state / "request.json", job)
    write_json(state / "prepared.json", {"hadConfig": config.exists()})
    extension.mkdir(mode=0o700)
    (extension / "migration-owner").touch(mode=0o600, exist_ok=False)
    for name in ("bridge.mjs", "memory_plan.mjs"):
        shutil.copyfile(BRIDGE.with_name(name), extension / name)
    write_json(extension / "extension.airi.json", {
        "manifestVersion": 2,
        "kind": "manifest.extension.airi.moeru.ai",
        "id": HELPER,
        "version": "1.0.0",
        "engines": {"airi": "*", "runtimes": ["electron"]},
        "entrypoints": {"electron": "./bridge.mjs"},
        "permissions": {},
    })
    write_json(config, {"enabled": [HELPER], "autoReload": [], "known": {}})


def owned_config(config):
    value = read_json(config)
    return (
        value.get("enabled") == [HELPER] and value.get("autoReload") == []
        and set(value.get("known", {})) <= {HELPER}
        and value.keys() <= {"enabled", "autoReload", "known"}
    )


def restore(profile, state, config, extension):
    ensure_stopped(profile)
    marker = state / "prepared.json"
    if marker.exists():
        previous = state / "original-config"
        had_config = read_json(marker)["hadConfig"]
        ordinary_file(config)
        if config.exists() and owned_config(config):
            if had_config:
                ordinary_file(previous)
                atomic_write(config, previous.read_bytes(), stat.S_IMODE(previous.stat().st_mode))
            else:
                config.unlink()
        elif (had_config and (not config.exists() or config.read_bytes() != previous.read_bytes())
              or not had_config and config.exists()):
            raise MigrationError("config")
        # The helper directory is created only after the preparation marker.
        if exists(extension):
            if (extension.is_symlink() or not extension.is_dir()
                    or not (extension / "migration-owner").is_file()):
                raise MigrationError("config")
            shutil.rmtree(extension)
    shutil.rmtree(state)


def valid_profile_state(state):
    marker = state / "format"
    return (
        state.is_dir() and not state.is_symlink() and stat.S_IMODE(state.stat().st_mode) == 0o700
        and not marker.is_symlink() and marker.is_file() and marker.read_text() == STATE_FORMAT
    )


def recover(profile):
    state, config, extension = state_paths(profile)
    if not valid_profile_state(state):
        raise MigrationError("state")
    with state_lock(state):
        restore(profile, state, config, extension)


def wait_for_result(state):
    result = state / "result.json"
    for _ in range(450):
        if result.exists():
            return read_json(result)
        time.sleep(0.1)
    raise MigrationError("launch")


def wait_until_stopped(profile):
    for _ in range(150):
        if not singleton_active(profile):
            return
        time.sleep(0.1)
    raise MigrationError("launch")


def launch(app_path, profile, state):
    subprocess.run([
        "open", "-n", "-g", "-a", str(app_path),
        "--env", f"APP_USER_DATA_PATH={profile}",
        "--env", f"SERVER_CHANNEL_PORT={PORT}",
        "--env", f"AIRI_MIGRATION_STATE={state}",
        "--env", "AIRI_DISTRIBUTION=nix",
        "--args", "--start-hidden", "--proxy-server=http://localhost:9",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=8)


def run_app(app_path, profile, job):
    ensure_stopped(profile)
    port_available()
    state, config, extension = state_paths(profile)
    try:
        state.mkdir(mode=0o700)
    except FileExistsError as error:
        raise MigrationError("state") from error
    atomic_write(state / "format", STATE_FORMAT.encode(), 0o600)
    with state_lock(state):
        try:
            stage(profile, state, config, extension, job)
            launch(app_path, profile, state)
            result = wait_for_result(state)
            wait_until_stopped(profile)
            if "error" in result:
                raise MigrationError(result["error"])
            archive = (state / "card.zip").read_bytes() if job["action"] == "export-card" else None
            return result, archive
        finally:
            restore(profile, state, config, extension)


def require_output(path):
    if exists(path) or not private_directory(path.parent):
        raise MigrationError("output")


def save_archive(path, archive):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "wb") as handle:
        handle.write(archive)


def parse_args():
    parser = SafeArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("memory", "export-card", "recover"):
        command = commands.add_parser(name)
        command.add_argument("--profile", required=True, type=Path)
        command.add_argument("--allow-default-profile", action="store_true")
        if name != "recover":
            command.add_argument("--app", required=True, type=Path)
        if name == "memory":
            command.add_argument("--modules", required=True, type=Path)
            command.add_argument("--map", required=True, type=Path)
            command.add_argument("--confirmed-no-sensitive-warning", action="store_true")
            command.add_argument("--apply", action="store_true")
            command.add_argument("--preview-count", type=int)
        elif name == "export-card":
            command.add_argument("--card-id", required=True)
            command.add_argument("--output", required=True, type=Path)
    return parser.parse_args()


def main():
    args = parse_args()
    try:
        profile = target_profile(args.profile, args.allow_default_profile)
        if args.command == "recover":
            recover(profile)
            return 0
        app_path = args.app.expanduser().resolve(strict=True)
        if app_path == profile or app_path in profile.parents:
            raise MigrationError("profile")
        bundle = FORK if args.command == "export-card" else OFFICIAL
        app_identity(app_path, bundle)
        job = {"action": args.command, "bundle": bundle, "version": VERSION}
        if args.command == "memory":
            if args.apply != (args.preview_count is not None) or (args.preview_count or 0) < 0:
                raise MigrationError("input")
            entries, recipes = read_memory_plan(args.modules, args.map, args.confirmed_no_sensitive_warning)
            # Recipe names are visible only in the operator's local terminal.
            print(json.dumps({"recipe_count": len(recipes), "recipe_names": recipes}, ensure_ascii=False), flush=True)
            job.update(entries=entries, apply=args.apply, expected=args.preview_count)
        else:
            require_output(args.output)
            job["cardId"] = args.card_id
        result, archive = run_app(app_path, profile, job)
        if archive is not None:
            save_archive(args.output, archive)
        print(json.dumps(result, ensure_ascii=True))
        if result.get("preview_changed"):
            return 1
        return 0
    except MigrationError as error:
        print(ERRORS.get(str(error), ERRORS["bridge"]), file=sys.stderr)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, subprocess.SubprocessError):
        print(ERRORS["input"], file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
