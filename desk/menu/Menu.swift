import AppKit
import ServiceManagement
import SwiftUI
import UserNotifications

struct Entry: Codable, Identifiable {
  let id: String
  let task: String
  let name: String
  let state: String
  let turn: String
  let at: Double
  var sideNumber: Int? = nil
  var target: String? = nil
  var revision: String? = nil
  var key: String { id + "/" + turn + "/" + state + (revision.map { "/" + $0 } ?? "") }
  var group: Int {
    switch state {
    case "执行失败", "已中断": return 0
    case "待用户输入", "待操作确认": return 1
    case "结束未读": return 2
    default: return 3
    }
  }
  var symbol: String {
    switch state {
    case "已中断": return "pause.circle"
    case "执行失败": return "exclamationmark.circle"
    case "待操作确认": return "hand.raised"
    case "待用户输入": return "questionmark.circle"
    case "结束未读": return "envelope"
    default: return "arrow.triangle.2.circlepath"
    }
  }
  var tint: Color { [Color.red, .orange, .blue, .mint][group] }
}
// Scope each dismissal to one chat, turn and exception. Keep titles out of preferences.
struct Dismissals {
  private(set) var keys: [String]
  init(_ saved: [String]) { keys = Array(saved.suffix(1024)) }
  private func token(_ item: Entry) -> String {
    item.turn.isEmpty ? item.key + "/" + String(item.at) : item.key
  }
  func visible(_ items: [Entry]) -> [Entry] {
    guard !keys.isEmpty else { return items }
    let hidden = Set(keys)
    return items.filter { $0.group != 0 || !hidden.contains(token($0)) }
  }
  mutating func ignore(_ item: Entry) {
    guard item.group == 0 else { return }
    let key = token(item)
    if !keys.contains(key) {
      keys.append(key)
      if keys.count > 1024 { keys.removeFirst() }
    }
  }
}
struct Snapshot: Decodable {
  let items: [Entry]
  let alerts: [Entry]
  let connected: Bool
  let shortcut: ShortcutPreference?
  let error: Bool
}
let groupNames = ["执行异常", "等待决策", "结束未读", "执行中"]
let market = Bundle.main.object(forInfoDictionaryKey: "DeskMarket") as? String ?? "task-desk-local"
let baseURL = "codex://mcp-app/codex-task-desk%40" + market + "/desk_open"
let prefs = UserDefaults.standard
let center = UNUserNotificationCenter.current()

func quiet(_ hour: Int, _ start: Int, _ end: Int) -> Bool {
  start > end ? (hour >= start || hour < end) : (hour >= start && hour < end)
}
func icon(_ size: CGFloat, _ dot: NSColor? = nil, app: Bool = false) -> NSImage {
  let image = NSImage(size: NSSize(width: size, height: size), flipped: false) { bounds in
    let unit = size / 20
    if app {
      let base = NSBezierPath(
        roundedRect: bounds.insetBy(dx: unit * 1.5, dy: unit * 1.5), xRadius: 4 * unit,
        yRadius: 4 * unit)
      NSGradient(
        starting: NSColor(calibratedRed: 0.39, green: 0.60, blue: 0.98, alpha: 1),
        ending: NSColor(calibratedRed: 0.22, green: 0.29, blue: 0.78, alpha: 1))?.draw(
          in: base, angle: -90)
    }
    let scale = app ? unit * 0.61 : unit
    let pad = (size - 20 * scale) / 2
    func pt(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
      NSPoint(x: pad + x * scale, y: pad + y * scale)
    }
    let rect = NSRect(origin: pt(1.8, 2.7), size: NSSize(width: 16.4 * scale, height: 14.6 * scale))
    let path = NSBezierPath(roundedRect: rect, xRadius: 3 * scale, yRadius: 3 * scale)
    path.lineWidth = 1.65 * scale
    path.lineCapStyle = .round
    for (x, y) in [(6.0, 7.5), (10, 10.25), (14, 6.5)] {
      path.move(to: pt(x, 13.5))
      path.line(to: pt(x, y))
    }
    (app ? NSColor.white : NSColor.labelColor).setStroke()
    path.stroke()
    if let dot = dot {
      NSGraphicsContext.saveGraphicsState()
      let ring = NSBezierPath(
        ovalIn: NSRect(x: 12.1 * unit, y: 12.1 * unit, width: 8.1 * unit, height: 8.1 * unit))
      NSGraphicsContext.current?.compositingOperation = .clear
      ring.fill()
      NSGraphicsContext.restoreGraphicsState()
      dot.setFill()
      NSBezierPath(
        ovalIn: NSRect(x: 13.2 * unit, y: 13.2 * unit, width: 6.2 * unit, height: 6.2 * unit)
      ).fill()
    }
    return true
  }
  image.isTemplate = !app && dot == nil
  return image
}

