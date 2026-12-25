import Foundation

// Pure logic of the pilot capture: no AppKit or live accessibility, so the self-test can cover it.

private let browserBundles = ["com.apple.Safari", "com.apple.SafariTechnologyPreview", "com.google.Chrome", "org.chromium.Chromium",
                              "com.microsoft.edgemac", "org.mozilla.firefox", "org.mozilla.nightly", "com.brave.Browser",
                              "company.thebrowser.Browser", "company.thebrowser.dia", "com.operasoftware.Opera",
                              "com.vivaldi.Vivaldi", "app.zen-browser.zen", "com.kagi.kagimacOS"]

/// Matches release channels and installed web apps too (com.google.Chrome.beta, …Chrome.app.<id>).
func isBrowser(_ bundle: String?, _ installed: Set<String>) -> Bool {
    guard let bundle else { return false }
    return installed.contains(bundle) || browserBundles.contains { bundle == $0 || bundle.hasPrefix($0 + ".") }
}

/// A snapshot of one accessibility element.
struct AXNode {
    var role = ""
    var classes: Set<String> = []
    var text = ""
    var url: String? = nil
    var children: [AXNode] = []
}

struct SlackMessage: Equatable {
    var sender: String? = nil
    var body: String? = nil
    var url: String? = nil
}

private let rowClasses = ["c-message_kit__background", "c-message_kit__message", "c-message"]

/// Picks the ancestors that may be the clicked message, best first. `chain` runs from the hit element outwards.
/// Every candidate still has to pass `slackMessage`, so a list row that is not a message is rejected.
func messageCandidates(_ chain: [AXNode]) -> [Int] {
    var found: [Int] = []
    for name in rowClasses { found += chain.indices.filter { chain[$0].classes.contains(name) } }
    // Chromium can flatten the styled containers away. The row directly under a list remains.
    found += chain.indices.filter { $0 + 1 < chain.count && chain[$0 + 1].role == "AXList" }
    var seen = Set<Int>()
    return found.filter { seen.insert($0).inserted }
}

func isSlackPermalink(_ raw: String) -> Bool {
    guard let url = URL(string: raw), url.scheme == "https", let host = url.host, host.hasSuffix(".slack.com") else { return false }
    return url.path.range(of: "^/archives/[A-Z0-9]+/p[0-9]+$", options: .regularExpression) != nil
}

private func walk(_ node: AXNode, _ visit: (AXNode) -> Bool) {
    if visit(node) { node.children.forEach { walk($0, visit) } }
}

private let blockClasses: Set<String> = ["p-rich_text_section", "p-rich_text_list", "p-rich_text_preformatted", "p-rich_text_quote"]
private let bodyClasses: Set<String> = ["c-message_kit__blocks", "p-rich_text_block", "c-message__body"]
private let chromeClasses: Set<String> = ["c-message__sender", "c-message__sender_button", "c-timestamp", "c-reaction_bar",
                                          "c-reaction", "c-message__reply_bar", "c-message_actions__container"]

private func joinedText(_ node: AXNode, skipping: Set<String>) -> String {
    var out = ""
    walk(node) { n in
        if !n.classes.isDisjoint(with: skipping) || (n.url.map(isSlackPermalink) ?? false) { return false }
        if !n.classes.isDisjoint(with: blockClasses) && !out.isEmpty && !out.hasSuffix("\n") { out += "\n" }
        if n.role == "AXStaticText" { out += n.text }
        return true
    }
    return out.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// Reads one message row. Returns nil unless the row identifies itself as a message.
func slackMessage(_ row: AXNode) -> SlackMessage? {
    var message = SlackMessage()
    var isMessage = false
    var bodies: [AXNode] = []
    var rows = 0
    walk(row) { n in
        if n.classes.contains("c-message_kit__background") { rows += 1 }
        if !n.classes.isDisjoint(with: rowClasses) { isMessage = true }
        if message.url == nil, let url = n.url, isSlackPermalink(url) { message.url = url; isMessage = true }
        if message.sender == nil, !n.classes.isDisjoint(with: ["c-message__sender", "c-message__sender_button"]) {
            var name = n.text
            if name.isEmpty { walk(n) { if $0.role == "AXStaticText" { name += $0.text }; return true } }
            if !name.isEmpty { message.sender = String(name.prefix(100)) }
        }
        return true
    }
    // A container holding several messages is not "the clicked message".
    var permalinks = Set<String>()
    walk(row) { n in if let url = n.url, isSlackPermalink(url), !url.isEmpty { permalinks.insert(url) }; return true }
    guard isMessage, rows <= 1, permalinks.count <= 1 else { return nil }
    walk(row) { n in
        if !n.classes.isDisjoint(with: bodyClasses) { bodies.append(n); return false }
        return true
    }
    var body = bodies.map { joinedText($0, skipping: chromeClasses) }.filter { !$0.isEmpty }.joined(separator: "\n")
    if bodies.isEmpty { body = joinedText(row, skipping: chromeClasses) }
    if !body.isEmpty { message.body = String(body.prefix(20000)) }
    return message
}

/// "general (Channel) - Acme - Slack" → "general"
func slackChannel(_ windowTitle: String) -> String? {
    var name = windowTitle.components(separatedBy: " - ").first ?? ""
    if let paren = name.range(of: " \\([^)]*\\)$", options: .regularExpression) { name.removeSubrange(paren) }
    name = name.trimmingCharacters(in: CharacterSet(charactersIn: "*! "))
    return name.isEmpty || name == "Slack" ? nil : String(name.prefix(100))
}

func slackTitle(sender: String?, channel: String?) -> String {
    switch (sender, channel) {
    case let (s?, c?) where s != c: return "\(s) in \(c)"
    case let (s?, _): return s
    case let (nil, c?): return "Message in \(c)"
    default: return "Slack message"
    }
}

/// One JSON-RPC reply, sent either as plain JSON or as server-sent events.
func mcpReply(_ data: Data, contentType: String) -> [String: Any]? {
    func object(_ data: Data) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] }
    guard contentType.contains("text/event-stream") else { return object(data) }
    let text = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\r\n", with: "\n")
    for event in text.components(separatedBy: "\n\n") {
        let payload = event.split(separator: "\n").filter { $0.hasPrefix("data:") }
            .map { String($0.dropFirst(5)).trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")
        if let reply = object(Data(payload.utf8)), reply["id"] != nil { return reply }
    }
    return nil
}

