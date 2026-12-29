import AppKit

let offMain = DispatchSemaphore(value: 0)

final class FakeBoardItem {
    var values: [FakeBoard.PasteboardType: Data] = [:]
    var types: [FakeBoard.PasteboardType] { Array(values.keys) }
    var onRead: (() -> Void)?
    var readable = true

    func data(forType kind: FakeBoard.PasteboardType) -> Data? {
        if !Thread.isMainThread { offMain.signal() }
        onRead?()
        return readable ? values[kind] : nil
    }

    func setData(_ data: Data, forType kind: FakeBoard.PasteboardType) {
        values[kind] = data
    }

    func setString(_ text: String, forType kind: FakeBoard.PasteboardType) -> Bool {
        values[kind] = Data(text.utf8)
        return true
    }
}

final class FakeBoard {
    typealias PasteboardType = NSPasteboard.PasteboardType
    static let general = FakeBoard()
    var changeCount = 1
    var pasteboardItems: [FakeBoardItem]? = []
    var rejectNext = false
    var text: String? {
        pasteboardItems?.first?.values[.string].map { String(decoding: $0, as: UTF8.self) }
    }

    func clearContents() -> Int {
        changeCount += 1
        pasteboardItems = []
        return changeCount
    }

    func writeObjects(_ items: [FakeBoardItem]) -> Bool {
        if rejectNext {
            rejectNext = false
            return false
        }
        pasteboardItems = items
        return true
    }

    func copy(_ text: String) {
        let item = FakeBoardItem()
        _ = item.setString(text, forType: .string)
        _ = clearContents()
        pasteboardItems = [item]
    }
}

// Insert Desk here

var delay: () async -> Void = {}
private let desk = Desk { _, before in
    await delay()
    let snapshot = BoardSnapshot.capture(before: before)
    await withCheckedContinuation { done in DispatchQueue.main.async { done.resume() } }
    return snapshot
}
let board = FakeBoard.general
let words = "first\nsecond"
private func receive(_ fields: [String: Any]) {
    let line = try! JSONSerialization.data(withJSONObject: fields)
    copies.receive(try! JSONDecoder().decode(Command.self, from: line))
}

var sequence = 0
func begin(panel: Int? = nil, seconds: Double = 3) -> Int {
    sequence += 1
    let number = panel ?? sequence
    receive(["do": "pending", "panel": number, "buttons": true])
    receive(["do": "copy", "panel": number, "id": sequence, "text": words,
             "deadline": Date().timeIntervalSince1970 + seconds])
    return sequence
}

@MainActor func manual() async -> Bool { await desk.copy(begin()) != nil }
var failures: [String] = []
func check(_ result: Bool, _ name: String) {
    if !result { failures.append(name) }
}

board.copy("old")
delay = { try? await Task.sleep(nanoseconds: 5_000_000_000) }
check(!(await manual()) && board.text == "old", "slow read past the three-second deadline")

delay = {}
let queued = begin(seconds: -1)
check(await desk.copy(queued) == nil && board.text == "old", "expired before dispatch")
check(desk.write(words, expected: nil, snapshot: nil) == nil, "unscoped manual write")

let cancelled = begin()
receive(["do": "pendingClose"])
check(await desk.copy(cancelled) == nil && board.text == "old", "closed before dispatch")

for action in ["pendingClose", "pending", "cancelCopy", "click"] {
    board.copy("old")
    let id = begin()
    let before = board.changeCount
    board.pasteboardItems?.first?.onRead = {
        if action == "click" { DispatchQueue.main.async { copies.close(id) } }
        else { receive(["do": action, "panel": 999, "buttons": true, "id": id]) }
    }
    check(await desk.copy(id) == nil && board.changeCount == before, "revoked during read: \(action)")
    check(copies.current(id) == nil, "request released")
}

board.copy("old")
let stale = begin()
let retry = begin(panel: stale)
receive(["do": "cancelCopy", "id": stale])
check(await desk.copy(stale) == nil, "stale attempt")
check(await desk.copy(retry) != nil && board.text == words, "only latest attempt")
let written = board.changeCount
check(await desk.copy(begin(panel: stale)) == written && board.changeCount == written, "lost reply, no second write")
board.copy("new")
check(await desk.copy(retry) == nil && board.text == "new", "duplicate dispatch")
let late = begin(panel: stale)
check(await desk.copy(late) == nil && board.text == "new", "retry after lost success cannot overwrite")

board.pasteboardItems = nil
check(desk.save() == nil, "automatic copy requires readable items")
check(desk.write(words, expected: board.changeCount, snapshot: nil) == nil, "no automatic fallback")
check(await manual() && board.text == words, "manual copy with unavailable items")

board.copy("old")
board.pasteboardItems?.first?.readable = false
check(desk.save() == nil, "automatic copy requires every type")
check(await manual() && board.text == words, "manual copy with unreadable data")

for readable in [true, false] {
    board.copy("old")
    board.pasteboardItems?.first?.readable = readable
    board.pasteboardItems?.first?.onRead = { board.copy("new") }
    check(!(await manual()) && board.text == "new", "copy during snapshot, readable \(readable)")
}

func oversizedBoard() {
    board.copy("old")
    board.pasteboardItems?.first?.values[.init("large")] = Data(count: BoardSnapshot.limit + 1)
}

