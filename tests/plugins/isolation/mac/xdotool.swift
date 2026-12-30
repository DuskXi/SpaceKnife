// macOS 上顶替 xdotool：只认隔离验收用到的那几条命令，鼠标键盘是真的（CGEvent），窗口经辅助功能去动。
//   swiftc -O xdotool.swift -o <文件夹>/xdotool，再把文件夹放进 PATH（mac.mjs 做这件事）
// 命令可以接着写，和 xdotool 一样。坐标是点，左上角是 0,0。Ctrl 按成 ⌘：程序在 macOS 上认的是它。
// `xdotool other <标题>` 开一个别的程序的小窗口，留在那里，顶替 xev。`xdotool allowed` 说系统准不准它做这些事。
import AppKit
import ApplicationServices

var args = Array(CommandLine.arguments.dropFirst())
func next() -> String { args.isEmpty ? "" : args.removeFirst() }
func number() -> Double { Double(next()) ?? 0 }
func pause(_ ms: Double) { usleep(useconds_t(max(0, ms) * 1000)) }

// ---- 鼠标和键盘

let source = CGEventSource(stateID: .hidSystemState)
let held = FileManager.default.temporaryDirectory.appendingPathComponent("sk-xdotool-click")
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap); pause(8) }
func here() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
func down(_ b: CGMouseButton) -> Bool { CGEventSource.buttonState(.hidSystemState, button: b) }
func mouse(_ type: CGEventType, _ at: CGPoint, _ button: CGMouseButton, clicks: Int64 = 0) {
  let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: button)
  if clicks > 0 { e?.setIntegerValueField(.mouseEventClickState, value: clicks) }
  e?.flags = CGEventSource.flagsState(.hidSystemState)
  post(e)
}
func move(_ to: CGPoint) {
  if down(.left) { mouse(.leftMouseDragged, to, .left) } else if down(.right) { mouse(.rightMouseDragged, to, .right) } else { mouse(.mouseMoved, to, .left) }
}
/// 同一处紧接着的第二下是双击：系统要在事件里写明第几下。（每一下是一个进程，起来就要零点几秒，按下、松开各一个，所以放宽到 1.6 秒）
func press(_ n: String) {
  let at = here()
  let now = Date().timeIntervalSince1970
  let last = (try? String(contentsOf: held, encoding: .utf8))?.split(separator: " ").compactMap { Double($0) } ?? []
  let again = last.count == 4 && now - last[0] < 1.6 && abs(last[1] - at.x) < 4 && abs(last[2] - at.y) < 4
  let count = again ? Int64(last[3]) + 1 : 1
  try? "\(now) \(at.x) \(at.y) \(count)".write(to: held, atomically: true, encoding: .utf8)
  mouse(n == "3" ? .rightMouseDown : .leftMouseDown, at, n == "3" ? .right : .left, clicks: count)
}
func release(_ n: String) {
  let count = (try? String(contentsOf: held, encoding: .utf8))?.split(separator: " ").last.flatMap { Double($0) } ?? 1
  mouse(n == "3" ? .rightMouseUp : .leftMouseUp, here(), n == "3" ? .right : .left, clicks: Int64(count))
}

