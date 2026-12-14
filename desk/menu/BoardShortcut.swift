import AppKit
import Carbon.HIToolbox

struct ShortcutPreference: Decodable, Equatable {
  let enabled: Bool
  let modifiers: String
  let key: String
  static let standard = Self(enabled: true, modifiers: "option", key: "K")

  private static let keyCodes: [String: Int] = [
    "A": kVK_ANSI_A, "B": kVK_ANSI_B, "C": kVK_ANSI_C, "D": kVK_ANSI_D,
    "E": kVK_ANSI_E, "F": kVK_ANSI_F, "G": kVK_ANSI_G, "H": kVK_ANSI_H,
    "I": kVK_ANSI_I, "J": kVK_ANSI_J, "K": kVK_ANSI_K, "L": kVK_ANSI_L,
    "M": kVK_ANSI_M, "N": kVK_ANSI_N, "O": kVK_ANSI_O, "P": kVK_ANSI_P,
    "Q": kVK_ANSI_Q, "R": kVK_ANSI_R, "S": kVK_ANSI_S, "T": kVK_ANSI_T,
    "U": kVK_ANSI_U, "V": kVK_ANSI_V, "W": kVK_ANSI_W, "X": kVK_ANSI_X,
    "Y": kVK_ANSI_Y, "Z": kVK_ANSI_Z, "0": kVK_ANSI_0, "1": kVK_ANSI_1,
    "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5,
    "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
  ]
  private static let combinations: [String: (Int, String)] = [
    "option": (optionKey, "⌥⌘"),
    "shift": (shiftKey, "⇧⌘"),
    "control": (controlKey, "⌃⌘"),
    "optionShift": (optionKey | shiftKey, "⌥⇧⌘"),
    "controlOption": (controlKey | optionKey, "⌃⌥⌘"),
    "controlShift": (controlKey | shiftKey, "⌃⇧⌘"),
    "controlOptionShift": (controlKey | optionKey | shiftKey, "⌃⌥⇧⌘"),
  ]

  var binding: (keyCode: UInt32, modifiers: UInt32)? {
    guard enabled, let code = Self.keyCodes[key], let (mask, _) = Self.combinations[modifiers]
    else { return nil }
    return (UInt32(code), UInt32(cmdKey | mask))
  }

  var label: String? {
    guard binding != nil else { return nil }
    return Self.combinations[modifiers]?.1.appending(key)
  }
}

// Reserve the chord only while the desktop client is active. No keyboard event tap.
final class BoardShortcut {
  private var key: EventHotKeyRef?
  private var handler: EventHandlerRef?
  private var observer: NSObjectProtocol?
  private var lastPress = -Double.infinity
  private var shortcut = EventHotKeyID(signature: 0x5444_534B, id: 1)
  private(set) var preference = ShortcutPreference.standard
  var currentApp: () -> String? = { NSWorkspace.shared.frontmostApplication?.bundleIdentifier }
  var open: () -> Void = {}
  var changed: () -> Void = {}
  private(set) var error: OSStatus = noErr
  var active: Bool { key != nil }

