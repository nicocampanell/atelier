import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ScreenCaptureKit

// The Tauri pilot runs this as a child process of its own signed executable, so macOS
// permissions belong to the app. stdout is JSON lines for the app; stdin takes commands.

private let figmaBundle = "com.figma.Desktop"
private let slackBundle = "com.tinyspeck.slackmacgap"
private let maxImageBytes = 25 * 1024 * 1024
private let escapeKey: Int64 = 53

private struct CaptureError: Error { let message: String }

private let stdoutLock = NSLock()
private func emit(_ object: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
    data.append(10)
    stdoutLock.lock(); defer { stdoutLock.unlock() }
    FileHandle.standardOutput.write(data)
}

// MARK: - Screen geometry

/// Accessibility and event points start at the top left of the primary display; AppKit at the bottom left.
private func flipped(_ rect: CGRect) -> CGRect {
    CGRect(x: rect.minX, y: (NSScreen.screens.first?.frame.maxY ?? 0) - rect.maxY, width: rect.width, height: rect.height)
}
private func screen(at quartz: CGPoint) -> NSScreen? {
    let point = flipped(CGRect(origin: quartz, size: .zero)).origin
    return NSScreen.screens.first { $0.frame.insetBy(dx: -1, dy: -1).contains(point) } ?? NSScreen.main ?? NSScreen.screens.first
}

// MARK: - Notch and flight

private func overlayPanel(_ frame: CGRect) -> NSPanel {
    let panel = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = false
    panel.ignoresMouseEvents = true; panel.sharingType = .none; panel.isReleasedWhenClosed = false
    panel.level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    return panel
}

/// A black tab hanging from the top centre of a display, continuing the camera notch where there is one.
private final class Notch {
    private var panel: NSPanel?
    private let label = NSTextField(labelWithString: "")
    private var hideTimer: Timer?
    private(set) var frame = CGRect.zero

    func show(_ text: String, on display: NSScreen?, for seconds: TimeInterval? = nil) {
        guard let display = display ?? NSScreen.main else { return }
        hideTimer?.invalidate()
        label.stringValue = text
        label.font = .systemFont(ofSize: 12, weight: .semibold)
        label.textColor = .white; label.alignment = .center; label.lineBreakMode = .byTruncatingTail
        // The camera housing, or the menu bar, covers the upper part; text sits below it.
        let covered = max(display.safeAreaInsets.top, display.frame.maxY - display.visibleFrame.maxY)
        let width = min(max(240, label.intrinsicContentSize.width + 48), display.frame.width - 40)
        let height = covered + 34
        frame = CGRect(x: display.frame.midX - width / 2, y: display.frame.maxY - height, width: width, height: height)
        let panel = self.panel ?? overlayPanel(frame)
        let view = NSView(frame: CGRect(origin: .zero, size: frame.size))
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor.black.cgColor
        view.layer?.cornerRadius = 16
        view.layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        label.frame = CGRect(x: 16, y: 9, width: width - 32, height: 17)
        view.addSubview(label)
        panel.contentView = view
        panel.setFrame(frame, display: true)
        panel.orderFrontRegardless()
        self.panel = panel
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: text, .priority: NSAccessibilityPriorityLevel.high.rawValue])
        if let seconds {
            hideTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in self?.hide() }
        }
    }
    func hide() { hideTimer?.invalidate(); panel?.orderOut(nil) }
}

/// Carries the preview from the captured item up into the notch.
private func fly(_ image: NSImage, from source: CGRect, into target: CGRect, done: @escaping () -> Void) {
    guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { done(); return }
    let panel = overlayPanel(source)
    let view = NSImageView(frame: CGRect(origin: .zero, size: source.size))
    view.image = image; view.imageScaling = .scaleProportionallyUpOrDown; view.autoresizingMask = [.width, .height]
    view.wantsLayer = true; view.layer?.cornerRadius = 8; view.layer?.masksToBounds = true
    panel.contentView = view; panel.hasShadow = true
    panel.orderFrontRegardless()
    let size = fitted(source.size, into: CGSize(width: 44, height: 28))
    let end = CGRect(x: target.midX - size.width / 2, y: target.minY + 4, width: size.width, height: size.height)
    NSAnimationContext.runAnimationGroup({ context in
        context.duration = 0.5
        context.timingFunction = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.2, 1)
        panel.animator().setFrame(end, display: true)
        panel.animator().alphaValue = 0.15
    }, completionHandler: { panel.orderOut(nil); done() })
}

