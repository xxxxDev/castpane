import Foundation

// The page's requests, read once from the JSON the server relays and checked field by
// field. Every number from the page passes `Field`: a value that is not a finite number
// (a string, a Bool, NaN, ±infinity, 1e300 for a whole number) makes the request invalid
// instead of reaching an Int conversion that would stop the app.

enum Field {
    /// A finite number, or nil: missing, not a number, a JSON true/false, NaN or ±infinity.
    static func number(_ v: Any?) -> Double? {
        guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
        let d = n.doubleValue
        return d.isFinite ? d : nil
    }

    /// A whole number inside `range`, exactly as sent (no rounding, no clamping): for ids.
    static func exactInt(_ v: Any?, in range: ClosedRange<Int>) -> Int? {
        guard let d = number(v), let i = Int(exactly: d), range.contains(i) else { return nil }
        return i
    }

    /// A finite number brought into `range` while still a Double, then made whole. Missing
    /// gives `fallback`; present but not a finite number gives nil.
    static func clampedInt(_ v: Any?, _ range: ClosedRange<Int>, default fallback: Int) -> Int? {
        if v == nil || v is NSNull { return fallback }
        guard let d = number(v) else { return nil }
        return Int(max(Double(range.lowerBound), min(Double(range.upperBound), d.rounded(.towardZero))))
    }
}

enum Request: Equatable, Sendable {
    case status, permissions, list, stop, ack, keyFrame
    /// The picture stopped with the window made the device's shape left so (CastpaneOS's desk,
    /// another of its windows coming to the front): put back with the rest when the page leaves.
    case stopKeeping
    /// The list with thumbnails this wide (the switcher's cards; 320 otherwise).
    case listSized(Int)
    /// Pictures of a few windows (CastpaneOS's desk, those not in front), this wide.
    case shots(ids: [Int], width: Int)
    /// `n`: the page's number for this start (`sn` on the wire, 1…2³¹−1; its own name, apart from
    /// the `n` of the clipboard and fit), given back in its answer (`started`, or an error where
    /// `start`), so the answer is that start's and not a start of the Mac's own; 0 when the page
    /// gave none.
    case start(kind: String, id: Int, maxWidth: Int, fps: Int, bitrate: Int, hevc: Bool = false, cursor: Bool = true, n: Int = 0)
    case move(x: Double, y: Double)
    case button(Int, down: Bool, x: Double, y: Double)
    case probe(x: Double, y: Double, n: Double)
    case scroll(dx: Double, dy: Double, x: Double, y: Double)
    case key(code: String, down: Bool, mods: [String])
    case text(String)
    /// `n`: the page's number for the request (1…2³¹−1), given back in the answer so a late answer
    /// is never taken for a later request's; 0 when the page gave none (a page from before).
    case clipboardGet(n: Int = 0)
    case clipboardSet(String, n: Int = 0)
    case apps
    case icons([String])
    case launch(String, newWindow: Bool = false)
    /// A window made `width` × `height` points (the device's shape); `unfit` puts it back.
    /// `keep`: one made so before is left so rather than put back (CastpaneOS's desk, where
    /// each window keeps the shape of its own box).
    case fit(id: Int, width: Int, height: Int, n: Int = 0, keep: Bool = false)
    case unfit
    /// A window closed on the Mac, as its close button would (the switcher's swipe up).
    case close(id: Int)
    /// A window put in the Dock, as its yellow button would.
    case minimize(id: Int)
    /// A window brought forward on the Mac as a click on it in the Dock would (out of the Dock,
    /// its desktop shown), with no picture of it started: the whole screen's Dock.
    case raise(id: Int)
    /// An app quit as ⌘Q would: it may ask about unsaved documents on the Mac first. With
    /// `force`, as Force Quit does: no question, nothing saved.
    case quit(String, force: Bool = false)
    /// The apps kept in the Mac's Dock, in its order.
    case dock
    /// A folder or file kept at the right of the Dock, by its place there (0…63), opened.
    case dockOpen(Int, name: String)
    /// The Trash, opened in the Finder.
    case dockOpenTrash
    /// The Mac's password typed into its lock screen; never kept or logged.
    case unlock(String)
    /// A known request with a field out of shape; `t` is what it was, for an error answer (with
    /// the request's number, when it had a good one).
    case invalid(String, n: Int = 0)

