"""PRO-417：运行助手实际的命令分派，EventKit 用逐调用记录的替身。"""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent

with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    main = root / "main.swift"
    main.write_text((HERE / "reminders.swift").read_text().replace("import EventKit", ""))
    binary = root / "helper"
    subprocess.run(["swiftc", main, HERE / "test/EventKitStub.swift", "-o", binary], check=True)

    server = socket.socket(socket.AF_UNIX)
    server.bind(str(root / "s"))
    server.listen(1)
    server.settimeout(10)

    def run(args, event="notDetermined", reminder="notDetermined"):
        """起一个助手，发一条命令。返回回复、连上时推的名单、EventKit 被调了什么。"""
        proc = subprocess.Popen([binary, "--connect", root / "s", "--token", "t"],
                                env=dict(os.environ, event=event, reminder=reminder),
                                text=True, stdout=subprocess.PIPE)
        connection, _ = server.accept()
        connection.settimeout(10)
        with connection, connection.makefile("rw") as stream:
            def read():
                return json.loads(stream.readline())
            assert read() == {"type": "hello", "token": "t"}
            snapshot = read()
            stream.write(json.dumps({"id": 1, "args": args}) + "\n")
            stream.flush()
            reply = read()
            assert (reply.pop("type"), reply.pop("id")) == ("reply", 1), reply
            # 这几种命令之后还推一份名单：读完再断开，免得调用记录只记了一半。
            if args[0] in ("refresh", "add", "addEvent", "complete") or "--request" in args:
                assert read()["type"] == "snapshot"
        out, _ = proc.communicate(timeout=10)
        assert proc.returncode == 0, proc.returncode
        return reply, snapshot, out.splitlines()

    def requests(*args, **states):
        return [call for call in run(*args, **states)[2] if call.startswith("request ")]

    for entity, name in [("event", "events"), ("reminder", "reminders")]:
        for state, expected in [("notDetermined", "undetermined"), ("denied", "denied"),
                                ("restricted", "restricted"), ("writeOnly", "write"), ("unknown", "unknown")]:
            reply, snapshot, calls = run(["today"], **{entity: state})
            assert snapshot["access"][name] == expected and name not in snapshot and calls == [], (snapshot, calls)
            assert reply["ok"] is False and reply["error"] == "denied", reply
        reply, snapshot, calls = run(["today" if entity == "reminder" else "auth"], **{entity: "fullAccess"})
        assert reply["ok"] and name in snapshot and entity + " read" in calls, (reply, snapshot, calls)
        assert all(call.startswith(entity + " ") for call in calls), calls

    assert requests(["auth"]) == []
    assert requests(["auth", "--request"]) == ["request event", "request reminder"]
    for entity, name in [("event", "events"), ("reminder", "reminders")]:
        args = ["auth", "--request", "--entity", name]
        reply, _, calls = run(args)
        assert reply[name] == "full" and [c for c in calls if c.startswith("request ")] == ["request " + entity], calls
    for state in ("denied", "restricted", "fullAccess"):
        assert requests(["auth", "--request"], event=state, reminder=state) == []
    assert requests(["auth", "--request", "--entity", "events"], event="writeOnly") == ["request event"]
    for command in ("complete", "add", "addEvent"):
        assert run([command])[2] == []
    reply, _, calls = run(["addEvent", "--title", "会议", "--start", "2026-12-06"], event="writeOnly")
    assert reply["ok"] and calls == ["event default", "event save"], (reply, calls)
    server.close()
print("EventKit 权限及读写调用符合预期")