// MARK: - Accessibility

private func classes(_ e: AXUIElement) -> Set<String> {
    Set((attr(e, "AXDOMClassList") as? [String]) ?? [])
}
private func snapshot(_ e: AXUIElement, depth: Int, budget: inout Int) -> AXNode {
    var node = AXNode()
    node.role = string(attr(e, kAXRoleAttribute as String)) ?? ""
    node.classes = classes(e)
    node.url = string(attr(e, kAXURLAttribute as String))
    if node.role == "AXStaticText" { node.text = string(attr(e, kAXValueAttribute as String)) ?? "" }
    if !node.classes.isDisjoint(with: ["c-message__sender", "c-message__sender_button"]) {
        node.text = string(attr(e, kAXTitleAttribute as String)) ?? ""
    }
    guard depth > 0, budget > 0, let children = attr(e, kAXChildrenAttribute as String) as? [AnyObject] else { return node }
    for child in children.compactMap({ element($0) }) {
        guard budget > 0 else { break }
        budget -= 1
        node.children.append(snapshot(child, depth: depth - 1, budget: &budget))
    }
    return node
}

/// Chromium apps build their accessibility tree only when asked.
private func wakeSlack() {
    for app in NSRunningApplication.runningApplications(withBundleIdentifier: slackBundle) {
        let element = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(element, 0.25)
        AXUIElementSetAttributeValue(element, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }
}

private struct SlackHit { let message: SlackMessage; let rect: CGRect; let window: CGWindowID; let title: String }

private func windowID(pid: pid_t, at point: CGPoint) -> (CGWindowID, CGRect)? {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    for info in list {
        guard info[kCGWindowOwnerPID as String] as? pid_t == pid, info[kCGWindowLayer as String] as? Int == 0,
              let bounds = info[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds), rect.contains(point),
              let id = info[kCGWindowNumber as String] as? CGWindowID else { continue }
        return (id, rect)
    }
    return nil
}

private func cgRect(_ e: AXUIElement) -> CGRect? {
    frame(e).map { CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height) }
}

private func slackHit(pid: pid_t, at point: CGPoint) throws -> SlackHit {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.5)
    wakeSlack()
    // The first tree build takes a moment, so a shallow first hit is retried.
    for attempt in 0..<4 {
        if attempt > 0 { Thread.sleep(forTimeInterval: 0.4) }
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &hit) == .success else { continue }
        var elements: [AXUIElement] = []
        var chain: [AXNode] = []
        var current = hit
        while let e = current, elements.count < 30 {
            let role = string(attr(e, kAXRoleAttribute as String)) ?? ""
            if role == "AXSecureTextField" { throw CaptureError(message: "Capture is off for secure fields") }
            if role == "AXTextArea" || role == "AXTextField" { throw CaptureError(message: "Click a sent message, not the text box") }
            if role == "AXWindow" { break }
            elements.append(e)
            chain.append(AXNode(role: role, classes: classes(e)))
            current = element(attr(e, kAXParentAttribute as String))
        }
        for index in messageCandidates(chain) {
            var budget = 700
            guard let message = slackMessage(snapshot(elements[index], depth: 16, budget: &budget)),
                  var rect = cgRect(elements[index]), let (id, bounds) = windowID(pid: pid, at: point) else { continue }
            rect = rect.intersection(bounds)
            // Keep a half-scrolled row from including the header or composer.
            for outer in elements[(index + 1)...] where string(attr(outer, kAXRoleAttribute as String)) == "AXList" {
                if let list = cgRect(outer) { rect = rect.intersection(list) }
                break
            }
            guard rect.width >= 8, rect.height >= 8, rect.contains(point) else { continue }
            let window = element(attr(app, kAXFocusedWindowAttribute as String))
            let title = window.flatMap { string(attr($0, kAXTitleAttribute as String)) } ?? ""
            return SlackHit(message: message, rect: rect, window: id, title: title)
        }
    }
    throw CaptureError(message: "Couldn’t read that message — click directly on a Slack message")
}