oversizedBoard()
let oversized = board.changeCount
check(await manual() && board.changeCount == oversized + 1 && board.text == words, "oversized snapshot")

board.pasteboardItems = Array(repeating: FakeBoardItem(), count: 4097)
check(await manual() && board.text == words, "too many items")
let many = FakeBoardItem()
for index in 0...4096 { many.values[.init("test.\(index)")] = Data() }
board.pasteboardItems = [many]
check(await manual() && board.text == words, "too many types")

// Exercise the encoder independently of the earlier raw byte limit.
private let wire = try BoardSnapshot.saved([[.init(type: "test", bytes: Data(count: BoardSnapshot.wireLimit))]]).packet()
check(wire.count < 256, "only a compact limit marker goes through the pipe")
if case .overLimit = try PropertyListDecoder().decode(BoardSnapshot.self, from: wire) {} else {
    failures.append("missing encoded size marker")
}

oversizedBoard()
let protectedCount = board.changeCount
let expiredLarge = begin(seconds: -1)
check(await desk.copy(expiredLarge) == nil && board.changeCount == protectedCount, "expired large copy")
sequence += 1
receive(["do": "copy", "panel": -1, "id": sequence, "text": words,
         "deadline": Date().timeIntervalSince1970 + 3])
check(await desk.copy(sequence) == nil && board.changeCount == protectedCount, "wrong panel with large item")
let cancelledLarge = begin()
let unchanged = board.changeCount
board.pasteboardItems?.first?.onRead = { copies.close(cancelledLarge) }
check(await desk.copy(cancelledLarge) == nil && board.changeCount == unchanged && board.text == "old",
      "cancel while reading oversized item")
oversizedBoard()
board.pasteboardItems?.first?.onRead = { board.copy("new") }
check(!(await manual()) && board.text == "new", "competing copy during oversized read")

oversizedBoard()
board.rejectNext = true
let rejectedLarge = begin()
check(await desk.copy(rejectedLarge) == nil && board.pasteboardItems?.isEmpty == true,
      "a failed write cannot restore an oversized snapshot")
check(await desk.copy(begin(panel: rejectedLarge)) != nil && board.text == words, "retry without snapshot")

board.copy("old")
board.rejectNext = true
let rejected = begin()
check(await desk.copy(rejected) == nil && board.text == "old", "restore after rejected manual copy")
check(await desk.copy(begin(panel: rejected)) != nil && board.text == words, "retry manual copy")

board.copy("original")
let original = desk.save()!
let first = desk.write("one", expected: original.count, snapshot: original.number)!
check(desk.write("two", expected: first, snapshot: original.number) != nil, "second temporary write")
check(desk.restore(original.number) && board.text == "original", "restore first snapshot")
desk.drop(original.number)

for interrupted in [true, false] {
    board.copy("original")
    let saved = desk.save()!
    board.rejectNext = true
    check(desk.write(words, expected: saved.count, snapshot: saved.number) == nil, "reject temporary write")
    if interrupted { board.copy("new") }
    check(desk.restore(saved.number) == !interrupted, "restore only our change")
    check(board.text == (interrupted ? "new" : "original"), "keep latest content")
    desk.drop(saved.number)
}

_ = board.clearContents()
let empty = desk.save()!
check(desk.write(words, expected: empty.count, snapshot: empty.number) != nil, "temporary write")
check(desk.restore(empty.number) && board.pasteboardItems?.isEmpty == true, "restore empty clipboard")
desk.drop(empty.number)

// Simulate a provider that holds the read for two seconds. Deliver the button on the UI queue.
for cancel in [true, false] {
    board.copy("old")
    let before = board.changeCount
    let id = begin()
    var responsive = false
    delay = {
        let start = DispatchTime.now()
        DispatchQueue.main.asyncAfter(deadline: start + 0.5) {
            responsive = DispatchTime.now() < start + 1
            if cancel { copies.close(id) }
        }
        try? await Task.sleep(nanoseconds: 2_000_000_000)
    }
    let result = await desk.copy(id)
    check(responsive, "main queue responsive during provider read")
    if cancel {
        check(result == nil && board.changeCount == before && board.text == "old", "main queue cancellation")
    } else {
        check(result != nil && board.changeCount == before + 1 && board.text == words, "slow valid copy")
    }
}

// While a provider stalls, superseded retries must finish without waiting for its release.
board.copy("old")
let gate = DispatchSemaphore(value: 0)
let stalled = begin()
var active: Task<Int?, Never>!
await withCheckedContinuation { started in
    delay = {
        delay = {}
        started.resume()
        await withCheckedContinuation { done in
            DispatchQueue.global().async {
                _ = gate.wait(timeout: .now() + 2)
                done.resume()
            }
        }
    }
    active = Task { @MainActor in await desk.copy(stalled) }
}
let waitStart = DispatchTime.now()
let replacement = begin()
let waiting = Task { @MainActor in await desk.copy(replacement) }
await Task.yield()
let newest = begin()
let latest = Task { @MainActor in await desk.copy(newest) }
check(await waiting.value == nil, "superseded retry")
check(DispatchTime.now() < waitStart + 1, "retry released before provider")
gate.signal()
check(await active.value == nil, "stalled request revoked")
check(await latest.value != nil && board.text == words, "latest retry completes")

check(offMain.wait(timeout: .now()) == .timedOut, "clipboard read outside main thread")
print(failures.isEmpty ? "ok" : failures.joined(separator: ", "))
