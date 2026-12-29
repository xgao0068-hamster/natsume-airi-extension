import AppKit

final class FakeBoardItem {
    var values: [FakeBoard.PasteboardType: Data] = [:]
    var types: [FakeBoard.PasteboardType] { Array(values.keys) }
    var onRead: (() -> Void)?
    var readable = true

    func data(forType kind: FakeBoard.PasteboardType) -> Data? {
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

private let desk = Desk()
let board = FakeBoard.general
let words = "first\nsecond"
func manual() -> Bool { desk.write(words, expected: nil, snapshot: nil) != nil }
var failures: [String] = []
func check(_ result: Bool, _ name: String) {
    if !result { failures.append(name) }
}

board.pasteboardItems = nil
check(desk.save() == nil, "automatic copy requires readable items")
check(desk.write(words, expected: board.changeCount, snapshot: nil) == nil, "no automatic fallback")
check(manual() && board.text == words, "manual copy with unavailable items")

board.copy("old")
board.pasteboardItems?.first?.readable = false
check(desk.save() == nil, "automatic copy requires every type")
check(manual() && board.text == words, "manual copy with unreadable data")

for readable in [true, false] {
    board.copy("old")
    board.pasteboardItems?.first?.readable = readable
    board.pasteboardItems?.first?.onRead = { board.copy("new") }
    check(!manual() && board.text == "new", "copy during snapshot, readable \(readable)")
}

board.copy("old")
board.rejectNext = true
check(!manual() && board.text == "old", "restore after rejected manual copy")
check(manual() && board.text == words, "retry manual copy")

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
print(failures.isEmpty ? "ok" : failures.joined(separator: ", "))
