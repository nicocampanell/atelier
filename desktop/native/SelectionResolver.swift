import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct Rect: Codable, Equatable {
    let x: Double, y: Double, width: Double, height: Double
    init(_ a: CGPoint, _ b: CGPoint) {
        x = Double(min(a.x, b.x)); y = Double(min(a.y, b.y))
        width = Double(abs(a.x - b.x)); height = Double(abs(a.y - b.y))
    }
}
struct Selection: Codable {
    let kind: String
    let value: String
    let source: String
    let bundleId: String
    var url: String? = nil
    var rect: Rect? = nil
}
struct Output: Codable {
    let event: String
    var selection: Selection? = nil
    var rect: Rect? = nil
    var reason: String? = nil
    var accessibility: Bool? = nil
    var inputMonitoring: Bool? = nil
    var screenRecording: Bool? = nil
}
let outputLock = NSLock()
func send(_ output: Output) {
    guard let data = try? JSONEncoder().encode(output), var line = String(data: data, encoding: .utf8) else { return }
    line.append("\n")
    if let bytes = line.data(using: .utf8) {
        outputLock.lock()
        FileHandle.standardOutput.write(bytes)
        outputLock.unlock()
    }
}

func attr(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else { return nil }
    return result
}
func element(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
func string(_ value: CFTypeRef?) -> String? {
    guard let value else { return nil }
    if CFGetTypeID(value) == CFStringGetTypeID() { return value as? String }
    if CFGetTypeID(value) == CFURLGetTypeID() { return (value as? URL)?.absoluteString }
    return nil
}
func webURL(_ raw: String?) -> String? {
    guard let raw, raw.utf8.count <= 8192, let url = URL(string: raw),
          let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme), url.host != nil else { return nil }
    return url.absoluteString
}
func frame(_ e: AXUIElement) -> Rect? {
    guard let p = attr(e, kAXPositionAttribute as String), CFGetTypeID(p) == AXValueGetTypeID(),
          let s = attr(e, kAXSizeAttribute as String), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var position = CGPoint.zero; var size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &position), AXValueGetValue(s as! AXValue, .cgSize, &size),
          position.x.isFinite, position.y.isFinite, size.width.isFinite, size.height.isFinite,
          size.width > 0, size.height > 0 else { return nil }
    return Rect(position, CGPoint(x: position.x + size.width, y: position.y + size.height))
}
func selectedChildren(_ e: AXUIElement) -> [AXUIElement] {
    guard let value = attr(e, kAXSelectedChildrenAttribute as String), CFGetTypeID(value) == CFArrayGetTypeID(),
          let values = value as? [AnyObject] else { return [] }
    return values.prefix(20).compactMap { element($0) }
}
func isSecureField() -> Bool {
    guard AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication else { return false }
    let application = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(application, 0.15)
    guard let focused = element(attr(application, kAXFocusedUIElementAttribute as String)) else { return false }
    let role = string(attr(focused, kAXRoleAttribute as String)) ?? ""
    let subrole = string(attr(focused, kAXSubroleAttribute as String)) ?? ""
    return role == "AXSecureTextField" || subrole == "AXSecureTextField"
}
func resolve(at clicked: CGPoint? = nil) -> Output {
    guard AXIsProcessTrusted() else { return Output(event: "unavailable", reason: "accessibility_permission") }
    guard !isSecureField() else { return Output(event: "unavailable", reason: "secure_field") }
    guard let app = NSWorkspace.shared.frontmostApplication else { return Output(event: "unavailable", reason: "no_active_app") }
    let source = app.localizedName ?? "Application"; let bundle = app.bundleIdentifier ?? ""
    let appElement = AXUIElementCreateApplication(app.processIdentifier)
    let focused = element(attr(appElement, kAXFocusedUIElementAttribute as String))
    let window = element(attr(appElement, kAXFocusedWindowAttribute as String))
    let document = webURL(window.flatMap { string(attr($0, kAXDocumentAttribute as String)) })
    if let clicked {
        let system = AXUIElementCreateSystemWide()
        var hovered: AXUIElement?
        guard AXUIElementCopyElementAtPosition(system, Float(clicked.x), Float(clicked.y), &hovered) == .success, let start = hovered else {
            return Output(event:"unavailable",reason:"no_supported_selection")
        }
        var pid: pid_t = 0
        AXUIElementGetPid(start, &pid)
        let clickedApp = NSRunningApplication(processIdentifier:pid)
        let clickedSource = clickedApp?.localizedName ?? source
        let clickedBundle = clickedApp?.bundleIdentifier ?? bundle
        let clickedAppElement = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(clickedAppElement, 0.15)
        let clickedWindow = element(attr(clickedAppElement, kAXFocusedWindowAttribute as String))
        let clickedDocument = webURL(clickedWindow.flatMap { string(attr($0, kAXDocumentAttribute as String)) })
        var current: AXUIElement? = start
        var textCandidate: Selection?
        var imageCandidate: Selection?
        for _ in 0..<4 {
            guard let hovered = current else { break }
            AXUIElementSetMessagingTimeout(hovered, 0.15)
            let role = string(attr(hovered, kAXRoleAttribute as String)) ?? ""
            let subrole = string(attr(hovered, kAXSubroleAttribute as String)) ?? ""
            if role == "AXSecureTextField" || subrole == "AXSecureTextField" { return Output(event:"unavailable",reason:"secure_field") }
            if let raw = string(attr(hovered, kAXURLAttribute as String)) {
                if let url = URL(string: raw), url.isFileURL {
                    return Output(event:"selection",selection:Selection(kind:"file",value:url.path,source:clickedSource,bundleId:clickedBundle,rect:frame(hovered)))
                }
                if let link = webURL(raw), ["AXImage","AXLink"].contains(role) {
                    return Output(event:"selection",selection:Selection(kind:role == "AXImage" ? "image" : "url",value:link,source:clickedSource,bundleId:clickedBundle,url:clickedDocument,rect:frame(hovered)))
                }
            }
            if role == "AXImage", let bounds = frame(hovered) {
                if imageCandidate == nil { imageCandidate = Selection(kind:"image",value:"",source:clickedSource,bundleId:clickedBundle,url:clickedDocument,rect:bounds) }
            }
            if role == "AXStaticText", let text = string(attr(hovered, kAXValueAttribute as String)), !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
                if textCandidate == nil { textCandidate = Selection(kind:"text",value:String(text.prefix(20000)),source:clickedSource,bundleId:clickedBundle,url:clickedDocument,rect:frame(hovered)) }
            }
            if ["AXTextField","AXTextArea"].contains(role), let text = string(attr(hovered,kAXSelectedTextAttribute as String)), !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
                if textCandidate == nil { textCandidate = Selection(kind:"text",value:String(text.prefix(20000)),source:clickedSource,bundleId:clickedBundle,url:clickedDocument,rect:frame(hovered)) }
            }
            current = element(attr(hovered,kAXParentAttribute as String))
        }
        if let imageCandidate { return Output(event:"selection",selection:imageCandidate) }
        if let textCandidate { return Output(event:"selection",selection:textCandidate) }
        return Output(event:"unavailable",reason:"no_supported_selection")
    }
    // Finder exposes selected items through accessibility when its current view supports it.
    if bundle == "com.apple.finder" {
        let candidates = (focused.map { [$0] + selectedChildren($0) } ?? []) + (window.map { selectedChildren($0) } ?? [])
        for candidate in candidates {
            guard let raw = string(attr(candidate, kAXURLAttribute as String)), let url = URL(string: raw), url.isFileURL else { continue }
            return Output(event: "selection", selection: Selection(kind: "file", value: url.path, source: source, bundleId: bundle, rect: frame(candidate)))
        }
    }
    if let focused, let value = string(attr(focused, kAXSelectedTextAttribute as String)), !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        let text = String(value.prefix(20000))
        let link = webURL(text.trimmingCharacters(in: .whitespacesAndNewlines))
        return Output(event: "selection", selection: Selection(kind: link == nil ? "text" : "url", value: link ?? text, source: source, bundleId: bundle, url: document, rect: frame(focused)))
    }
    // A pointed-at image or link is accepted only when it exposes a public URL.
    let point = NSEvent.mouseLocation
    let quartz = CGEvent(source: nil)?.location ?? point
    let system = AXUIElementCreateSystemWide()
    var hovered: AXUIElement?
    if AXUIElementCopyElementAtPosition(system, Float(quartz.x), Float(quartz.y), &hovered) == .success, let hovered {
        let role = string(attr(hovered, kAXRoleAttribute as String)) ?? ""
        if ["AXImage", "AXLink"].contains(role) {
            if let link = webURL(string(attr(hovered, kAXURLAttribute as String))) {
                return Output(event: "selection", selection: Selection(kind: role == "AXImage" ? "image" : "url", value: link, source: source, bundleId: bundle, url: document, rect: frame(hovered)))
            }
            if role == "AXImage", let bounds = frame(hovered) {
                return Output(event: "selection", selection: Selection(kind: "image", value: "", source: source, bundleId: bundle, url: document, rect: bounds))
            }
        }
    }
    return Output(event: "unavailable", reason: "no_supported_selection")
}

@_cdecl("atelier_resolve")
func atelierResolve(_ hasPoint: Int32, _ x: Double, _ y: Double) -> UnsafeMutablePointer<CChar>? {
    let output = resolve(at: hasPoint != 0 ? CGPoint(x:x,y:y) : nil)
    guard let data = try? JSONEncoder().encode(output), let json = String(data:data,encoding:.utf8) else { return nil }
    return strdup(json)
}
@_cdecl("atelier_request_screen")
func atelierRequestScreen() -> Int32 { CGRequestScreenCaptureAccess() ? 1 : 0 }
@_cdecl("atelier_free")
func atelierFree(_ value: UnsafeMutablePointer<CChar>?) { free(value) }