let codes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
  "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38,
  "k": 40, "n": 45, "m": 46, ".": 47, "/": 44, ",": 43, "Return": 36, "Tab": 48, "space": 49, " ": 49, "BackSpace": 51, "Escape": 53, "Delete": 117,
  "Left": 123, "Right": 124, "Down": 125, "Up": 126, "Home": 115, "End": 119,
  "F1": 122, "F2": 120, "F3": 99, "F4": 118, "F5": 96, "F6": 97, "F7": 98, "F8": 100, "F9": 101,
]
let modifiers: [String: (CGKeyCode, CGEventFlags)] = ["ctrl": (55, .maskCommand), "Control_L": (55, .maskCommand), "shift": (56, .maskShift), "alt": (58, .maskAlternate)]
func key(_ code: CGKeyCode, _ on: Bool, _ flags: CGEventFlags, text: String? = nil) {
  let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: on)
  e?.flags = flags
  if let text { let u = Array(text.utf16); e?.keyboardSetUnicodeString(stringLength: u.count, unicodeString: u) }
  post(e)
}
func hold(_ name: String, _ on: Bool) {
  guard let (code, flag) = modifiers[name] else { return }
  var flags = CGEventSource.flagsState(.hidSystemState)
  if on { flags.insert(flag) } else { flags.remove(flag) }
  key(code, on, flags)
}
func stroke(_ name: String) {
  var parts = name.split(separator: "+").map(String.init)
  guard let last = parts.popLast() else { return }
  let with = parts.compactMap { modifiers[$0]?.1 }.reduce(CGEventSource.flagsState(.hidSystemState)) { $0.union($1) }
  let code = codes[last] ?? codes[last.lowercased()] ?? 0
  for p in parts { hold(p, true) }
  key(code, true, with)
  key(code, false, with)
  for p in parts.reversed() { hold(p, false) }
}

// ---- 窗口

struct Win { let id: Int, pid: pid_t, owner: String, title: String, at: CGRect }
func windows(_ which: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]) -> [Win] {
  let all = CGWindowListCopyWindowInfo(which, kCGNullWindowID) as? [[String: Any]] ?? []
  return all.compactMap { w in
    guard (w[kCGWindowLayer as String] as? Int ?? 0) >= 0, (w[kCGWindowLayer as String] as? Int ?? 0) < 20, let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b as CFDictionary), r.width > 30, r.height > 30 else { return nil }
    return Win(id: w[kCGWindowNumber as String] as? Int ?? 0, pid: w[kCGWindowOwnerPID as String] as? pid_t ?? 0, owner: w[kCGWindowOwnerName as String] as? String ?? "", title: w[kCGWindowName as String] as? String ?? "", at: r)
  }
}
/// 最小化了的不在屏幕上：上次见到它时记下是谁的。
let owners = FileManager.default.temporaryDirectory.appendingPathComponent("sk-xdotool-owners")
func owner(_ id: Int) -> pid_t? {
  if let w = windows().first(where: { $0.id == id }) { return w.pid }
  let all = (try? String(contentsOf: owners, encoding: .utf8)) ?? ""
  return all.split(separator: "\n").last { $0.hasPrefix("\(id) ") }.flatMap { pid_t($0.split(separator: " ")[1]) }
}
func accessible(_ id: Int) -> AXUIElement? {
  guard let pid = owner(id) else { return nil }
  var all: CFTypeRef?
  AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString, &all)
  return (all as? [AXUIElement])?.first
}
func change(_ w: AXUIElement?, _ name: String, _ value: CFTypeRef) {
  guard let w else { return print("没有这个窗口") }
  let r = AXUIElementSetAttributeValue(w, name as CFString, value)
  if r != .success { FileHandle.standardError.write("\(name)：\(r.rawValue)\n".data(using: .utf8)!) }
}
func place(_ id: Int, _ p: CGPoint) { var p = p; change(accessible(id), kAXPositionAttribute, AXValueCreate(.cgPoint, &p)!) }
func size(_ id: Int, _ s: CGSize) { var s = s; change(accessible(id), kAXSizeAttribute, AXValueCreate(.cgSize, &s)!) }
func front(_ id: Int) {
  guard let pid = owner(id) else { return }
  change(accessible(id), kAXMinimizedAttribute, kCFBooleanFalse)
  NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateIgnoringOtherApps, .activateAllWindows])
  // （macOS 14 起，不在前台的程序请别的程序到前面来，系统可以不理；经辅助功能说的算数）
  change(AXUIElementCreateApplication(pid), kAXFrontmostAttribute, kCFBooleanTrue)
  if let w = accessible(id) { AXUIElementPerformAction(w, kAXRaiseAction as CFString) }
}