final class Model: ObservableObject {
  @Published var shortcutFailed = false
  @Published var shortcutLabel = ShortcutPreference.standard.label
  @Published var items: [Entry] = []
  @Published var status = "正在同步"
  @Published var auth = "正在检查"
  @Published var settings = false
  @Published var running = true
  @Published var problem = ""
  @Published var login = SMAppService.mainApp.status == .enabled
  func updateLogin(_ enabled: Bool) {
    do {
      if enabled {
        try SMAppService.mainApp.register()
      } else {
        try SMAppService.mainApp.unregister()
      }
      login = SMAppService.mainApp.status == .enabled
      problem = SMAppService.mainApp.status == .requiresApproval ? "请在系统设置的登录项中允许 Task Desk。" : ""
    } catch { problem = "无法更改登录项，请在系统设置中检查。" }
  }
  var close: () -> Void = {}
  var refresh: () -> Void = {}
  var test: () -> Void = {}
  var ignore: (Entry) -> Void = { _ in }
  var didRead: (String, String) -> Void = { _, _ in }
  func open(_ id: String? = nil, inbox: Bool = false) {
    let target =
      id.flatMap { UUID(uuidString: $0) != nil ? "codex://threads/" + $0 : nil } ?? baseURL
      + (inbox ? "/inbox?event=" + UUID().uuidString : "")
    if let url = URL(string: target), NSWorkspace.shared.open(url) {
      if let id, let item = items.first(where: { $0.id == id && $0.state == "结束未读" }),
        let revision = item.revision {
        didRead(id, revision)
      }
      close()
    } else {
      problem = "无法打开 Codex，请检查桌面端安装。"
    }
  }
}

struct ChatRow: View {
  let entry: Entry
  let ignore: () -> Void
  let action: () -> Void
  @State var hover = false
  @AppStorage("compact") var compact = false
  var body: some View {
    HStack(spacing: 0) {
      Button(action: action) {
        HStack(spacing: 10) {
          Image(systemName: entry.symbol).frame(width: 17).foregroundStyle(
            hover ? Color.white : entry.tint)
          VStack(alignment: .leading, spacing: 2) {
            Text(entry.task + (compact ? (entry.sideNumber.map { " · 侧边 " + String($0) } ?? "") : "")).font(.system(size: 13, weight: .medium)).lineLimit(1)
            if !compact {
              Text(entry.name).font(.system(size: 11.5)).foregroundStyle(
                hover ? Color.white.opacity(0.86) : Color.secondary
              ).lineLimit(1)
            }
          }
          Spacer(minLength: 2)
          if hover {
            Image(systemName: "arrow.up.right")
          } else {
            Text(Date(timeIntervalSince1970: entry.at / 1000), style: .relative).font(
              .system(size: 11)
            ).foregroundStyle(.secondary).lineLimit(1).frame(maxWidth: 77, alignment: .trailing)
          }
        }.padding(.horizontal, 10).padding(.vertical, 6).contentShape(Rectangle())
      }.buttonStyle(.plain).help(entry.state + " · " + entry.task + "\n" + entry.name)
      if entry.group == 0 && hover {
        Button(action: ignore) {
          Image(systemName: "xmark.circle.fill").font(.system(size: 15))
            .frame(width: 28, height: 28).contentShape(Rectangle())
        }.buttonStyle(.plain).padding(.trailing, 4)
          .accessibilityLabel("忽略本次异常").help("忽略本次异常，保留任务和会话")
      }
    }.background(
      hover ? Color.accentColor : Color.clear, in: RoundedRectangle(cornerRadius: 6)
    ).foregroundStyle(hover ? Color.white : Color.primary).onHover { hover = $0 }
  }
}

