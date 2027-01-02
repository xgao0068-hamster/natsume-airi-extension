// 夏目读写提醒事项和日历：用系统的 EventKit（提醒事项 App 自己用的那套），不打开提醒事项 App。
// 包成一个没有窗口、不进 Dock 的小 .app（scripts/lib/build.ts 现编现签），扩展用 open -g -n 起：
// 这样系统把它当独立的 App 问权限（AIRI 自己的 Info.plist 没有提醒事项的说明，直接跑会被拒）。
//
// 起来后一直开着，连回扩展开的本机套接字：--connect 套接字路径 --token 口令。连接断了就退出。
// 消息格式见 docs/agenda-protocol.md。连上时、日历或提醒事项有变（EKEventStoreChanged）、跨日、
// 唤醒后、权限变了，都把完整名单推一遍。
//
// 命令（扩展发来的 args）：
//   today                                    今天到期 + 已过期 + 没日期的未完成项，附列表名和默认列表
//   add --title 名字 [--due "YYYY-MM-DD HH:MM" 或 "YYYY-MM-DD"] [--list 列表名]
//   addEvent --title 名字 --start "YYYY-MM-DD HH:MM" 或 "YYYY-MM-DD"（全天） [--minutes 多长，默认 60]
//            [--alert 提前几分钟提醒，默认 10，-1 不加] [--location 地点]      在默认日历里建一个日程（11-07 晚）
//   auth [--request] [--entity events|reminders]   查询权限；传 --request 时请求尚未授予的日历和提醒事项权限
//   complete --id 待办的 id                   把这条待办标成完成（id 是名单里的 calendarItemIdentifier；#180 待办卡的「完成」）。
//            [--due 截止时间（秒）]            已经是完成的也算成功（{ok:true, already:true}）；找不到（删了）是 notfound；
//                                            给了 --due 而现在的截止时间对不上（改了期、重复的到了下一次）是 changed，不标
//   refresh                                  重新打开 EventKit，把名单再推一遍
// 结果是 {ok:true, …} 或 {ok:false, error:"denied" / "nolist" / "bad" / "notfound" / "changed" / "save", detail}
#if canImport(AppKit)
import AppKit
#endif
import EventKit
import Foundation

func arg(_ args: [String], _ k: String) -> String? {
  guard let i = args.firstIndex(of: k), i + 1 < args.count else { return nil }
  return args[i + 1]
}

// ---- 连回扩展 ----

let launch = CommandLine.arguments
guard let socketPath = arg(launch, "--connect"), let token = arg(launch, "--token") else { exit(2) }

func connectBack(_ path: String) -> Int32? {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  if fd < 0 { return nil }
  var address = sockaddr_un()
  address.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8)
  let room = MemoryLayout.size(ofValue: address.sun_path)
  if bytes.count >= room { return nil }
  withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
  let size = socklen_t(MemoryLayout<sockaddr_un>.size)
  let done = withUnsafePointer(to: &address) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, size) }
  }
  return done == 0 ? fd : nil
}

signal(SIGPIPE, SIG_IGN)
guard let connection = connectBack(socketPath) else { exit(1) }

// 只在 work 队列上调：一行一条 JSON。写不出去就是对面没了。
func emit(_ obj: [String: Any]) {
  guard var data = try? JSONSerialization.data(withJSONObject: obj) else { return }
  data.append(0x0A)
  data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
    var offset = 0
    while offset < raw.count {
      let n = write(connection, raw.baseAddress!.advanced(by: offset), raw.count - offset)
      if n <= 0 { exit(0) }
      offset += n
    }
  }
}

// ---- EventKit ----

// 读写、推送都在这一个队列上
let work = DispatchQueue(label: "local.zhimo.natsume-events.work")
var store = EKEventStore()
let cal = Calendar.current

func requestAccess(to entity: EKEntityType) -> Bool {
  let sem = DispatchSemaphore(value: 0)
  var granted = false
  let complete: EKEventStoreRequestAccessCompletionHandler = { value, _ in
    granted = value
    sem.signal()
  }
  if #available(macOS 14, *) {
    if entity == .event {
      store.requestFullAccessToEvents(completion: complete)
    } else {
      store.requestFullAccessToReminders(completion: complete)
    }
  } else {
    store.requestAccess(to: entity, completion: complete)
  }
  sem.wait()
  return granted
}

