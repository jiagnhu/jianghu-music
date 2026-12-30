// 江湖音乐 macOS 外壳：系统窗口、菜单和文件夹选择。界面由系统 WebKit 显示，后台服务是随软件附带的 Node。
import AppKit
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
  private var window: NSWindow!
  private var web: WKWebView!
  private var server: Process?
  private var serverInput: Pipe?
  private var port = 0
  private var startedAt = Date()
  private var quitting = false

  // MARK: 启动与退出

  func applicationDidFinishLaunching(_ note: Notification) {
    buildMenu()
    buildWindow()
    startServer()
  }

  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    return true
  }

  // 关窗只是收起来，音乐继续放；点程序坞图标再打开，⌘Q 才退出。
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if sender.styleMask.contains(.fullScreen) { sender.toggleFullScreen(nil) } else { sender.orderOut(nil) }
    return false
  }

  func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
    if quitting { return .terminateNow }
    quitting = true
    var replied = false
    let finish = {
      if replied { return }
      replied = true
      self.serverInput?.fileHandleForWriting.closeFile()
      app.reply(toApplicationShouldTerminate: true)
    }
    // 刚点的收藏可能还没写到硬盘，先存好再退。
    web.callAsyncJavaScript(
      "const { store } = await import('/js/store.js'); if (store.timer) await store.save();",
      arguments: [:], in: nil, in: .page
    ) { _ in finish() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { finish() }
    return .terminateLater
  }

  // MARK: 后台服务

  private func startServer() {
    let resources = Bundle.main.resourceURL!
    let process = Process()
    process.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/node")
    process.arguments = [resources.appendingPathComponent("app/desktop/main.mjs").path]
    var env = ProcessInfo.processInfo.environment
    if port != 0 { env["JIANGHU_PORT"] = String(port) }
    env.merge(proxyEnvironment()) { old, _ in old }
    process.environment = env

    let input = Pipe(), output = Pipe()
    process.standardInput = input
    process.standardOutput = output
    var buffer = ""
    output.fileHandleForReading.readabilityHandler = { handle in
      let data = handle.availableData
      if data.isEmpty { handle.readabilityHandler = nil; return }
      let text = String(decoding: data, as: UTF8.self)
      DispatchQueue.main.async {
        buffer += text
        while let end = buffer.firstIndex(of: "\n") {
          let line = buffer[..<end]
          buffer = String(buffer[buffer.index(after: end)...])
          if line.hasPrefix("READY "), let p = Int(line.dropFirst(6)) { self.ready(p) }
        }
      }
    }
    process.terminationHandler = { _ in DispatchQueue.main.async { self.serverStopped() } }
    startedAt = Date()
    do {
      try process.run()
      server = process
      serverInput = input
    } catch {
      fail("后台服务启动不了：\(error.localizedDescription)")
    }
  }

  private func ready(_ newPort: Int) {
    if newPort == port { return } // 服务重启后端口没变，页面接着用
    port = newPort
    web.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/")!))
  }

  private func serverStopped() {
    if quitting { return }
    if Date().timeIntervalSince(startedAt) > 5 { startServer() } else { fail("后台服务一启动就停了。") }
  }

  private func fail(_ message: String) {
    let alert = NSAlert()
    alert.messageText = "江湖音乐打不开"
    alert.informativeText = message
    alert.addButton(withTitle: "退出")
    alert.runModal()
    quitting = true
    NSApp.terminate(nil)
  }

  /// Node 不会自己读系统代理，这里转交给它，缓存歌曲才能和页面走同样的网络。
  private func proxyEnvironment() -> [String: String] {
    guard let s = CFNetworkCopySystemProxySettings()?.takeRetainedValue() as? [String: Any],
          s["HTTPSEnable"] as? Int == 1, let host = s["HTTPSProxy"] as? String, let p = s["HTTPSPort"] as? Int
    else { return [:] }
    let url = "http://\(host):\(p)"
    return ["NODE_USE_ENV_PROXY": "1", "HTTPS_PROXY": url, "HTTP_PROXY": url, "NO_PROXY": "localhost,127.0.0.1"]
  }

  // MARK: 窗口

  private func buildWindow() {
    let config = WKWebViewConfiguration()
    config.mediaTypesRequiringUserActionForPlayback = []
    config.preferences.inactiveSchedulingPolicy = .none // 窗口收起后也要能自动放下一首
    config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "pickFolder")
    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.underPageBackgroundColor = .windowBackgroundColor
    #if DEBUG
    web.isInspectable = true
    #endif

    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "江湖音乐"
    window.minSize = NSSize(width: 420, height: 520)
    window.isReleasedWhenClosed = false
    window.tabbingMode = .disallowed
    window.contentView = web
    window.delegate = self
    window.center()
    window.setFrameAutosaveName("main")
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(web)
    NSApp.activate()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

  // 软件自己的页面留在窗口里，「查看来源」之类的外部网页交给浏览器。
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url, action.targetFrame?.isMainFrame == true, !isOwn(url), url.scheme != "about" else { return decisionHandler(.allow) }
    openOutside(url)
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url, !isOwn(url) { openOutside(url) }
    return nil
  }

  private func isOwn(_ url: URL) -> Bool { url.host == "127.0.0.1" && url.port == port }
  private func openOutside(_ url: URL) {
    if url.scheme == "https" || url.scheme == "http" { NSWorkspace.shared.open(url) }
  }

  /// 页面请求选文件夹，返回路径；取消时返回 null。
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
    guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1" else { return replyHandler(nil, "来源不被允许") }
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.prompt = "添加"
    panel.message = "选择存歌的文件夹"
    panel.beginSheetModal(for: window) { result in
      replyHandler(result == .OK ? panel.url?.path : NSNull(), nil)
    }
  }

  // MARK: 菜单

  private func run(_ js: String) {
    web.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page, completionHandler: nil)
  }
  private func player(_ call: String) { run("const { player } = await import('/js/player.js'); \(call)") }
  private func page(_ hash: String) {
    window.makeKeyAndOrderFront(nil)
    run("const { go } = await import('/js/router.js'); go('\(hash)');")
  }

  @objc private func togglePlay() { player("player.toggle()") }
  @objc private func nextTrack() { player("player.next()") }
  @objc private func prevTrack() { player("player.prev()") }
  @objc private func goBack() { run("const b = document.querySelector('#back'); if (!b.hidden) b.click();") }
  @objc private func goHome() { page("#/") }
  @objc private func goLocal() { page("#/local") }
  @objc private func goPlaylists() { page("#/playlists") }
  @objc private func find() {
    window.makeKeyAndOrderFront(nil)
    run("const q = document.querySelector('#q'); q.focus(); q.select();")
  }
  @objc private func showWindow() { window.makeKeyAndOrderFront(nil) }

  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? { menu("", playItems(keys: false)) }

  private func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, own: Bool = true) -> NSMenuItem {
    let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
    i.keyEquivalentModifierMask = mods
    if own { i.target = self }
    return i
  }
  private func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
    let m = NSMenu(title: title)
    items.forEach(m.addItem)
    return m
  }
  private func playItems(keys: Bool) -> [NSMenuItem] {
    let right = String(UnicodeScalar(NSRightArrowFunctionKey)!), left = String(UnicodeScalar(NSLeftArrowFunctionKey)!)
    return [
      item("播放 / 暂停", #selector(togglePlay), keys ? "p" : ""),
      item("下一首", #selector(nextTrack), keys ? right : "", [.command, .option]),
      item("上一首", #selector(prevTrack), keys ? left : "", [.command, .option]),
    ]
  }

  private func buildMenu() {
    let main = NSMenu()
    let window = menu("窗口", [
      item("最小化", #selector(NSWindow.performMiniaturize(_:)), "m", own: false),
      item("关闭窗口", #selector(NSWindow.performClose(_:)), "w", own: false),
      item("进入或退出全屏", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control], own: false),
      .separator(),
      item("显示江湖音乐", #selector(showWindow), "0"),
    ])
    let menus = [
      menu("江湖音乐", [
        item("关于江湖音乐", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), own: false),
        .separator(),
        item("隐藏江湖音乐", #selector(NSApplication.hide(_:)), "h", own: false),
        item("隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option], own: false),
        .separator(),
        item("退出江湖音乐", #selector(NSApplication.terminate(_:)), "q", own: false),
      ]),
      menu("编辑", [
        item("撤销", Selector(("undo:")), "z", own: false),
        item("重做", Selector(("redo:")), "z", [.command, .shift], own: false),
        .separator(),
        item("剪切", #selector(NSText.cut(_:)), "x", own: false),
        item("拷贝", #selector(NSText.copy(_:)), "c", own: false),
        item("粘贴", #selector(NSText.paste(_:)), "v", own: false),
        item("全选", #selector(NSText.selectAll(_:)), "a", own: false),
      ]),
      menu("播放", playItems(keys: true)),
      menu("前往", [
        item("返回", #selector(goBack), "["),
        item("搜索", #selector(find), "f"),
        .separator(),
        item("发现", #selector(goHome), "1"),
        item("本地音乐", #selector(goLocal), "2"),
        item("歌单", #selector(goPlaylists), "3"),
      ]),
      window,
    ]
    for m in menus {
      let holder = NSMenuItem()
      holder.submenu = m
      main.addItem(holder)
    }
    NSApp.mainMenu = main
    NSApp.windowsMenu = window
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