struct MenuView: View {
  @ObservedObject var model: Model
  @AppStorage("enabled") var enabled = true
  @AppStorage("sound") var sound = false
  @AppStorage("private") var privacy = false
  @AppStorage("only") var only = false
  @AppStorage("showInterrupted") var showInterrupted = true
  @AppStorage("interrupt") var interrupt = true
  @AppStorage("quiet") var quietEnabled = false
  @AppStorage("start") var start = 22
  @AppStorage("end") var end = 8
  @AppStorage("compact") var compact = false
  @AppStorage("count") var count = true
  @AppStorage("color") var color = true
  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      if model.settings {
        Button {
          model.settings = false
          model.refresh()
        } label: {
          Label("偏好设置", systemImage: "chevron.left").font(.headline)
        }.buttonStyle(.plain).padding(8)
        Divider()
        VStack(alignment: .leading, spacing: 10) {
          Text("菜单栏").font(.caption).foregroundStyle(.secondary)
          Toggle("登录时启动", isOn: Binding(get: { model.login }, set: { model.updateLogin($0) }))
          Toggle("显示待处理会话数", isOn: $count)
          Toggle("按优先级显示彩色圆点", isOn: $color)
          Toggle("显示已中断的会话", isOn: $showInterrupted).onChange(of: showInterrupted) { _ in
            model.refresh()
          }
          Toggle("紧凑显示", isOn: $compact)
          Divider()
          HStack {
            Text("系统通知").font(.headline)
            Spacer()
            Text(model.auth).foregroundStyle(.secondary).font(.caption)
          }
          Toggle("开启智能合并通知", isOn: $enabled)
          Toggle("仅提醒等待决策和执行异常", isOn: $only)
          Toggle("提醒已中断的会话", isOn: $interrupt)
          Toggle("通知声音", isOn: $sound)
          Toggle("隐藏通知中的任务名和会话名", isOn: $privacy)
          Toggle("定时免打扰", isOn: $quietEnabled)
          if quietEnabled {
            HStack {
              Picker("从", selection: $start) {
                ForEach(0..<24) { h in Text(String(format: "%02d:00", h)).tag(h) }
              }
              Picker("到", selection: $end) {
                ForEach(0..<24) { h in Text(String(format: "%02d:00", h)).tag(h) }
              }
            }
            if start == end { Text("起止时间相同时不启用免打扰").font(.caption) }
          }
          Text("普通未读在 30 秒内合并。等待决策和异常优先通知。").font(.caption).foregroundStyle(.secondary)
          HStack {
            Button("系统通知设置") {
              if let url = URL(
                string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")
              {
                NSWorkspace.shared.open(url)
              }
            }
            Button("测试通知") { model.test() }
          }
        }.padding(9)
      } else {
        Button {
          model.open()
        } label: {
          HStack(spacing: 9) {
            Image(nsImage: icon(25, app: true))
            Text("任务工作台").font(.system(size: 14, weight: .semibold))
            Spacer()
            if let label = model.shortcutLabel {
              Text(model.shortcutFailed ? label + " 不可用" : "打开看板  " + label)
                .font(.caption).foregroundStyle(.secondary)
                .help(model.shortcutFailed ? "快捷键可能已被占用。请在工作台设置中修改。" : "在 ChatGPT 中打开看板，再按一次返回上一个会话")
            }
            Image(systemName: "arrow.up.right").font(.caption)
          }
          .padding(.horizontal, 9).frame(height: 37).contentShape(Rectangle())
        }.buttonStyle(.plain)
        Divider()
        if model.items.isEmpty {
          Text(model.status == "正在同步" ? "正在读取本地看板…" : "暂无需要关注的会话").foregroundStyle(.secondary)
            .frame(maxWidth: .infinity).padding(16)
        } else {
          ScrollView {
            VStack(alignment: .leading, spacing: 2) {
              ForEach(0..<4) { k in
                let group = model.items.filter { $0.group == k }
                if !group.isEmpty {
                  Button {
                    if k == 3 { model.running.toggle() } else { model.open(inbox: true) }
                  } label: {
                    HStack {
                      Text(groupNames[k])
                      Spacer()
                      Text(String(group.count))
                      if k == 3 {
                        Image(systemName: model.running ? "chevron.down" : "chevron.right")
                      }
                    }.font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary).padding(
                      .horizontal, 10
                    ).padding(.vertical, 4).contentShape(Rectangle())
                  }.buttonStyle(.plain)
                  if k != 3 || model.running {
                    ForEach(group) { item in
                      ChatRow(entry: item, ignore: { model.ignore(item) }) { model.open(item.target ?? item.id) }
                    }
                  }
                  Divider().padding(.vertical, 2)
                }
              }
            }
          }.frame(height: listHeight)
        }
        HStack {
          Button {
            model.settings = true
            model.refresh()
          } label: {
            Label("偏好设置…", systemImage: "slider.horizontal.3")
          }.buttonStyle(.plain)
          Spacer()
          Text(model.status).font(.caption).foregroundStyle(.secondary)
        }.padding(.horizontal, 10).padding(.vertical, 5)
        Button {
          NSApp.terminate(nil)
        } label: {
          Label("退出菜单栏助手", systemImage: "power")
        }.buttonStyle(.plain).padding(.horizontal, 10).padding(.vertical, 5)
      }
      if !model.problem.isEmpty {
        Text(model.problem).font(.caption).foregroundStyle(.orange).padding(.horizontal, 8)
      }
    }.padding(7).frame(width: 349).fixedSize(horizontal: false, vertical: true)
  }
  var listHeight: CGFloat {
    let groups = Set(model.items.map { $0.group }).count
    let n = model.items.filter { $0.group != 3 || model.running }.count
    let available = (NSScreen.main?.visibleFrame.height ?? 760) - 190
    return min(500, max(100, available), CGFloat(n * (compact ? 32 : 47) + groups * 35 + 4))
  }
}