func permission(_ entity: EKEntityType) -> String {
  let status = EKEventStore.authorizationStatus(for: entity)
  if #available(macOS 14, *) {
    if status == .fullAccess { return "full" }
    if status == .writeOnly { return "write" }
  } else if status == .authorized { return "full" }
  switch status {
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "undetermined"
  default: return "unknown"
  }
}

// 会议链接：先看日程自带的网址，再看地点、备注（遇到空白和中文标点就算链接到头了）
let meetRe = try! NSRegularExpression(pattern: "https://[^\\s<>\"'，。；、）】」]*(zoom\\.us|zoom\\.com\\.cn|teams\\.microsoft\\.com|teams\\.live\\.com|meet\\.google\\.com|meeting\\.tencent\\.com|voovmeeting\\.com)[^\\s<>\"'，。；、）】」]*", options: [.caseInsensitive])
func meetLink(_ e: EKEvent) -> (String, String)? {
  for s in [e.url?.absoluteString, e.location, e.notes] {
    guard let s = s, let m = meetRe.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)), let r = Range(m.range, in: s) else { continue }
    let link = String(s[r]).trimmingCharacters(in: CharacterSet(charactersIn: ".,;)）】>"))
    let l = link.lowercased()
    let kind = l.contains("zoom") ? "Zoom" : l.contains("teams") ? "Teams" : l.contains("meet.google") ? "Google Meet" : "腾讯会议"
    return (link, kind)
  }
  return nil
}

// 今明两天的全部日程，已经结束的也在里面
func eventItems() -> [[String: Any]] {
  let start = cal.startOfDay(for: Date())
  let end = cal.date(byAdding: .day, value: 2, to: start)!
  var items: [[String: Any]] = []
  for e in store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil)) {
    // 全天的按它自己时区的日期换成本机那天 0 点到第二天 0 点（订阅的节假日日历按 UTC 存，不换的话在 +8 区是早 8 点到次日早 8 点）
    var st = e.startDate!, en = e.endDate!
    if e.isAllDay {
      var tc = Calendar(identifier: .gregorian); tc.timeZone = e.timeZone ?? cal.timeZone
      let day = { (d: Date) in cal.date(from: tc.dateComponents([.year, .month, .day], from: d))! }
      st = day(e.startDate); en = cal.date(byAdding: .day, value: 1, to: day(e.endDate))!
    }
    if e.status == .canceled { continue }
    var o: [String: Any] = ["id": e.eventIdentifier ?? "", "title": e.title ?? "", "cal": e.calendar?.title ?? "",
      "start": Int(st.timeIntervalSince1970), "end": Int(en.timeIntervalSince1970), "allDay": e.isAllDay]
    if let loc = e.location, !loc.isEmpty { o["loc"] = loc }
    if let m = meetLink(e) { o["link"] = m.0; o["linkKind"] = m.1 }
    items.append(o)
  }
  items.sort { ($0["start"] as! Int) < ($1["start"] as! Int) }
  return items
}

func stamp(_ c: DateComponents?) -> (Date, Bool)? {
  guard let c = c, let d = cal.date(from: c) else { return nil }
  return (d, c.hour == nil)
}

// 读不出来是 nil
func reminderItems() -> [[String: Any]]? {
  let now = Date()
  let startOfToday = cal.startOfDay(for: now)
  let endOfToday = cal.date(byAdding: .day, value: 1, to: startOfToday)!
  var found: [[String: Any]]?
  let sem = DispatchSemaphore(value: 0)
  store.fetchReminders(matching: store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)) { rs in
    defer { sem.signal() }
    guard let reminders = rs else { return }
    var items: [[String: Any]] = []
    for r in reminders {
      var o: [String: Any] = ["id": r.calendarItemIdentifier, "title": r.title ?? "", "list": r.calendar?.title ?? ""]
      if let (d, allDay) = stamp(r.dueDateComponents) {
        if d >= endOfToday { continue }
        o["due"] = Int(d.timeIntervalSince1970)
        o["allDay"] = allDay
        o["overdue"] = allDay ? d < startOfToday : d < now
      }
      items.append(o)
    }
    found = items
  }
  sem.wait()
  return found
}

// ---- 推名单 ----

var told: [String] = []

