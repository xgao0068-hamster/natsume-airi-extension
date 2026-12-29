import AppKit

// Insert Desk here

// Test-only provider behavior in the isolated reader.
func simulate(_ board: NSPasteboard) {
    switch board.string(forType: .string) {
    case "slow": Thread.sleep(forTimeInterval: 2)
    case "stall": Thread.sleep(forTimeInterval: 6)
    case "failed": _exit(1)
    case "failed-limit":
        try! FileHandle.standardOutput.write(contentsOf: BoardSnapshot.overLimit.packet())
        _exit(1)
    case "truncated":
        try! FileHandle.standardOutput.write(contentsOf: Data([1, 2]))
        _exit(0)
    default: break
    }
}

let arguments = Array(CommandLine.arguments.dropFirst())
if arguments.count == 3, arguments[0] == "--snapshot",
   let parent = pid_t(arguments[1]), let before = Int(arguments[2]) {
    BoardSnapshot.serve(parent: parent, before: before)
}

private let desk = Desk()
let board = testBoard()
defer { board.releaseGlobally() }
let words = "first\nsecond"
var sequence = 0
func begin() -> Int {
    sequence += 1
    for action in ["pending", "copy"] {
        let fields: [String: Any] = ["do": action, "buttons": true, "id": sequence, "panel": sequence,
                                     "text": words, "deadline": Date().timeIntervalSince1970 + 3]
        let line = try! JSONSerialization.data(withJSONObject: fields)
        copies.receive(try! JSONDecoder().decode(Command.self, from: line))
    }
    return sequence
}

func put(_ marker: String) {
    board.clearContents()
    precondition(board.setString(marker, forType: .string))
}

var failures: [String] = []
func check(_ ok: Bool, _ name: String) {
    if !ok { failures.append(name) }
}

private let inline = Desk { _, before in BoardSnapshot.capture(before: before) }
var baseline = 0.0
for _ in 0..<5 {
    put("ordinary")
    let start = Date()
    let result = await inline.copy(begin())
    baseline -= start.timeIntervalSinceNow
    check(result != nil && board.string(forType: .string) == words, "inline reference")
}
var elapsed = 0.0
for _ in 0..<5 {
    put("ordinary")
    let start = Date()
    let result = await desk.copy(begin())
    elapsed -= start.timeIntervalSinceNow
    check(result != nil && board.string(forType: .string) == words, "ordinary copy")
}
print(Int(baseline * 200), Int(elapsed * 200))

board.clearContents()
let largeType = NSPasteboard.PasteboardType("test.large")
let size = BoardSnapshot.limit + 1
check(board.setData(Data(count: size), forType: largeType), "provide large item")
check(board.data(forType: largeType)?.count == size, "large item size")
let largeCount = board.changeCount
let largeID = begin()
check(await desk.copy(largeID) != nil && board.changeCount == largeCount + 1
      && board.string(forType: .string) == words, "manual copy over large item")
check(await desk.copy(largeID) == nil && board.changeCount == largeCount + 1, "large item duplicate")

for marker in ["failed", "truncated", "failed-limit", "failed", "truncated"] {
    put(marker)
    let before = board.changeCount
    check(await desk.copy(begin()) == nil && board.changeCount == before, "reader failure")
}

for cancel in [true, false] {
    put("slow")
    let before = board.changeCount
    let id = begin()
    let start = Date()
    var responded = false
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
        responded = -start.timeIntervalSinceNow < 1
        if cancel { copies.close(id) }
    }
    let result = await desk.copy(id)
    check(responded, "button response")
    if cancel {
        check(result == nil && board.changeCount == before && board.string(forType: .string) == "slow"
              && -start.timeIntervalSinceNow < 1.5, "cancel reader")
    } else {
        check(result != nil && board.string(forType: .string) == words && -start.timeIntervalSinceNow >= 2, "slow copy")
    }
}

put("slow")
DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { put("new") }
check(await desk.copy(begin()) == nil && board.string(forType: .string) == "new", "competing copy")

put("stall")
let replaced = begin()
let previous = Task { @MainActor in await desk.copy(replaced) }
try? await Task.sleep(nanoseconds: 300_000_000)
let next = begin()
let replacedAt = Date()
check(await previous.value == nil && -replacedAt.timeIntervalSinceNow < 1, "replacement stops reader")
copies.close(next)

put("stall")
let before = board.changeCount
let start = Date()
DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
    let saved = desk.save()!
    check(desk.write("temporary", expected: saved.count, snapshot: saved.number) != nil, "automatic copy")
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
        check(desk.restore(saved.number), "restore")
        desk.drop(saved.number)
    }
}
check(await desk.copy(begin()) == nil && board.changeCount != before && board.string(forType: .string) == "stall"
      && -start.timeIntervalSinceNow > 2.8 && -start.timeIntervalSinceNow < 4, "timeout and restore")
put("retry")
check(await desk.copy(begin()) != nil && board.string(forType: .string) == words, "retry after timeout")
var status: Int32 = 0
check(waitpid(-1, &status, WNOHANG) == -1 && errno == ECHILD, "reader not reaped")
print(failures.isEmpty ? "ok" : failures.joined(separator: ", "))