@main
final class Agent: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  let shortcut = BoardShortcut()
  let model = Model()
  var bar: NSStatusItem!
  let popup = NSPopover()
  var process: Process?
  var pipe: Pipe?
  var input: Pipe?
  var stopping = false
  var buffer = Data()
  var last = Date()
  var latestItems: [Entry] = []
  var dismissed = Dismissals(prefs.stringArray(forKey: "dismissedExceptions") ?? [])
  var snoozes = [String: (Date, Set<String>)]()
  var delivered = [String: Set<String>]()
  var notificationError = ""
  var permitted = false
  var testStatus = "idle"
  var pendingTest = CommandLine.arguments.contains("--test-notification")
  var statusDir: URL {
    FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
      "Library/Application Support/Task Desk Menu", isDirectory: true)
  }
  static func main() {
    if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--icon" {
      let image = icon(1024, app: true)
      let rep = NSBitmapImageRep(data: image.tiffRepresentation!)!
      try! rep.representation(using: .png, properties: [:])!.write(
        to: URL(fileURLWithPath: CommandLine.arguments[2]))
      return
    }
    if CommandLine.arguments.contains("--self-test") {
      BoardNavigation.test()
      BoardShortcut.test()
      precondition(
        quiet(23, 22, 8) && quiet(7, 22, 8) && !quiet(8, 22, 8) && !quiet(12, 22, 8)
          && !quiet(12, 12, 12))
      precondition(quiet(9, 9, 17) && !quiet(18, 9, 17))
      func sample(_ id: String, _ turn: String, _ state: String, _ at: Double = 0) -> Entry {
        Entry(id: id, task: "task", name: "chat", state: state, turn: turn, at: at)
      }
      let stopped = sample("a", "1", "已中断")
      let other = sample("b", "1", "已中断")
      let failure = sample("a", "1", "执行失败")
      let running = sample("a", "2", "执行中")
      var log = Dismissals([])
      log.ignore(stopped)
      log.ignore(stopped)
      log.ignore(running)
      precondition(log.keys.count == 1)
      let restored = Dismissals(log.keys)
      precondition(
        restored.visible([stopped, other, failure, running, sample("a", "2", "已中断")]).map { $0.key }
          == [other.key, failure.key, running.key, "a/2/已中断"])
      log.ignore(failure)
      precondition(log.visible([stopped, failure]).isEmpty)
      log.ignore(sample("c", "", "执行失败", 1))
      precondition(log.visible([sample("c", "", "执行失败", 2)]).count == 1)
      print("quiet hours and per-turn dismissal OK")
      return
    }
    let app = NSApplication.shared
    let agent = Agent()
    app.delegate = agent
    app.setActivationPolicy(.accessory)
    withExtendedLifetime(agent) { app.run() }
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    prefs.register(defaults: [
      "enabled": true, "count": true, "color": true, "interrupt": true, "showInterrupted": true,
      "start": 22, "end": 8,
    ])
    bar = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    bar.button?.target = self
    bar.button?.action = #selector(toggle)
    popup.behavior = .transient
    popup.animates = false
    popup.contentViewController = NSHostingController(rootView: MenuView(model: model))
    model.didRead = { [weak self] id, revision in
      guard let self, self.process?.isRunning == true, let pipe = self.input,
        var data = try? JSONEncoder().encode(["id": id, "revision": revision]) else { return }
      data.append(10)
      try? pipe.fileHandleForWriting.write(contentsOf: data)
    }
    model.close = { [weak self] in self?.popup.performClose(nil) }
    model.refresh = { [weak self] in
      self?.permission()
      self?.refreshItems()
    }
    model.ignore = { [weak self] item in
      guard let self, item.group == 0 else { return }
      self.dismissed.ignore(item)
      prefs.set(self.dismissed.keys, forKey: "dismissedExceptions")
      self.refreshItems()
    }
    model.test = { [weak self] in self?.send([], test: true) }
    updateIcon()
    shortcut.open = { [weak self] in
      guard let app = NSWorkspace.shared.frontmostApplication,
        app.bundleIdentifier == "com.openai.codex" else { return }
      let target = BoardNavigation.target(for: app)
      guard app.isActive else { return }
      self?.model.open(target)
    }
    shortcut.changed = { [weak self] in
      guard let self else { return }
      self.model.shortcutFailed = self.shortcut.error != 0
      self.record()
    }
    shortcut.start()
    center.delegate = self
    let snooze = UNNotificationAction(identifier: "later", title: "10 分钟后提醒", options: [])
    let open = UNNotificationAction(identifier: "open", title: "打开会话", options: [.foreground])
    let inbox = UNNotificationAction(identifier: "inbox", title: "查看待处理", options: [.foreground])
    center.setNotificationCategories([
      UNNotificationCategory(
        identifier: "single", actions: [open, snooze], intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: "group", actions: [inbox, snooze], intentIdentifiers: [], options: []),
    ])
    permission()
    center.requestAuthorization(options: [.alert, .sound]) { [weak self] _, error in
      DispatchQueue.main.async {
        if let e = error { self?.notificationError = e.localizedDescription }
        self?.permission()
      }
    }
    start()
    Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in
      guard let self = self else { return }
      if Date().timeIntervalSince(self.last) > 50 { self.process?.terminate() }
      self.permission()
      self.updateIcon()
    }
  }
  func applicationWillTerminate(_ notification: Notification) {
    shortcut.stop()
    stopping = true
    process?.terminate()
    try? FileManager.default.removeItem(at: statusDir.appendingPathComponent("status.json"))
  }
  func permission() {
    center.getNotificationSettings { [weak self] settings in
      DispatchQueue.main.async {
        guard let self = self else { return }
        self.permitted = [.authorized, .provisional].contains(settings.authorizationStatus)
        self.model.auth =
          self.permitted
          ? (settings.alertSetting == .enabled ? "已允许" : "横幅未启用")
          : (settings.authorizationStatus == .notDetermined ? "等待授权" : "未允许")
        if self.permitted && self.pendingTest {
          self.pendingTest = false
          self.send([], test: true)
        }
        self.record()
      }
    }
  }
  func record() {
    let state: [String: Any] = [
      "shortcutActive": shortcut.active, "shortcutError": shortcut.error,
      "shortcutLabel": shortcut.preference.label ?? "",
      "shortcutCheckedAt": Int(Date().timeIntervalSince1970),
      "pid": ProcessInfo.processInfo.processIdentifier, "permission": model.auth,
      "sync": model.status, "count": model.items.filter { $0.group < 3 }.count,
      "running": model.items.filter { $0.group == 3 }.count, "visible": bar?.isVisible ?? false,
      "test": testStatus, "notificationError": notificationError,
      "sample": Int(last.timeIntervalSince1970),
    ]
    try? FileManager.default.createDirectory(
      at: statusDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    if let data = try? JSONSerialization.data(withJSONObject: state) {
      try? data.write(to: statusDir.appendingPathComponent("status.json"), options: .atomic)
    }
  }
  @objc func toggle() {
    guard let button = bar.button else { return }
    if popup.isShown {
      popup.performClose(nil)
      return
    }
    model.settings = false
    model.problem = ""
    permission()
    NSApp.activate(ignoringOtherApps: true)
    popup.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    popup.contentViewController?.view.window?.makeKey()
  }
  func updateIcon() {
    guard let b = bar.button else { return }
    let count = model.items.filter { $0.group < 3 }.count
    let tone: [NSColor] = [.systemRed, .systemOrange, .systemBlue]
    let group = model.items.map { $0.group }.min() ?? 3
    let dot = group < 3 ? (prefs.bool(forKey: "color") ? tone[group] : NSColor.labelColor) : nil
    b.image = icon(19, dot)
    b.imagePosition = .imageLeading
    b.title =
      count > 0 && prefs.bool(forKey: "count") ? " " + (count > 99 ? "99+" : String(count)) : ""
    b.font = .monospacedDigitSystemFont(ofSize: 12, weight: .semibold)
    b.toolTip = "任务工作台 · \(count) 条待处理 · " + model.status
    b.setAccessibilityLabel(b.toolTip)
    record()
  }
  func start() {
    guard !stopping, let resources = Bundle.main.resourceURL else { return }
    let p = Process()
    let out = Pipe()
    let stdin = Pipe()
    let environment = ProcessInfo.processInfo.environment
    let runtime = (try? Data(contentsOf: statusDir.appendingPathComponent("runtime.json")))
      .flatMap { try? JSONDecoder().decode([String: String].self, from: $0) }
    let candidates = [runtime?["node"], "/opt/homebrew/bin/node", "/usr/local/bin/node"]
    let binary = candidates.compactMap { $0 }.first {
      $0.hasPrefix("/") && FileManager.default.isExecutableFile(atPath: $0)
    } ?? "/opt/homebrew/bin/node"
    let deskHome = [environment["CODEX_HOME"], runtime?["home"]].compactMap { $0 }
      .first { $0.hasPrefix("/") }
      ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".codex").path
    p.executableURL = URL(fileURLWithPath: binary)
    p.arguments = ["--no-warnings", resources.appendingPathComponent("monitor.cjs").path]
    p.environment = [
      "HOME": FileManager.default.homeDirectoryForCurrentUser.path,
      "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
      "CODEX_HOME": deskHome,
    ]
    p.standardInput = stdin
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    p.currentDirectoryURL = resources
    input = stdin
    pipe = out
    process = p
    buffer.removeAll()
    last = Date()
    out.fileHandleForReading.readabilityHandler = { [weak self, weak p] handle in
      let data = handle.availableData
      if data.isEmpty {
        handle.readabilityHandler = nil
        return
      }
      DispatchQueue.main.async {
        guard let self = self, self.process === p else { return }
        self.buffer.append(data)
        while let end = self.buffer.firstIndex(of: 10) {
          let line = self.buffer.prefix(upTo: end)
          if let sample = try? JSONDecoder().decode(Snapshot.self, from: line) {
            self.consume(sample)
          }
          self.buffer.removeSubrange(...end)
        }
      }
    }
    p.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.retry() } }
    do { try p.run() } catch {
      out.fileHandleForReading.readabilityHandler = nil
      retry()
    }
  }
  func retry() {
    if stopping { return }
    process = nil
    pipe = nil
    input = nil
    model.status = "连接中断，正在重试"
    updateIcon()
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.start() }
  }
  func consume(_ snapshot: Snapshot) {
    last = Date()
    if snapshot.error {
      model.status = "本地数据暂不可用"
      record()
      return
    }
    if let preference = snapshot.shortcut {
      shortcut.update(preference)
      model.shortcutLabel = shortcut.preference.label
    }
    model.status = snapshot.connected ? "实时同步" : "本地记录"
    latestItems = snapshot.items
    refreshItems()
    var events = dismissed.visible(snapshot.alerts)
    let active = dismissed.visible(snapshot.items)
    let current = Set(active.map { $0.key })
    for (id, (date, keys)) in snoozes {
      if date <= last || keys.isDisjoint(with: current) {
        if date <= last { events += active.filter { keys.contains($0.key) } }
        snoozes[id] = nil
      }
    }
    let chosen = events.filter {
      ($0.group < 2 || !prefs.bool(forKey: "only"))
        && ($0.state != "已中断" || prefs.bool(forKey: "interrupt"))
    }
    if !chosen.isEmpty { send(chosen) }
  }
  func refreshItems() {
    let active = dismissed.visible(latestItems)
    model.items =
      prefs.bool(forKey: "showInterrupted") ? active : active.filter { $0.state != "已中断" }
    updateIcon()
    let current = Set(active.map { $0.key })
    let obsolete = delivered.filter { $0.value.isDisjoint(with: current) }.map { $0.key }
    if !obsolete.isEmpty {
      center.removeDeliveredNotifications(withIdentifiers: obsolete)
      for id in obsolete { delivered[id] = nil }
    }
  }
  func send(_ items: [Entry], test: Bool = false) {
    guard permitted else {
      if test { model.problem = "请在系统设置中允许 Task Desk 通知。" }
      return
    }
    if !test {
      if !prefs.bool(forKey: "enabled") { return }
      if prefs.bool(forKey: "quiet")
        && quiet(
          Calendar.current.component(.hour, from: Date()), prefs.integer(forKey: "start"),
          prefs.integer(forKey: "end"))
      {
        return
      }
    }
    let content = UNMutableNotificationContent()
    let id = UUID().uuidString
    let hide = prefs.bool(forKey: "private")
    let keys = items.map { $0.key }
    content.threadIdentifier = "task-desk"
    if test {
      content.title = "任务工作台"
      content.body = "测试通知已送达。"
    } else if items.count == 1, let item = items.first {
      content.categoryIdentifier = "single"
      content.title = item.state
      content.subtitle = hide ? "" : item.task
      content.body = hide ? "打开会话查看详情" : item.name
      content.userInfo = ["thread": item.target ?? item.id, "keys": keys]
    } else {
      content.categoryIdentifier = "group"
      content.title = "\(items.count) 条会话需要处理"
      content.body = (0..<3).compactMap { k -> String? in
        let n = items.filter { $0.group == k }.count
        return n > 0 ? "\(n) 条" + groupNames[k] : nil
      }.joined(separator: " · ")
      if !hide, let first = items.first { content.body += "\n" + first.task }
      content.userInfo = ["keys": keys]
    }
    if prefs.bool(forKey: "sound") { content.sound = .default }
    if !test { delivered[id] = Set(keys) } else { testStatus = "sending" }
    center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) {
      [weak self] err in
      DispatchQueue.main.async {
        guard let self = self else { return }
        self.notificationError = err?.localizedDescription ?? ""
        if err != nil {
          self.model.problem = "投递失败，请检查系统通知设置。"
          self.delivered[id] = nil
        } else if test {
          self.testStatus = "submitted"
          self.model.problem = "已提交通知，请检查系统横幅。"
          DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            center.getDeliveredNotifications { list in
              let matched = list.contains { $0.request.identifier == id }
              DispatchQueue.main.async {
                if matched {
                  self.testStatus = "delivered"
                  self.record()
                }
              }
            }
          }
        }
        self.record()
      }
    }
  }
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    DispatchQueue.main.async {
      let req = response.notification.request
      let info = req.content.userInfo
      if response.actionIdentifier == "later", let keys = info["keys"] as? [String] {
        self.snoozes[req.identifier] = (Date().addingTimeInterval(600), Set(keys))
      } else if response.actionIdentifier != UNNotificationDismissActionIdentifier {
        self.model.open(info["thread"] as? String, inbox: req.content.categoryIdentifier == "group")
      }
      completionHandler()
    }
  }
}