/// Only the Slack window's own pixels: banners and other windows on top are never included.
private func shoot(window: CGWindowID, rect: CGRect) async throws -> Data {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let target = content.windows.first(where: { $0.windowID == window }) else { throw CaptureError(message: "The window closed") }
    let filter = SCContentFilter(desktopIndependentWindow: target)
    let configuration = SCStreamConfiguration()
    let local = rect.offsetBy(dx: -target.frame.minX, dy: -target.frame.minY)
    configuration.sourceRect = local
    configuration.width = Int(local.width * CGFloat(filter.pointPixelScale))
    configuration.height = Int(local.height * CGFloat(filter.pointPixelScale))
    configuration.showsCursor = false
    configuration.ignoreShadowsSingleWindow = true
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
    guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]), png.count <= maxImageBytes else {
        throw CaptureError(message: "That capture is too large")
    }
    return png
}

// MARK: - Figma

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

/// Figma's desktop MCP server renders the current selection; no token or screen access needed.
private func figmaSelection() async throws -> (png: Data, name: String?) {
    let unavailable = CaptureError(message: "Turn on the desktop MCP server in Figma Dev Mode, then try again")
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 8
    configuration.timeoutIntervalForResource = 15
    configuration.connectionProxyDictionary = [:]
    let session = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    var headers = ["Content-Type": "application/json", "Accept": "application/json, text/event-stream"]
    func request(_ method: String, _ body: [String: Any]?) async throws -> (Data, HTTPURLResponse) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:3845/mcp")!)
        request.httpMethod = method
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body) }
        guard let (data, response) = try? await session.data(for: request), let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode), data.count <= maxImageBytes / 3 * 4 + 65536 else { throw unavailable }
        return (data, http)
    }
    func call(_ id: Int, _ method: String, _ params: [String: Any]) async throws -> ([String: Any], HTTPURLResponse) {
        let (data, http) = try await request("POST", ["jsonrpc": "2.0", "id": id, "method": method, "params": params])
        guard let reply = mcpReply(data, contentType: http.value(forHTTPHeaderField: "Content-Type") ?? "") else { throw unavailable }
        return (reply, http)
    }
    let (initial, http) = try await call(1, "initialize", ["protocolVersion": "2025-03-26", "capabilities": [String: Any](),
                                                          "clientInfo": ["name": "Atelier", "version": "0.1.0"]])
    if let id = http.value(forHTTPHeaderField: "mcp-session-id") { headers["Mcp-Session-Id"] = id }
    guard let version = (initial["result"] as? [String: Any])?["protocolVersion"] as? String else { throw unavailable }
    headers["MCP-Protocol-Version"] = version
    _ = try await request("POST", ["jsonrpc": "2.0", "method": "notifications/initialized"])
    func content(_ reply: [String: Any]) -> [[String: Any]] {
        let result = reply["result"] as? [String: Any]
        if reply["error"] != nil || result?["isError"] as? Bool == true { return [] }
        return result?["content"] as? [[String: Any]] ?? []
    }
    let (shot, _) = try await call(2, "tools/call", ["name": "get_screenshot", "arguments": ["contentsOnly": true]])
    let image = content(shot).first { $0["type"] as? String == "image" && $0["mimeType"] as? String == "image/png" }
    guard let encoded = image?["data"] as? String, let png = Data(base64Encoded: encoded) else {
        throw CaptureError(message: "No Figma frame selected — click the frame’s name and try again")
    }
    guard png.count <= maxImageBytes else { throw CaptureError(message: "That frame is over 25 MB") }
    let metadata = try? await call(3, "tools/call", ["name": "get_metadata", "arguments": [String: Any]()])
    let name = metadata.flatMap { content($0.0).compactMap { $0["text"] as? String }.first }.flatMap(figmaName)
    if headers["Mcp-Session-Id"] != nil { _ = try? await request("DELETE", nil) }
    return (png, name)
}

/// Whatever macOS says can open web pages, on top of the known list in `isBrowser`.
private func installedBrowsers() -> Set<String> {
    let apps = NSWorkspace.shared.urlsForApplications(toOpen: URL(string: "https://example.com")!)
    return Set(apps.compactMap { Bundle(url: $0)?.bundleIdentifier }).subtracting([figmaBundle, slackBundle])
}

// MARK: - State machine

private final class Pilot {
    private enum State { case idle, armed, working }
    private var state = State.idle
    private var generation = 0
    private var option = OptionTap()
    private var tap: CFMachPort?
    private var figmaDown: (point: CGPoint, pid: pid_t)?
    private var swallowUp = false
    private var timeout: Timer?
    private var waitingSave: (id: String, display: NSScreen?, timer: Timer)?
    private var user: String? // The signed-in account new captures belong to.
    private var browsers: Set<String> = []
    private let notch = Notch()