    /// Display and window ids are 32-bit (CGDirectDisplayID, CGWindowID).
    static let ids = 0...Int(UInt32.max)

    /// A request's number as the page gave it: a whole number 1…2³¹−1, or 0 when it is absent or
    /// anything else (the answer then carries none).
    static func number(_ v: Any?) -> Int { Field.exactInt(v, in: 1...Int(Int32.max)) ?? 0 }
    /// A JSON true only: absent, false, a number or a string is false.
    static func isTrue(_ v: Any?) -> Bool { (v as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false }

    /// A bundle id as the page may name one: letters, digits, dots, dashes, underscores.
    static func bundleID(_ v: Any?) -> String? {
        guard let b = v as? String, b.utf8.count <= 200, !b.isEmpty,
              b.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "." || $0 == "-" || $0 == "_") }) else { return nil }
        return b
    }

    /// The request in `msg`, `.invalid` when a field is wrong, nil for an unknown `t`.
    static func parse(_ msg: [String: Any]) -> Request? {
        guard let t = msg["t"] as? String else { return nil }
        func point() -> (Double, Double)? {
            guard let x = Field.number(msg["x"]), let y = Field.number(msg["y"]) else { return nil }
            return (x, y)
        }
        switch t {
        case "status": return .status
        case "permissions": return .permissions
        case "list":
            guard msg["thumb"] != nil else { return .list }
            guard let w = Field.exactInt(msg["thumb"], in: 160...800) else { return .invalid(t) }
            return .listSized(w)
        case "shots":
            guard let raw = msg["ids"] as? [Any], (1...4).contains(raw.count) else { return .invalid(t) }
            let ids = raw.compactMap { Field.exactInt($0, in: 0...Int(UInt32.max)) }
            guard ids.count == raw.count, Set(ids).count == ids.count,
                  let w = msg["thumb"] == nil ? 1200 : Field.exactInt(msg["thumb"], in: 160...2400) else { return .invalid(t) }
            return .shots(ids: ids, width: w)
        case "stop": return isTrue(msg["keep"]) ? .stopKeeping : .stop
        case "ack": return .ack
        case "key-frame": return .keyFrame
        case "clipboard-get": return .clipboardGet(n: number(msg["n"]))
        case "clipboard-set":
            guard let s = msg["s"] as? String, !s.isEmpty, s.utf16.count <= Clipboard.maxLength else { return .invalid(t) }
            return .clipboardSet(s, n: number(msg["n"]))
        case "apps": return .apps
        case "dock": return .dock
        case "dock-open":
            // Exactly one: a place in the Dock's list with the name it had there (opened only if
            // it is still the one at that place), or trash as a JSON true.
            let trash = msg["trash"]
            if trash == nil {
                guard let i = Field.exactInt(msg["index"], in: 0...63), let name = msg["name"] as? String,
                      !name.isEmpty, name.utf16.count <= 200 else { return .invalid(t) }
                return .dockOpen(i, name: name)
            }
            guard msg["index"] == nil, let b = trash as? NSNumber, CFGetTypeID(b) == CFBooleanGetTypeID(), b.boolValue else { return .invalid(t) }
            return .dockOpenTrash
        case "unfit": return .unfit
        case "close":
            guard let id = Field.exactInt(msg["id"], in: ids) else { return .invalid(t) }
            return .close(id: id)
        case "minimize":
            guard let id = Field.exactInt(msg["id"], in: ids) else { return .invalid(t) }
            return .minimize(id: id)
        case "raise":
            guard let id = Field.exactInt(msg["id"], in: ids) else { return .invalid(t) }
            return .raise(id: id)
        case "icons":
            guard let list = msg["bundles"] as? [Any], list.count <= 40 else { return .invalid(t) }
            let bundles = list.compactMap { $0 as? String }.filter { $0.utf8.count <= 200 }
            return .icons(bundles)
        case "launch":
            // A new window of an app running (its ⌘N), a JSON boolean only.
            guard let b = bundleID(msg["bundle"]),
                  msg["newWindow"] == nil || (msg["newWindow"] as? NSNumber).map({ CFGetTypeID($0) == CFBooleanGetTypeID() }) == true
            else { return .invalid(t) }
            return .launch(b, newWindow: (msg["newWindow"] as? NSNumber)?.boolValue ?? false)
        case "quit":
            // A JSON true or false only: a number would pass as a Bool here.
            let force = msg["force"]
            guard let b = bundleID(msg["bundle"]),
                  force == nil || (force as? NSNumber).map({ CFGetTypeID($0) == CFBooleanGetTypeID() }) == true else { return .invalid(t) }
            return .quit(b, force: (force as? NSNumber)?.boolValue ?? false)
        case "fit":
            guard let id = Field.exactInt(msg["id"], in: ids), let w = Field.clampedInt(msg["width"], 240...8000, default: 0),
                  let h = Field.clampedInt(msg["height"], 240...8000, default: 0), w > 0, h > 0 else { return .invalid(t) }
            return .fit(id: id, width: w, height: h, n: number(msg["n"]), keep: isTrue(msg["keep"]))
        case "start":
            guard let kind = msg["kind"] as? String, kind == "display" || kind == "window",
                  let id = Field.exactInt(msg["id"], in: ids),
                  let maxWidth = Field.clampedInt(msg["maxWidth"], 320...3840, default: 1920),
                  let fps = Field.clampedInt(msg["fps"], 10...60, default: 60),
                  let bitrate = Field.clampedInt(msg["bitrate"], 500_000...40_000_000, default: 8_000_000),
                  msg["codec"] == nil || msg["codec"] as? String == "h264" || msg["codec"] as? String == "hevc",
                  // The Mac's pointer in the picture or not (a computer's page has its own): a
                  // JSON boolean only, drawn when not given.
                  msg["cursor"] == nil || (msg["cursor"] as? NSNumber).map({ CFGetTypeID($0) == CFBooleanGetTypeID() }) == true
            else { return .invalid(t, n: number(msg["sn"])) }
            return .start(kind: kind, id: id, maxWidth: maxWidth, fps: fps, bitrate: bitrate, hevc: msg["codec"] as? String == "hevc",
                          cursor: (msg["cursor"] as? NSNumber)?.boolValue ?? true, n: number(msg["sn"]))
        case "move":
            guard let (x, y) = point() else { return .invalid(t) }
            return .move(x: x, y: y)
        case "button":
            guard let (x, y) = point(), let b = Field.exactInt(msg["b"], in: 0...2), let down = msg["down"] as? Bool else { return .invalid(t) }
            return .button(b, down: down, x: x, y: y)
        case "probe":
            guard let (x, y) = point() else { return .invalid(t) }
            // `n` only comes back in the answer; anything but a finite number answers 0.
            return .probe(x: x, y: y, n: Field.number(msg["n"]) ?? 0)
        case "scroll":
            guard let (x, y) = point() else { return .invalid(t) }
            let dx = msg["dx"] == nil ? 0 : Field.number(msg["dx"]), dy = msg["dy"] == nil ? 0 : Field.number(msg["dy"])
            guard let dx, let dy else { return .invalid(t) }
            return .scroll(dx: dx, dy: dy, x: x, y: y)
        case "key":
            guard let code = msg["code"] as? String, code.utf8.count <= 64, let down = msg["down"] as? Bool else { return .invalid(t) }
            let mods = (msg["mods"] as? [Any] ?? []).compactMap { $0 as? String }
            return .key(code: code, down: down, mods: mods)
        case "unlock":
            guard let s = msg["s"] as? String, (1...256).contains(s.count) else { return .invalid(t) }
            return .unlock(s)
        case "text":
            guard let s = msg["s"] as? String, s.count <= 4000 else { return .invalid(t) }
            return .text(s)
        default:
            return nil
        }
    }
}
