import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct OptionTap {
    var down = false
    var invalid = false
    var lastRelease: TimeInterval?
    mutating func flags(_ option: Bool, other: Bool, at time: TimeInterval) -> Bool {
        if other { invalid = true; lastRelease = nil }
        if option && !down { down = true; invalid = other }
        if !option && down {
            down = false
            defer { invalid = false }
            guard !invalid else { lastRelease = nil; return false }
            if let lastRelease, time >= lastRelease, time - lastRelease <= 0.55 {
                self.lastRelease = nil
                return true
            }
            lastRelease = time
        }
        return false
    }
    mutating func cancel() { invalid = true; lastRelease = nil }
}
func selfTest() -> Bool {
    var option = OptionTap()
    guard !option.flags(true,other:false,at:0), !option.flags(false,other:false,at:0.1),
          !option.flags(true,other:false,at:0.2), option.flags(false,other:false,at:0.3) else { return false }
    guard !option.flags(true,other:false,at:0.4), !option.flags(false,other:false,at:0.5),
          !option.flags(true,other:false,at:0.6), option.flags(false,other:false,at:0.7) else { return false }
    _ = option.flags(true,other:false,at:1); _ = option.flags(false,other:false,at:1.1)
    _ = option.flags(true,other:false,at:1.2); option.cancel()
    guard !option.flags(false,other:false,at:1.3) else { return false }
    _ = option.flags(true,other:false,at:2); _ = option.flags(false,other:false,at:2.1)
    _ = option.flags(true,other:true,at:2.2)
    guard !option.flags(false,other:false,at:2.3) else { return false }
    _ = option.flags(true,other:false,at:3); _ = option.flags(false,other:false,at:3.1)
    _ = option.flags(true,other:false,at:4)
    guard !option.flags(false,other:false,at:4.1) else { return false }
    _ = option.flags(true,other:false,at:5)
    guard !option.flags(false,other:false,at:5.5) else { return false }
    _ = option.flags(true,other:false,at:5.55)
    guard option.flags(false,other:false,at:6.0) else { return false }
    return webURL("javascript:alert(1)") == nil && webURL("https://example.com/") != nil
}