  func start() {
    var event = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    error = InstallEventHandler(
      GetApplicationEventTarget(),
      { _, event, data in
        guard let data, let event else { return OSStatus(eventNotHandledErr) }
        let owner = Unmanaged<BoardShortcut>.fromOpaque(data).takeUnretainedValue()
        var id = EventHotKeyID()
        guard
          GetEventParameter(
            event, EventParamName(kEventParamDirectObject),
            EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            == noErr,
          id.signature == owner.shortcut.signature, id.id == owner.shortcut.id
        else { return OSStatus(eventNotHandledErr) }
        owner.press()
        return noErr
      }, 1, &event, Unmanaged.passUnretained(self).toOpaque(), &handler)
    guard error == noErr else {
      changed()
      return
    }
    observer = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { [weak self] _ in self?.sync() }
    sync()
  }

  @discardableResult
  private func unregister() -> Bool {
    if let key {
      error = UnregisterEventHotKey(key)
      guard error == noErr else { return false }
      self.key = nil
    }
    return true
  }

  func update(_ new: ShortcutPreference) {
    guard new != preference else { return }
    guard unregister() else {
      changed()
      return
    }
    shortcut.id &+= 1
    preference = new
    sync()
    changed()
  }

  func sync() {
    guard handler != nil else { return }
    if currentApp() == "com.openai.codex", let binding = preference.binding {
      guard key == nil else { return }
      error = RegisterEventHotKey(
        binding.keyCode, binding.modifiers, shortcut, GetApplicationEventTarget(), 0, &key)
    } else {
      let wasActive = active
      guard unregister() else {
        changed()
        return
      }
      guard wasActive else { return }
    }
    changed()
  }

  private func press() {
    guard active, currentApp() == "com.openai.codex" else { return }
    let now = ProcessInfo.processInfo.systemUptime
    guard now - lastPress > 0.45 else { return }
    lastPress = now
    open()
  }

  func stop() {
    if let observer { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
    if let key { UnregisterEventHotKey(key) }
    if let handler { RemoveEventHandler(handler) }
    observer = nil
    key = nil
    handler = nil
  }

  static func test() {
    let hotkey = BoardShortcut()
    var app = "other"
    var hits = 0
    hotkey.currentApp = { app }
    hotkey.open = { hits += 1 }
    hotkey.start()
    defer { hotkey.stop() }
    precondition(!hotkey.active && hotkey.error == noErr)
    app = "com.openai.codex"
    hotkey.sync()
    guard hotkey.active else {
      print("⌥⌘K unavailable", hotkey.error)
      return
    }
    var event: EventRef?
    var id = hotkey.shortcut
    precondition(
      CreateEvent(
        nil, OSType(kEventClassKeyboard), UInt32(kEventHotKeyPressed), GetCurrentEventTime(), 0,
        &event) == noErr)
    defer { ReleaseEvent(event) }
    precondition(
      SetEventParameter(
        event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
        MemoryLayout<EventHotKeyID>.size, &id) == noErr)
    for _ in 0..<2 {
      precondition(SendEventToEventTarget(event, GetApplicationEventTarget()) == noErr)
    }
    precondition(hits == 1)
    let alternate = ShortcutPreference(enabled: true, modifiers: "controlOptionShift", key: "7")
    precondition(alternate.binding?.keyCode == UInt32(kVK_ANSI_7))
    hotkey.update(alternate)
    precondition(hotkey.preference.label == "⌃⌥⇧⌘7")
    precondition(hotkey.active || hotkey.error != noErr)
    precondition(
      SendEventToEventTarget(event, GetApplicationEventTarget()) == OSStatus(eventNotHandledErr))
    hotkey.update(.init(enabled: false, modifiers: "option", key: "K"))
    precondition(!hotkey.active && hotkey.preference.label == nil)
    hotkey.update(.standard)
    precondition(hotkey.active)
    app = "other"
    hotkey.sync()
    precondition(!hotkey.active)
    print("⌥⌘K registration, dispatch, repeat suppression and release OK")
  }
}

// Use the desktop client's navigation order, never conversation activity or unread order.
// Read only on a shortcut press. No history, message contents or IDs are persisted.
enum BoardNavigation {
  private static let marker = Data(
    " [electron-message-handler] IAB_LIFECYCLE received browser sidebar owner sync ".utf8)
  private static let board = "/mcp-app/codex-task-desk/desk_open"

  static func previous(in data: Data) -> String? {
    var window: Substring?
    var end = data.endIndex
    while let hit = data.range(of: marker, options: .backwards, in: data.startIndex..<end) {
      end = hit.lowerBound
      let line = String(
        decoding: data[hit.upperBound...].prefix(2048).prefix(while: { $0 != 10 }), as: UTF8.self)
      let fields = line.split(separator: " ")
      guard let w = fields.first(where: { $0.hasPrefix("windowId=") }),
        let raw = fields.first(where: { $0.hasPrefix("ownerRoutePath=") })
      else { return nil }
      let path = raw.dropFirst("ownerRoutePath=".count).prefix(while: { $0 != "?" && $0 != "#" })
      if window == nil {
        guard path == board || path.hasPrefix(board + "/") else { return nil }
        window = w
      }
      guard window == w, path.hasPrefix("/local/") else { continue }
      let id = String(path.dropFirst(7))
      if UUID(uuidString: id) != nil { return id }
    }
    return nil
  }

  static func target(for app: NSRunningApplication) -> String? {
    guard app.bundleIdentifier == "com.openai.codex", let launched = app.launchDate else {
      return nil
    }
    let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
      "Library/Logs/com.openai.codex")
    let fmt = DateFormatter()
    fmt.locale = Locale(identifier: "en_US_POSIX")
    fmt.dateFormat = "yyyy/MM/dd"
    let now = Date()
    var days = Set<String>()
    for zone in [TimeZone.current, TimeZone(secondsFromGMT: 0)!] {
      fmt.timeZone = zone
      for date in [now, now.addingTimeInterval(-86400), launched] {
        days.insert(fmt.string(from: date))
      }
    }
    let pattern = "-\(app.processIdentifier)-t0-"
    var files = [(URL, Date)]()
    for day in days {
      let directory = root.appendingPathComponent(day)
      let urls =
        (try? FileManager.default.contentsOfDirectory(
          at: directory,
          includingPropertiesForKeys: [
            .contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey,
          ])) ?? []
      for url in urls
      where url.lastPathComponent.hasPrefix("codex-desktop-")
        && url.lastPathComponent.contains(pattern) && url.pathExtension == "log"
      {
        guard
          let attrs = try? url.resourceValues(forKeys: [
            .contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey,
          ]), attrs.isRegularFile == true, attrs.isSymbolicLink == false,
          let modified = attrs.contentModificationDate, modified >= launched
        else { continue }
        files.append((url, modified))
      }
    }
    var log = Data()
    let limit = 4 * 1024 * 1024
    for (file, _) in files.sorted(by: { $0.1 > $1.1 }).prefix(3) {
      guard let handle = try? FileHandle(forReadingFrom: file) else { return nil }
      defer { try? handle.close() }
      do {
        let size = try handle.seekToEnd()
        let count = min(limit - log.count, Int(size))
        try handle.seek(toOffset: size - UInt64(count))
        guard let chunk = try handle.read(upToCount: count) else { continue }
        log.insert(contentsOf: chunk, at: 0)
        if log.count >= limit { break }
      } catch { return nil }
    }
    return previous(in: log)
  }

  static func test() {
    let id = "11111111-2222-4333-8444-555555555555"
    func row(_ path: String, _ window: Int = 2) -> String {
      "2026-12-07T07:48:07.783Z info [electron-message-handler] IAB_LIFECYCLE received browser sidebar owner sync browserTabId=null conversationId=client-new-thread:abc originWebContentsId=2 ownerRoutePath=\(path) windowId=\(window)\n"
    }
    let chat = row("/local/" + id)
    let desk = row(board)
    let other = row("/local/" + UUID().uuidString, 3)
    precondition(previous(in: Data(chat.utf8)) == nil)
    precondition(previous(in: Data((chat + desk + desk).utf8)) == id)
    precondition(previous(in: Data((chat + other + row(board + "/inbox")).utf8)) == id)
    precondition(previous(in: Data((other + desk).utf8)) == nil)
    precondition(previous(in: Data((chat + desk + chat).utf8)) == nil)
    precondition(previous(in: Data((chat + row("/mcp-app/other/desk_open")).utf8)) == nil)
    precondition(previous(in: Data((row("/local/invalid") + desk).utf8)) == nil)
    print("board toggle navigation OK")
  }
}