// 只在 work 队列上调
func push() {
  let events = permission(.event), reminders = permission(.reminder)
  told = [events, reminders]
  var message: [String: Any] = ["type": "snapshot", "access": ["events": events, "reminders": reminders]]
  // 仅写入时 events(matching:) 本身也可能触发升级提示，先检查权限再访问数据。
  if events == "full" { message["events"] = eventItems() }
  if reminders == "full" {
    if let items = reminderItems() { message["reminders"] = items }
    // 读不出来就没有这份名单，之后也未必有变更通知：一分钟后再读一次
    else { work.asyncAfter(deadline: .now() + 60) { changed() } }
  }
  emit(message)
}

// 一次改动常常连着来好几个通知，并成一次推
var pushDue = false
func changed() {
  work.async {
    if pushDue { return }
    pushDue = true
    work.asyncAfter(deadline: .now() + 0.2) {
      pushDue = false
      push()
    }
  }
}

func reopen() {
  store = EKEventStore()
  push()
}

// ---- 命令 ----

func answer(_ args: [String]) -> [String: Any] {
  let command = args.first ?? ""
  if command == "auth" {
    let selected = arg(args, "--entity")
    var requests = 0
    for (name, entity) in [("events", EKEntityType.event), ("reminders", .reminder)] {
      if let selected = selected, name != selected { continue }
      let state = permission(entity)
      if args.contains("--request") && (state == "undetermined" || state == "write") {
        requests += 1
        _ = requestAccess(to: entity)
      }
    }
    return ["ok": true, "requests": requests, "events": permission(.event), "reminders": permission(.reminder)]
  }
  if command == "refresh" { return ["ok": true] }

  let entity: EKEntityType = command == "addEvent" ? .event : .reminder
  let state = permission(entity)
  if state != "full" && !(command == "addEvent" && state == "write") {
    return ["ok": false, "error": "denied", "detail": state]
  }

  switch command {
  case "today":
    let lists = store.calendars(for: .reminder)
    let defaultList = store.defaultCalendarForNewReminders()
    guard let items = reminderItems() else {
      let state = permission(.reminder)
      return ["ok": false, "error": state == "full" ? "read" : "denied", "detail": state]
    }
    return ["ok": true, "items": items, "lists": lists.map { $0.title }, "default": defaultList?.title ?? ""]

  case "addEvent":
    guard let title = arg(args, "--title"), !title.trimmingCharacters(in: .whitespaces).isEmpty else { return ["ok": false, "error": "bad", "detail": "没有标题"] }
    guard let startText = arg(args, "--start"), !startText.isEmpty else { return ["ok": false, "error": "bad", "detail": "没有开始时间"] }
    guard let calendar = store.defaultCalendarForNewEvents else { return ["ok": false, "error": "nolist", "detail": "没有默认日历"] }
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = .current
    let e = EKEvent(eventStore: store)
    e.title = title
    e.calendar = calendar
    f.dateFormat = "yyyy-MM-dd HH:mm"
    if let d = f.date(from: startText) {
      e.startDate = d
      e.endDate = d.addingTimeInterval(Double(Int(arg(args, "--minutes") ?? "") ?? 60) * 60)
    } else {
      f.dateFormat = "yyyy-MM-dd"
      guard let d = f.date(from: startText) else { return ["ok": false, "error": "bad", "detail": "时间看不懂：\(startText)"] }
      e.isAllDay = true
      e.startDate = d
      e.endDate = cal.date(byAdding: .day, value: 1, to: d)!
    }
    if let loc = arg(args, "--location"), !loc.isEmpty { e.location = loc }
    let alert = Int(arg(args, "--alert") ?? "") ?? 10
    if alert >= 0 && !e.isAllDay { e.addAlarm(EKAlarm(relativeOffset: Double(-alert * 60))) }
    do { try store.save(e, span: .thisEvent, commit: true) } catch { return ["ok": false, "error": "save", "detail": "\(error)"] }
    return ["ok": true, "access": state, "id": e.calendarItemIdentifier, "calendar": calendar.title,
            "start": Int(e.startDate.timeIntervalSince1970), "end": Int(e.endDate.timeIntervalSince1970), "allDay": e.isAllDay]

  case "add":
    guard let title = arg(args, "--title"), !title.trimmingCharacters(in: .whitespaces).isEmpty else { return ["ok": false, "error": "bad", "detail": "没有标题"] }
    let r = EKReminder(eventStore: store)
    r.title = title
    var fellBack = false
    if let name = arg(args, "--list"), !name.isEmpty {
      let lists = store.calendars(for: .reminder)
      if let c = lists.first(where: { $0.title == name }) ?? lists.first(where: { $0.title.contains(name) || name.contains($0.title) }) { r.calendar = c }
      else { fellBack = true }
    }
    if r.calendar == nil { r.calendar = store.defaultCalendarForNewReminders() }
    if r.calendar == nil { return ["ok": false, "error": "nolist"] }
    if let due = arg(args, "--due"), !due.isEmpty {
      let f = DateFormatter()
      f.locale = Locale(identifier: "en_US_POSIX")
      f.timeZone = .current
      f.dateFormat = "yyyy-MM-dd HH:mm"
      if let d = f.date(from: due) {
        r.dueDateComponents = cal.dateComponents([.year, .month, .day, .hour, .minute], from: d)
        r.addAlarm(EKAlarm(absoluteDate: d))       // 带时间的才响：和在 App 里设时间一样
      } else {
        f.dateFormat = "yyyy-MM-dd"
        guard let d = f.date(from: due) else { return ["ok": false, "error": "bad", "detail": "时间看不懂：\(due)"] }
        r.dueDateComponents = cal.dateComponents([.year, .month, .day], from: d)
      }
    }
    do { try store.save(r, commit: true) } catch { return ["ok": false, "error": "save", "detail": "\(error)"] }
    return ["ok": true, "id": r.calendarItemIdentifier, "list": r.calendar.title, "fellBack": fellBack]

  case "complete":
    // detail 里不放 id（待办的标识不进日志、不往外传）
    guard let id = arg(args, "--id"), !id.isEmpty else { return ["ok": false, "error": "bad", "detail": "没有 id"] }
    guard let r = store.calendarItem(withIdentifier: id) as? EKReminder else { return ["ok": false, "error": "notfound"] }
    if r.isCompleted { return ["ok": true, "already": true] }
    // 给了 --due（卡上记的截止时间，名单给的那个秒数）：现在的截止时间对不上就不标（卡开着时改了期、重复的已经跳到下一次，#261 验收）
    if let dueText = arg(args, "--due") {
      let current = stamp(r.dueDateComponents).map { Int($0.0.timeIntervalSince1970) }
      if Int(dueText) == nil || current != Int(dueText) { return ["ok": false, "error": "changed"] }
    }
    r.isCompleted = true                                   // EventKit 同时记上完成时间（completionDate）
    do { try store.save(r, commit: true) } catch { return ["ok": false, "error": "save", "detail": "\(error)"] }
    return ["ok": true]

  default:
    return ["ok": false, "error": "bad", "detail": "不认识的命令"]
  }
}