let args = CommandLine.arguments
if args.contains("--self-test") { exit(selfTest() ? 0 : 1) }
if args.contains("--status") {
    send(Output(event:"permission",accessibility:AXIsProcessTrusted(),inputMonitoring:CGPreflightListenEventAccess(),screenRecording:CGPreflightScreenCaptureAccess())); exit(0)
}
if args.contains("--request-input") {
    let input = CGRequestListenEventAccess()
    send(Output(event:"permission",accessibility:AXIsProcessTrusted(),inputMonitoring:input,screenRecording:CGPreflightScreenCaptureAccess())); exit(0)
}
if args.contains("--request-screen") {
    let screen = CGRequestScreenCaptureAccess()
    send(Output(event:"permission",accessibility:AXIsProcessTrusted(),inputMonitoring:CGPreflightListenEventAccess(),screenRecording:screen)); exit(0)
}
if args.contains("--request") {
    let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    let ax = AXIsProcessTrustedWithOptions(options)
    let input = CGRequestListenEventAccess()
    send(Output(event: "permission", accessibility: ax, inputMonitoring: input, screenRecording: CGPreflightScreenCaptureAccess())); exit(0)
}
if args.contains("--resolve") { send(resolve()); exit(0) }
var keepFocus = args.contains("--keep-focus")
final class CapturePanel: NSPanel {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { !keepFocus }
    override func cancelOperation(_ sender: Any?) { onEscape?() }
    override func keyDown(with event: NSEvent) { if event.keyCode == 53 { onEscape?() } else { super.keyDown(with:event) } }
}
final class SelectionView: NSView {
    var drag: NSRect?
    var instruction = "Select element · Drag to capture · Esc to cancel"
    var onDown: (() -> Void)?
    var onDrag: (() -> Void)?
    var onUp: (() -> Void)?
    var onEscape: (() -> Void)?
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { onDown?() }
    override func mouseDragged(with event: NSEvent) { onDrag?() }
    override func mouseUp(with event: NSEvent) { onUp?() }
    override func keyDown(with event: NSEvent) { if event.keyCode == 53 { onEscape?() } }
    override func cancelOperation(_ sender: Any?) { onEscape?() }
    override func draw(_ dirtyRect: NSRect) {
        NSColor(calibratedWhite: 0, alpha: 0.08).setFill(); bounds.fill()
        NSColor(calibratedRed: 0.30, green: 0.52, blue: 1.0, alpha: 0.95).setStroke()
        let border = NSBezierPath(rect: bounds.insetBy(dx: 3, dy: 3)); border.lineWidth = 3; border.stroke()
        let label = instruction as NSString
        let font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        let attrs: [NSAttributedString.Key: Any] = [.font:font, .foregroundColor:NSColor.white]
        let size = label.size(withAttributes: attrs)
        let pill = NSRect(x: (bounds.width - size.width) / 2 - 12, y: bounds.height - 69, width: size.width + 24, height: 30)
        NSColor(calibratedWhite:0.12, alpha:0.92).setFill()
        NSBezierPath(roundedRect:pill, xRadius:10, yRadius:10).fill()
        label.draw(at:NSPoint(x:pill.minX + 12, y:pill.minY + 7), withAttributes:attrs)
        if let drag {
            NSColor(calibratedRed:0.30,green:0.52,blue:1.0,alpha:0.12).setFill(); drag.fill()
            let line = NSBezierPath(rect: drag.insetBy(dx:1,dy:1)); line.lineWidth = 2; line.stroke()
        }
    }
}
final class SelectionOverlay {
    private var windows: [(CapturePanel, SelectionView, NSScreen)] = []
    func arm(interactive: Bool, figma: Bool, down: @escaping () -> Void, drag: @escaping () -> Void, up: @escaping () -> Void, cancel: @escaping () -> Void) {
        hide()
        for screen in NSScreen.screens {
            let p = CapturePanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false; p.ignoresMouseEvents = !interactive
            p.level = .screenSaver; p.sharingType = .none
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            let view = SelectionView(frame:NSRect(origin:.zero,size:screen.frame.size))
            if figma { view.instruction = "Click a Figma frame · Esc to cancel" }
            view.onDown = down; view.onDrag = drag; view.onUp = up; view.onEscape = cancel
            p.contentView = view
            p.onEscape = cancel
            p.orderFrontRegardless()
            windows.append((p,view,screen))
        }
        if interactive, let first = windows.first, first.0.canBecomeKey {
            first.0.makeKeyAndOrderFront(nil)
            first.0.makeFirstResponder(first.1)
            DispatchQueue.main.async { [weak panel = first.0, weak view = first.1] in
                guard let panel, let view, panel.isVisible else { return }
                panel.makeKey(); panel.makeFirstResponder(view)
            }
        }
    }
    func drawDrag(_ rect: Rect) {
        guard let primary = NSScreen.screens.first else { return }
        let global = NSRect(x:rect.x, y:Double(primary.frame.maxY)-rect.y-rect.height, width:rect.width, height:rect.height)
        for (_,view,screen) in windows {
            view.drag = global.offsetBy(dx:-screen.frame.minX,dy:-screen.frame.minY)
            view.needsDisplay = true
        }
    }
    func visibleOnDisplay() -> Bool {
        windows.contains { panel, _, screen in panel.isVisible && panel.frame.equalTo(screen.frame) }
    }
    func hide() { for (panel,_,_) in windows { panel.orderOut(nil) }; windows.removeAll() }
}
NSApplication.shared.setActivationPolicy(.accessory)
let overlay = SelectionOverlay()
let standalone = args.contains("--select")
let preview = args.contains("--preview-test")
var armed = false
var origin: CGPoint?
var figmaPid: pid_t?
func point() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
func endSelection(_ location: CGPoint) {
    let start = origin; origin = nil; armed = false; overlay.hide()
    if let start {
        let rect = Rect(start, location)
        if rect.width >= 4 && rect.height >= 4 {
            send(Output(event:"region",rect:rect))
            if standalone { NSApplication.shared.terminate(nil) }
        } else {
            send(Output(event:"point",rect:Rect(location,CGPoint(x:location.x + 1,y:location.y + 1))))
            if standalone { NSApplication.shared.terminate(nil) }
        }
    } else if standalone { NSApplication.shared.terminate(nil) }
}
func cancelSelection() {
    guard armed else { return }
    armed = false; origin = nil; figmaPid = nil; overlay.hide(); send(Output(event:"cancelled"))
    if standalone { NSApplication.shared.terminate(nil) }
}
@discardableResult
func armSelection(interactive: Bool, figma: Bool = false) -> Bool {
    guard !isSecureField() else { send(Output(event:"unavailable",reason:"secure_field")); return false }
    armed = true; origin = nil
    overlay.arm(interactive:interactive, figma:figma,
        down:{ origin = point() },
        drag:{ if let origin { overlay.drawDrag(Rect(origin,point())) } },
        up:{ endSelection(point()) },
        cancel:{ cancelSelection() })
    guard overlay.visibleOnDisplay() else { armed = false; overlay.hide(); send(Output(event:"unavailable",reason:"overlay_not_visible")); return false }
    return true
}
if standalone || preview {
    guard armSelection(interactive:standalone) else { exit(1) }
    send(Output(event:"ready"))
    if preview {
        DispatchQueue.main.asyncAfter(deadline:.now() + 0.7) {
            let visible = overlay.visibleOnDisplay()
            send(Output(event:visible ? "preview_visible" : "unavailable",reason:visible ? nil : "overlay_not_visible"))
            overlay.hide()
            exit(visible ? 0 : 1)
        }
    }
    if args.contains("--keep-focus") {
        // NSApplication.run() can activate an accessory on launch. Dispatch
        // panel mouse events without taking the host's keyboard focus.
        while armed {
            autoreleasepool {
                if let event = NSApp.nextEvent(matching: .any, until: .distantFuture, inMode: .default, dequeue: true) {
                    NSApp.sendEvent(event)
                    NSApp.updateWindows()
                }
            }
        }
        // A click may still be resolving asynchronously.
        RunLoop.main.run()
    } else {
        NSApplication.shared.run()
    }
    exit(0)
}
let ax = AXIsProcessTrusted(); let input = CGPreflightListenEventAccess()
send(Output(event:"permission",accessibility:ax,inputMonitoring:input,screenRecording:CGPreflightScreenCaptureAccess()))
guard input || ax else { send(Output(event:"unavailable",reason:"input_monitoring_permission")); exit(1) }
var optionTap = OptionTap()
var activeTap: CFMachPort?
let mask = [CGEventType.flagsChanged, .leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .otherMouseDown, .scrollWheel, .keyDown].reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
let callback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout {
        optionTap = OptionTap()
        if let activeTap {
            CGEvent.tapEnable(tap:activeTap,enable:true)
            if !CGEvent.tapIsEnabled(tap:activeTap) {
                send(Output(event:"unavailable",reason:"event_tap_disabled"))
                exit(1)
            }
        }
        return Unmanaged.passUnretained(event)
    }
    if armed {
        if type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == 53 {
            DispatchQueue.main.async { cancelSelection() }
        } else if let pid = figmaPid {
            switch type {
            case .leftMouseDown:
                let modifiers: CGEventFlags = [.maskControl,.maskCommand,.maskShift,.maskAlternate]
                if event.flags.intersection(modifiers).isEmpty { origin = event.location }
                else { DispatchQueue.main.async { cancelSelection() } }
            case .leftMouseUp:
                let location = event.location
                if origin != nil {
                    origin = nil
                    DispatchQueue.main.async {
                        guard armed, figmaPid == pid else { return }
                        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { cancelSelection(); return }
                        armed = false; figmaPid = nil; overlay.hide()
                        send(Output(event:"figma",rect:Rect(location,CGPoint(x:location.x + 1,y:location.y + 1))))
                    }
                }
            case .leftMouseDragged:
                if let origin, hypot(event.location.x - origin.x, event.location.y - origin.y) >= 4 {
                    DispatchQueue.main.async { cancelSelection() }
                }
            case .rightMouseDown, .otherMouseDown:
                DispatchQueue.main.async { cancelSelection() }
            default: break
            }
        }
        return Unmanaged.passUnretained(event)
    }
    if type == .tapDisabledByUserInput {
        send(Output(event:"unavailable",reason:"event_tap_disabled"))
        exit(1)
    }
    if NSWorkspace.shared.isVoiceOverEnabled {
        optionTap = OptionTap()
        return Unmanaged.passUnretained(event)
    }
    switch type {
    case .flagsChanged:
        let flags = event.flags
        let other = flags.contains(.maskControl) || flags.contains(.maskCommand) || flags.contains(.maskShift) || flags.contains(.maskSecondaryFn)
        if optionTap.flags(flags.contains(.maskAlternate),other:other,at:ProcessInfo.processInfo.systemUptime) {
            send(Output(event:"select"))
        }
    case .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .keyDown:
        optionTap.cancel()
    default: break
    }
    return Unmanaged.passUnretained(event)
}
guard let tap = CGEvent.tapCreate(tap:.cgSessionEventTap,place:.headInsertEventTap,options:.listenOnly,eventsOfInterest:mask,callback:callback,userInfo:nil) else {
    send(Output(event:"unavailable",reason:"event_tap_failed")); exit(1)
}
activeTap = tap
let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault,tap,0)
CFRunLoopAddSource(CFRunLoopGetCurrent(),source,.commonModes)
CGEvent.tapEnable(tap:tap,enable:true)
guard CGEvent.tapIsEnabled(tap:tap) else { send(Output(event:"unavailable",reason:"event_tap_disabled")); exit(1) }
send(Output(event:"ready"))
// The parent owns selector state and can use this already-running AppKit process.
DispatchQueue.global(qos:.userInteractive).async {
    while let command = readLine() {
        DispatchQueue.main.async {
            if command == "cancel" { cancelSelection(); return }
            guard !armed, ["select", "select-keep-focus", "select-element"].contains(command) else { return }
            keepFocus = command == "select-keep-focus"
            let front = NSWorkspace.shared.frontmostApplication
            let figma = command == "select" && front?.bundleIdentifier == "com.figma.Desktop"
            figmaPid = figma ? front?.processIdentifier : nil
            if armSelection(interactive:!figma, figma:figma) { send(Output(event:"armed")) }
            else { figmaPid = nil }
        }
    }
}
let workspace = NSWorkspace.shared.notificationCenter
let activation = workspace.addObserver(forName:NSWorkspace.didActivateApplicationNotification,object:nil,queue:.main) { _ in
    if let pid = figmaPid, NSWorkspace.shared.frontmostApplication?.processIdentifier != pid { cancelSelection() }
}
// Dispatch AppKit panel input without activating the monitor or moving keyboard focus.
while true {
    autoreleasepool {
        if let event = NSApp.nextEvent(matching:.any,until:.distantFuture,inMode:.default,dequeue:true) {
            NSApp.sendEvent(event)
            NSApp.updateWindows()
        }
    }
}