/// Name of the first node in Figma's get_metadata XML, which is the selection itself.
func figmaName(_ metadata: String) -> String? {
    guard let match = metadata.range(of: "\\sname=\"[^\"]*\"", options: .regularExpression) else { return nil }
    var name = String(metadata[match].drop { $0 != "\"" }.dropFirst().dropLast())
    for (entity, value) in [("&quot;", "\""), ("&apos;", "'"), ("&lt;", "<"), ("&gt;", ">"), ("&amp;", "&")] {
        name = name.replacingOccurrences(of: entity, with: value)
    }
    return name.isEmpty ? nil : String(name.prefix(200))
}

/// Largest size with the image's aspect inside the bounds, never enlarged.
func fitted(_ size: CGSize, into bounds: CGSize) -> CGSize {
    guard size.width > 0, size.height > 0 else { return bounds }
    let scale = min(1, bounds.width / size.width, bounds.height / size.height)
    return CGSize(width: size.width * scale, height: size.height * scale)
}

func pilotSelfTest() -> [String] {
    var failures: [String] = []
    func check(_ ok: Bool, _ name: String) { if !ok { failures.append(name) } }
    func text(_ s: String) -> AXNode { AXNode(role: "AXStaticText", text: s) }
    func group(_ classes: Set<String>, _ children: [AXNode], role: String = "AXGroup") -> AXNode { AXNode(role: role, classes: classes, children: children) }
    let link = "https://acme.slack.com/archives/C012AB/p1712345678123456"
    let row = group(["c-message_kit__background"], [
        group(["c-message__sender"], [text("Sam")]),
        AXNode(role: "AXLink", url: link, children: [text("9:41")]),
        group(["c-message_kit__blocks"], [group(["p-rich_text_section"], [text("Ship "), text("it")]), group(["p-rich_text_section"], [text("today")])]),
        group(["c-reaction_bar"], [text("3")]),
    ])
    check(slackMessage(row) == SlackMessage(sender: "Sam", body: "Ship it\ntoday", url: link), "message")
    let flat = AXNode(role: "AXGroup", children: [AXNode(role: "AXLink", url: link, children: [text("9:41")]), text("hello")])
    check(slackMessage(flat)?.body == "hello", "flattened row")
    check(slackMessage(group([], [text("sidebar")])) == nil, "not a message")
    check(slackMessage(group([], [row, row])) == nil, "two messages")
    let chain = [text("x"), group(["c-message_kit__blocks"], []), group(["c-message_kit__background"], []), group([], [], role: "AXList")]
    check(messageCandidates(chain) == [2], "row candidate")
    check(messageCandidates([text("composer"), group([], [])]).isEmpty, "composer")
    check(!isSlackPermalink("https://evil.example/archives/C1/p1") && !isSlackPermalink("https://acme.slack.com/messages/C1"), "permalink")
    check(slackChannel("general (Channel) - Acme - Slack") == "general" && slackChannel("Slack") == nil, "channel")
    check(slackTitle(sender: "Sam", channel: "general") == "Sam in general" && slackTitle(sender: nil, channel: nil) == "Slack message", "title")
    check(figmaName("<frame id=\"1:2\" name=\"Home &amp; more\" x=\"0\">") == "Home & more" && figmaName("<frame id=\"1\">") == nil, "figma name")
    let sse = Data("event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{}}\r\n\r\n".utf8)
    check(mcpReply(sse, contentType: "text/event-stream")?["id"] as? Int == 2, "sse")
    check(mcpReply(Data("nope".utf8), contentType: "application/json") == nil, "bad reply")
    check(fitted(CGSize(width: 1000, height: 500), into: CGSize(width: 200, height: 200)) == CGSize(width: 200, height: 100), "fit")
    check(isBrowser("com.google.Chrome", []) && isBrowser("com.google.Chrome.canary", []) && isBrowser("x.y", ["x.y"]), "browser")
    check(!isBrowser("com.figma.Desktop", []) && !isBrowser("com.tinyspeck.slackmacgap", []) && !isBrowser(nil, []), "not a browser")
    var option = OptionTap()
    check(!option.flags(true, other: false, at: 0) && !option.flags(false, other: false, at: 0.1)
        && !option.flags(true, other: false, at: 0.2) && option.flags(false, other: false, at: 0.3), "double option")
    _ = option.flags(true, other: false, at: 1); _ = option.flags(false, other: false, at: 1.1); option.cancel()
    check(!option.flags(true, other: false, at: 1.2) && !option.flags(false, other: false, at: 1.3), "typing cancels")
    return failures
}