func handle(_ line: Data) {
  guard let request = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any],
        let id = request["id"] as? Int, let args = request["args"] as? [String] else { return }
  var reply = answer(args)
  reply["type"] = "reply"
  reply["id"] = id
  emit(reply)
  // 权限要过、改过东西、对面让重读：马上推一份新的
  switch args.first ?? "" {
  case "auth": if args.contains("--request") { reopen() }
  case "refresh": reopen()
  case "add", "addEvent", "complete": push()
  default: break
  }
}

work.async {
  emit(["type": "hello", "token": token])
  push()
}

// 读命令单独一个线程：连接一断马上退出，哪怕 work 队列正等着系统弹框
Thread.detachNewThread {
  var buffer = Data()
  let size = 4096
  var chunk = [UInt8](repeating: 0, count: size)
  while true {
    let n = read(connection, &chunk, size)
    if n <= 0 { exit(0) }
    buffer.append(contentsOf: chunk[0..<n])
    while let end = buffer.firstIndex(of: 0x0A) {
      let line = Data(buffer[buffer.startIndex..<end])
      buffer = Data(buffer[buffer.index(after: end)...])
      work.async { handle(line) }
    }
  }
}

// object 传 nil：换过 store 之后照样收得到
NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: nil, queue: nil) { _ in changed() }
NotificationCenter.default.addObserver(forName: .NSCalendarDayChanged, object: nil, queue: nil) { _ in changed() }
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { _ in changed() }

// 权限改了系统不发通知，只能自己看：authorizationStatus 是本地查询，不读数据
let permissionTimer = DispatchSource.makeTimerSource(queue: work)
permissionTimer.schedule(deadline: .now() + 2, repeating: 2)
permissionTimer.setEventHandler {
  if [permission(.event), permission(.reminder)] != told { reopen() }
}
permissionTimer.resume()

// 一直开着的后台 App 会被 App Nap 压住定时器和通知；这样不压，也不拦系统睡眠
let activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "watching reminders and calendar")

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
application.run()