    private var pointerDisplay: NSScreen? { screen(at: CGEvent(source: nil)?.location ?? .zero) }

    private func fail(_ message: String) {
        reset()
        emit(["event": "error", "message": message])
        notch.show(message, on: pointerDisplay, for: 4.5)
    }
    private func reset() {
        state = .idle; generation += 1; figmaDown = nil; timeout?.invalidate()
    }
    private func cancel(_ message: String = "Capture cancelled") {
        guard state != .idle else { return }
        reset()
        emit(["event": "cancelled"])
        notch.show(message, on: pointerDisplay, for: 1.6)
    }

    func arm() {
        guard state == .idle else { return }
        guard tap != nil else { permissions(); return }
        guard user != nil else { fail("Sign in to Atelier to capture"); return }
        guard !isSecureField() else { fail("Capture is off for secure fields"); return }
        state = .armed; generation += 1
        wakeSlack()
        timeout?.invalidate()
        timeout = Timer.scheduledTimer(withTimeInterval: 30, repeats: false) { [weak self] _ in self?.cancel("Capture timed out") }
        notch.show("Click a Figma frame or Slack message · Esc to cancel", on: pointerDisplay)
        emit(["event": "armed"])
    }

    /// Returns false to keep the event from the app below.
    func handle(_ type: CGEventType, _ event: CGEvent) -> Bool {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            option = OptionTap(); swallowUp = false
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return true
        }
        if swallowUp && (type == .leftMouseDragged || type == .leftMouseUp) {
            if type == .leftMouseUp { swallowUp = false }
            return false
        }
        switch type {
        case .flagsChanged:
            // In a browser the extension owns double Option.
            if NSWorkspace.shared.isVoiceOverEnabled || isBrowser(NSWorkspace.shared.frontmostApplication?.bundleIdentifier, browsers) {
                option = OptionTap(); break
            }
            let flags = event.flags
            let other = !flags.intersection([.maskControl, .maskCommand, .maskShift, .maskSecondaryFn]).isEmpty
            if option.flags(flags.contains(.maskAlternate), other: other, at: ProcessInfo.processInfo.systemUptime) {
                DispatchQueue.main.async { self.arm() }
            }
        case .keyDown:
            option.cancel()
            if state != .idle && event.getIntegerValueField(.keyboardEventKeycode) == escapeKey {
                cancel()
                return false
            }
        case .leftMouseDown:
            option.cancel()
            if state == .armed { return click(event) }
        case .leftMouseDragged:
            if let down = figmaDown, hypot(event.location.x - down.point.x, event.location.y - down.point.y) >= 4 { cancel() }
        case .leftMouseUp:
            if let down = figmaDown { figmaDown = nil; captureFigma(at: event.location, pid: down.pid) }
        case .rightMouseDown, .otherMouseDown:
            option.cancel()
            if state == .armed { cancel() }
        case .scrollWheel:
            option.cancel()
        default: break
        }
        return true
    }

    private func click(_ event: CGEvent) -> Bool {
        let point = event.location
        let system = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(system, 0.25)
        var hit: AXUIElement?
        var pid: pid_t = 0
        if AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success, let hit { AXUIElementGetPid(hit, &pid) }
        switch NSRunningApplication(processIdentifier: pid)?.bundleIdentifier {
        case figmaBundle:
            if event.flags.contains(.maskControl) { cancel(); return true }
            // A click that only activates Figma does not change its selection.
            if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid {
                notch.show("Click the Figma frame once more · Esc to cancel", on: screen(at: point))
            } else {
                figmaDown = (point, pid)
            }
            return true
        case slackBundle:
            swallowUp = true
            captureSlack(at: point, pid: pid)
            return false
        default:
            cancel("Only Figma frames and Slack messages can be captured")
            return true
        }
    }

    private func begin(_ point: CGPoint) -> Int {
        state = .working; generation += 1; timeout?.invalidate()
        notch.show("Capturing… · Esc to cancel", on: screen(at: point))
        return generation
    }

    private func captureSlack(at point: CGPoint, pid: pid_t) {
        let token = begin(point)
        Task.detached {
            do {
                let hit = try slackHit(pid: pid, at: point)
                var png: Data?
                var warning: String?
                if CGPreflightScreenCaptureAccess() {
                    png = try? await shoot(window: hit.window, rect: hit.rect)
                    if png == nil { warning = "Saved text only — the preview couldn’t be captured" }
                } else {
                    CGRequestScreenCaptureAccess()
                    warning = "Saved text only — allow Screen Recording for previews, then reopen Atelier"
                }
                if png == nil && hit.message.body == nil { throw CaptureError(message: warning ?? "Nothing to save in that message") }
                var capture: [String: Any] = ["source": "slack",
                    "title": slackTitle(sender: hit.message.sender, channel: slackChannel(hit.title))]
                capture["body"] = hit.message.body
                capture["url"] = hit.message.url
                await self.finish(token, capture, png: png, from: hit.rect, at: point, warning: warning)
            } catch {
                await self.report(token, (error as? CaptureError)?.message ?? "Couldn’t capture that message")
            }
        }
    }

    private func captureFigma(at point: CGPoint, pid: pid_t) {
        let token = begin(point)
        Task.detached {
            do {
                // Let Figma apply the click to its selection first.
                try await Task.sleep(nanoseconds: 350_000_000)
                guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
                    throw CaptureError(message: "Capture cancelled — Figma lost focus")
                }
                let selection = try await figmaSelection()
                let capture: [String: Any] = ["source": "figma", "title": selection.name ?? "Figma frame"]
                await self.finish(token, capture, png: selection.png, from: nil, at: point, warning: nil)
            } catch {
                await self.report(token, (error as? CaptureError)?.message ?? "Couldn’t capture from Figma")
            }
        }
    }

    @MainActor private func report(_ token: Int, _ message: String) {
        if token == generation { fail(message) }
    }

    @MainActor private func finish(_ token: Int, _ capture: [String: Any], png: Data?, from rect: CGRect?, at point: CGPoint, warning: String?) {
        guard token == generation else { return } // Escape while working.
        state = .idle
        var capture = capture
        let id = UUID().uuidString.lowercased()
        capture["id"] = id
        capture["pngBase64"] = png?.base64EncodedString()
        guard let owner = user else { return }
        let display = screen(at: point)
        let deliver = { [self] in
            guard user == owner else { return }
            waitingSave?.timer.invalidate()
            let timer = Timer.scheduledTimer(withTimeInterval: 8, repeats: false) { [weak self] _ in
                self?.waitingSave = nil
                self?.notch.show("Queued — Atelier will save it when ready", on: display, for: 3)
            }
            waitingSave = (id, display, timer)
            notch.show(warning ?? "Saving to Atelier…", on: display)
            emit(["event": "captured", "owner": owner, "capture": capture])
        }
        guard let png, let image = NSImage(data: png) else { deliver(); return }
        notch.show("Saving to Atelier…", on: display)
        // Figma reports no on-screen frame bounds, so its preview lifts from the click.
        let source = rect.map(flipped) ?? {
            let size = fitted(image.size, into: CGSize(width: 320, height: 240))
            let at = flipped(CGRect(origin: point, size: .zero)).origin
            return CGRect(x: at.x - size.width / 2, y: at.y - size.height / 2, width: size.width, height: size.height)
        }()
        fly(image, from: source, into: notch.frame, done: deliver)
    }

    /// Sign-out or a different account: nothing started for the old one may be delivered.
    private func account(_ next: String?) {
        guard next != user else { return }
        user = next
        reset()
        waitingSave?.timer.invalidate(); waitingSave = nil
        notch.hide()
    }

    private func saved(_ id: String, _ ok: Bool) {
        let display = waitingSave?.id == id ? waitingSave?.display : pointerDisplay
        if waitingSave?.id == id { waitingSave?.timer.invalidate(); waitingSave = nil }
        guard state == .idle else { return }
        notch.show(ok ? "Saved to Atelier ✓" : "Couldn’t save — kept in the queue to retry", on: display, for: ok ? 1.8 : 4.5)
    }

    func command(_ line: String) {
        let parts = line.split(separator: " ").map(String.init)
        switch parts.first {
        case "arm": arm()
        case "user": account(parts.count == 2 ? parts[1] : nil)
        case "permissions": permissions()
        case "saved" where parts.count == 2: saved(parts[1], true)
        case "failed" where parts.count == 2: saved(parts[1], false)
        case "lost": fail("Couldn’t store the capture — check disk space and capture it again")
        default: break
        }
    }

    private func status() {
        emit(["event": "status", "listening": tap != nil, "accessibility": AXIsProcessTrusted(),
              "screenRecording": CGPreflightScreenCaptureAccess()])
    }

    /// Explicit request from the app menu, the first launch, or an arm without access.
    func permissions() {
        let prompt = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        let trusted = AXIsProcessTrustedWithOptions(prompt)
        let screenAccess = CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
        install()
        status()
        let message = !trusted ? "Allow Accessibility for Atelier Pilot to use double Option"
            : !screenAccess ? "Allow Screen Recording for Slack previews, then reopen Atelier"
            : tap == nil ? "Double Option is unavailable — reopen Atelier" : "Capture is ready · double-tap Option"
        notch.show(message, on: pointerDisplay, for: 4.5)
    }

    /// Installs the event tap once Accessibility is granted. It must be able to hold back a Slack click.
    func install() {
        guard tap == nil, AXIsProcessTrusted() else { return }
        let types: [CGEventType] = [.flagsChanged, .keyDown, .leftMouseDown, .leftMouseUp, .leftMouseDragged,
                                    .rightMouseDown, .otherMouseDown, .scrollWheel]
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        let callback: CGEventTapCallBack = { _, type, event, context in
            let pilot = Unmanaged<Pilot>.fromOpaque(context!).takeUnretainedValue()
            return pilot.handle(type, event) ? Unmanaged.passUnretained(event) : nil
        }
        guard let created = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
                                              eventsOfInterest: mask, callback: callback,
                                              userInfo: Unmanaged.passUnretained(self).toOpaque()) else { return }
        CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, created, 0), .commonModes)
        CGEvent.tapEnable(tap: created, enable: true)
        tap = created
        wakeSlack()
        status()
    }

    func start(prompt: Bool) {
        browsers = installedBrowsers()
        install()
        if prompt && (!AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess()) { permissions() } else {
            status()
            // Without access there is no tap, so double Option alone could never say why.
            if !AXIsProcessTrusted() { notch.show("Double Option is off · Capture menu → Capture Permissions…", on: pointerDisplay, for: 6) }
        }
        // A grant made in System Settings takes effect without restarting.
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.install() }
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            if app?.bundleIdentifier == slackBundle && AXIsProcessTrusted() { wakeSlack() }
        }
    }
}

