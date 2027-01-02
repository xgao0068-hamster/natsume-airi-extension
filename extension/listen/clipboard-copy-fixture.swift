import AppKit

// Insert Desk here

private let desk = Desk()
let board = testBoard()
defer { board.releaseGlobally() }
let words = "first\nsecond"
var failures: [String] = []
func check(_ result: Bool, _ name: String) {
    if !result { failures.append(name) }
}

private func command(_ fields: [String: Any]) -> Command {
    let line = try! JSONSerialization.data(withJSONObject: fields)
    return try! JSONDecoder().decode(Command.self, from: line)
}

// What the extension sends: the panel as it is drawn, its close, and a click on 复制.
private func draw(_ panel: Int, buttons: Bool = true) {
    desk.follow(command(["do": "pending", "panel": panel, "buttons": buttons]))
}

private func closePanel() {
    desk.follow(command(["do": "pendingClose", "fade": true]))
}

private func request(_ panel: Int, seconds: Double = 3) -> Command {
    command(["do": "copy", "panel": panel, "text": words, "deadline": Date().timeIntervalSince1970 + seconds])
}

board.clearContents()
precondition(board.setString("old", forType: .string))

func refused(_ name: String, _ write: () -> Bool) {
    let before = board.changeCount
    check(!write() && board.changeCount == before && board.string(forType: .string) == "old", name)
}

refused("no panel") { desk.copy(request(1)) }

draw(1)
private let beforeClose = request(1)
closePanel()
refused("closed before the request came") { desk.copy(beforeClose) }

draw(2)
private let beforeCancel = request(2)
desk.follow(nil)
refused("取消 clicked before the request came") { desk.copy(beforeCancel) }

draw(3)
private let beforeReplace = request(3)
draw(4)
refused("replaced by the next panel") { desk.copy(beforeReplace) }
refused("another panel's number") { desk.copy(request(-1)) }

// The request waited behind something slow on the main thread.
private let late = request(4, seconds: 0.05)
Thread.sleep(forTimeInterval: 0.1)
refused("expired while it waited") { desk.copy(late) }
refused("expired when sent") { desk.copy(request(4, seconds: -1)) }

draw(4, buttons: false)
refused("the panel has no buttons") { desk.copy(request(4)) }

// A helper that was started again shows no panel.
draw(5)
private let restarted = Desk()
refused("after a restart") { restarted.copy(request(5)) }

let before = board.changeCount
check(desk.copy(request(5)) && board.changeCount == before + 1 && board.string(forType: .string) == words
      && board.pasteboardItems?.count == 1, "one click writes the whole text once")
print(failures.isEmpty ? "ok" : failures.joined(separator: ", "))