func other(_ title: String) {
  let app = NSApplication.shared
  app.setActivationPolicy(.regular)
  let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 120), styleMask: [.titled, .closable], backing: .buffered, defer: false)
  w.title = title
  w.makeKeyAndOrderFront(nil)
  app.activate(ignoringOtherApps: true)
  app.run()
}

while !args.isEmpty {
  switch next() {
  case "allowed":
    print("动得了窗口 \(AXIsProcessTrusted())，造得了鼠标键盘 \(CGPreflightPostEventAccess())，截得了屏 \(CGPreflightScreenCaptureAccess())")
  case "other": other(next())
  case "sleep": pause(number() * 1000)
  case "mousemove": move(CGPoint(x: number(), y: number()))
  case "mousedown": press(next())
  case "mouseup": release(next())
  case "click": let n = next(); press(n); pause(20); release(n)
  case "keydown": hold(next(), true)
  case "keyup": hold(next(), false)
  case "key", "type":
    // （后面全是它的；type 一个字一个字打）
    let typed = CommandLine.arguments[CommandLine.arguments.count - args.count - 1] == "type"
    var wait = 12.0
    if args.first == "--delay" { _ = next(); wait = number() }
    let all = typed ? args.joined(separator: " ").map { String($0) } : args
    args = []
    for k in all { if typed && codes[k] == nil { key(0, true, [], text: k); key(0, false, [], text: k) } else { stroke(k) }; pause(wait) }
  case "search":
    var name = ""
    while let a = args.first { _ = next(); if a == "--name" { name = next(); break } }
    // （输入框旁边的改字气泡、提示也是程序的窗口：太小的不算）
    let found = windows().filter { w in w.at.width > 150 && w.at.height > 100 && [w.title, w.owner].contains { $0.range(of: name, options: [.regularExpression, .caseInsensitive]) != nil } || name == "." }
    if found.isEmpty { exit(1) }
    try? found.map { "\($0.id) \($0.pid)" }.joined(separator: "\n").appending("\n").write(to: owners, atomically: true, encoding: .utf8)
    // （从后往前：xdotool 的使用者取最后一个，要的是最上面那个）
    for w in found.reversed() { print(w.id) }
  case "getwindowgeometry":
    if args.first == "--shell" { _ = next() }
    let id = Int(next()) ?? 0
    // （正在最小化、已经最小化了的不在屏幕上，量它原来的大小）
    guard let w = windows().first(where: { $0.id == id }) ?? windows([.optionAll]).first(where: { $0.id == id }) else { exit(1) }
    print("WINDOW=\(id)\nX=\(Int(w.at.minX))\nY=\(Int(w.at.minY))\nWIDTH=\(Int(w.at.width))\nHEIGHT=\(Int(w.at.height))\nSCREEN=0")
  case "getdisplaygeometry":
    // （不算菜单栏和程序坞）
    let s = NSScreen.main?.visibleFrame ?? .zero
    print("\(Int(s.width)) \(Int(s.height))")
  case "windows":
    // 屏幕上的每一个窗口，连系统的框也算：谁的、在第几层、多大
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    for w in all {
      guard let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b as CFDictionary) else { continue }
      print("\(w[kCGWindowOwnerName as String] as? String ?? "?")\t\(w[kCGWindowLayer as String] as? Int ?? 0)\t\(Int(r.width))×\(Int(r.height))")
    }
  case "infront": print(NSWorkspace.shared.frontmostApplication?.localizedName ?? "")
  case "windowmove": let id = Int(next()) ?? 0; place(id, CGPoint(x: number(), y: number()))
  case "windowsize": let id = Int(next()) ?? 0; size(id, CGSize(width: number(), height: number()))
  case "windowminimize": change(accessible(Int(next()) ?? 0), kAXMinimizedAttribute, kCFBooleanTrue)
  case "windowmap", "windowactivate": front(Int(next()) ?? 0); pause(150)
  case let what: FileHandle.standardError.write("不认识 \(what)\n".data(using: .utf8)!); exit(2)
  }
}
pause(60) // （马上就退出的话，最后一下可能还没有送到）
