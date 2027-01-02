// 白盒在临时目录编译真实助手。每次授权和数据访问都留下记录，不连接系统日历。
import Foundation

enum EKEntityType: String { case event, reminder }
enum EKAuthorizationStatus: String {
  case denied, restricted, notDetermined, writeOnly, fullAccess, unknown
  static let authorized = Self.fullAccess
}
typealias EKEventStoreRequestAccessCompletionHandler = (Bool, Error?) -> Void
enum EKSpan { case thisEvent }
enum EKEventStatus { case canceled, confirmed }
class EKCalendar { var title = "列表" }
class EKAlarm {
  init(relativeOffset: Double) {}
  init(absoluteDate: Date) {}
}
class EKCalendarItem {
  var title: String!
  var calendar: EKCalendar!
  var calendarItemIdentifier = "id"
  func addAlarm(_ alarm: EKAlarm) {}
  init(eventStore: EKEventStore) {}
}
class EKEvent: EKCalendarItem {
  var url: URL?, location: String?, notes: String?, eventIdentifier: String?, timeZone: TimeZone?
  var startDate: Date!, endDate: Date!
  var isAllDay = false
  var status = EKEventStatus.confirmed
}
class EKReminder: EKCalendarItem {
  var dueDateComponents: DateComponents?
  var isCompleted = false
}
class EKEventStore {
  static var grants = Set<EKEntityType>()
  static func authorizationStatus(for type: EKEntityType) -> EKAuthorizationStatus {
    if grants.contains(type) { return .fullAccess }
    return EKAuthorizationStatus(rawValue: ProcessInfo.processInfo.environment[type.rawValue]!)!
  }
  func requestAccess(to type: EKEntityType, completion: EKEventStoreRequestAccessCompletionHandler) {
    print("request", type.rawValue)
    Self.grants.insert(type)
    completion(true, nil)
  }
  func requestFullAccessToEvents(completion: EKEventStoreRequestAccessCompletionHandler) {
    requestAccess(to: .event, completion: completion)
  }
  func requestFullAccessToReminders(completion: EKEventStoreRequestAccessCompletionHandler) {
    requestAccess(to: .reminder, completion: completion)
  }
  func predicateForEvents(withStart: Date, end: Date, calendars: [EKCalendar]?) -> Int { print("event predicate"); return 0 }
  func events(matching: Int) -> [EKEvent] { print("event read"); return [] }
  func calendars(for type: EKEntityType) -> [EKCalendar] { print(type.rawValue, "lists"); return [] }
  func defaultCalendarForNewReminders() -> EKCalendar? { print("reminder default"); return EKCalendar() }
  var defaultCalendarForNewEvents: EKCalendar? { print("event default"); return EKCalendar() }
  func predicateForIncompleteReminders(withDueDateStarting: Date?, ending: Date?, calendars: [EKCalendar]?) -> Int {
    print("reminder predicate"); return 0
  }
  func fetchReminders(matching: Int, completion: ([EKReminder]?) -> Void) { print("reminder read"); completion([]) }
  func calendarItem(withIdentifier: String) -> EKCalendarItem? { print("reminder lookup"); return nil }
  func save(_ event: EKEvent, span: EKSpan, commit: Bool) throws { print("event save") }
  func save(_ reminder: EKReminder, commit: Bool) throws { print("reminder save") }
}

extension Notification.Name { static let EKEventStoreChanged = Notification.Name("EKEventStoreChanged") }

// 下面这些只在没有 AppKit 的机器（GitHub 的 Linux）上要：常驻部分用到的名字，什么也不做。
#if !canImport(AppKit)
import Glibc

// Glibc 里它是枚举，socket() 要的是整数。
let SOCK_STREAM = Int32(Glibc.SOCK_STREAM.rawValue)

extension ProcessInfo {
  struct ActivityOptions { static let userInitiatedAllowingIdleSystemSleep = ActivityOptions() }
  func beginActivity(options: ActivityOptions, reason: String) -> Int { 0 }
}
class NSWorkspace {
  static let shared = NSWorkspace()
  static let didWakeNotification = Notification.Name("NSWorkspaceDidWake")
  let notificationCenter = NotificationCenter()
}
class NSApplication {
  enum ActivationPolicy { case accessory }
  static let shared = NSApplication()
  func setActivationPolicy(_ policy: ActivationPolicy) {}
  func run() { dispatchMain() }
}
#endif