/// Flies a drawn placeholder into the notch and exits. Reads and captures nothing.
private func preview() -> Never {
    let notch = Notch()
    notch.show("Saving to Atelier…", on: NSScreen.main)
    let image = NSImage(size: CGSize(width: 240, height: 140), flipped: false) { NSColor.systemBlue.setFill(); $0.fill(); return true }
    let middle = NSScreen.main?.frame ?? .zero
    let source = CGRect(x: middle.midX - 120, y: middle.midY - 70, width: 240, height: 140)
    fly(image, from: source, into: notch.frame) {
        notch.show("Saved to Atelier ✓", on: NSScreen.main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { emit(["event": "preview_done"]); exit(0) }
    }
    NSApp.run()
    exit(1)
}

/// mode: 0 run, 1 self-test, 2 preview.
@_cdecl("atelier_pilot_capture")
public func atelierPilotCapture(_ mode: Int32, _ prompt: Int32) -> Int32 {
    if mode == 1 {
        let failures = pilotSelfTest()
        emit(["event": "self_test", "failures": failures])
        return failures.isEmpty ? 0 : 1
    }
    NSApplication.shared.setActivationPolicy(.accessory)
    if mode == 2 { preview() }
    let pilot = Pilot()
    pilot.start(prompt: prompt != 0)
    DispatchQueue.global(qos: .userInitiated).async {
        while let line = readLine() { DispatchQueue.main.async { pilot.command(line) } }
        exit(0) // The app is gone.
    }
    // NSApp.run() can activate an accessory and take focus. Dispatch panel events without it.
    while true {
        autoreleasepool {
            if let event = NSApp.nextEvent(matching: .any, until: .distantFuture, inMode: .default, dequeue: true) {
                NSApp.sendEvent(event)
                NSApp.updateWindows()
            }
        }
        _ = pilot // Lives as long as the loop.
    }
}
