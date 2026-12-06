import Foundation

/// The server's answers on /api/local/*, decoded leniently: a field the server leaves
/// out or shapes a little differently does not lose the rest.
public struct LocalStatus: Equatable, Sendable {
    public struct Viewer: Equatable, Sendable {
        public var username: String
        public var since: Date?
    }

    public var version: String = ""
    public var users: Int = 0
    public var admins: Int = 0
    public var viewer: Viewer?
    public var sessions: Int = 0
    public var publicOrigin: String = ""

    public init() {}

    public static func decode(_ data: Data) -> LocalStatus? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        var s = LocalStatus()
        s.version = obj["version"] as? String ?? ""
        s.users = LocalJSON.count(obj["users"])
        s.admins = LocalJSON.count(obj["admins"])
        s.sessions = LocalJSON.count(obj["sessions"])
        s.publicOrigin = obj["publicOrigin"] as? String ?? ""
        if let v = obj["viewer"] as? [String: Any] {
            s.viewer = Viewer(username: v["username"] as? String ?? "", since: LocalJSON.date(v["since"]))
        }
        return s
    }
}

/// Whether this Mac joined another Mac's Castpane, and how its link is.
public struct MemberStatus: Equatable, Sendable {
    /// off, connecting, connected or removed.
    public var state: String = "off"
    public var hub: String = ""

    public init() {}

    public static func decode(_ data: Data) -> MemberStatus {
        var s = MemberStatus()
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return s }
        s.state = obj["state"] as? String ?? "off"
        s.hub = obj["hub"] as? String ?? ""
        return s
    }
}

/// Standing in (docs/multi-mac.md): what this Mac may do for the Mac it joined, and which Macs
/// may do it for this one.
public struct StandbyStatus: Equatable, Sendable {
    public struct Ask: Equatable, Sendable {
        /// Nil until both Macs have what the digits come from.
        public var digits: String?
        public var allowed = false
    }
    public struct Mac: Equatable, Identifiable, Sendable {
        public var id = ""
        public var name = ""
        public var online = false
        public var haveAt: Date?
    }
    public struct HubAsk: Equatable, Identifiable, Sendable {
        public var id = ""
        public var name = ""
        public var digits = ""
        public var allowed = false
    }

    /// This Mac for the one it joined.
    public var on = false
    public var ready = false
    public var hold = false
    public var active = false
    public var tunnel = false
    public var at: Date?
    public var problem = ""
    public var ask: Ask?
    /// The Macs that may stand in for this one.
    public var macs: [Mac] = []
    public var asks: [HubAsk] = []
    public var hubProblem = ""

    public init() {}

    public static func decode(_ data: Data) -> StandbyStatus {
        var s = StandbyStatus()
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return s }
        if let m = obj["member"] as? [String: Any] {
            s.on = m["on"] as? Bool ?? false
            s.ready = m["ready"] as? Bool ?? false
            s.hold = m["hold"] as? Bool ?? false
            s.active = m["active"] as? Bool ?? false
            s.tunnel = m["tunnel"] as? Bool ?? false
            s.at = LocalJSON.date(m["at"])
            s.problem = m["problem"] as? String ?? ""
            if let a = m["ask"] as? [String: Any] { s.ask = Ask(digits: a["digits"] as? String, allowed: a["allowed"] as? Bool ?? false) }
        }
        if let h = obj["hub"] as? [String: Any] {
            s.hubProblem = h["problem"] as? String ?? ""
            s.macs = (h["macs"] as? [[String: Any]] ?? []).compactMap { m in
                guard let id = m["id"] as? String else { return nil }
                return Mac(id: id, name: m["name"] as? String ?? "", online: m["online"] as? Bool ?? false, haveAt: LocalJSON.date(m["haveAt"]))
            }
            s.asks = (h["asks"] as? [[String: Any]] ?? []).compactMap { m in
                guard let id = m["id"] as? String, let digits = m["digits"] as? String else { return nil }
                return HubAsk(id: id, name: m["name"] as? String ?? "", digits: digits, allowed: m["allowed"] as? Bool ?? false)
            }
        }
        return s
    }

    /// The six digits as shown, in two halves.
    public static func spaced(_ digits: String) -> String { digits.count == 6 ? "\(digits.prefix(3)) \(digits.suffix(3))" : digits }
}

/// One line of the activity list: a remote session opened or ended, or a sign-in.
public struct ActivityItem: Equatable, Identifiable, Sendable {
    public var id: Int
    public var at: Date?
    public var kind: String
    public var username: String
    public var detail: String
    /// The other Mac it was on, for a session through this one (docs/multi-mac.md).
    public var machine: String = ""
    /// How many times in a row, for a clipboard use.
    public var count: Int = 1
    /// Said by that other Mac (a use by a direct link to it, which this Mac did not see).
    public var reported: Bool = false

    /// `{items: [...]}` or a bare array; each item's time from `at`, `time` or `ts`.
    public static func decodeList(_ data: Data) -> [ActivityItem] {
        guard let obj = try? JSONSerialization.jsonObject(with: data) else { return [] }
        let rows = (obj as? [[String: Any]]) ?? ((obj as? [String: Any])?["items"] as? [[String: Any]]) ?? []
        return rows.enumerated().map { i, r in
            let kind = (r["type"] ?? r["event"] ?? r["action"] ?? r["kind"]) as? String ?? ""
            let user = (r["username"] ?? r["user"]) as? String ?? ""
            let parts = ["method", "ip", "from", "device", "detail", "reason"].compactMap { r[$0] as? String }.filter { !$0.isEmpty }
            return ActivityItem(id: i, at: LocalJSON.date(r["at"] ?? r["time"] ?? r["ts"]), kind: kind, username: user,
                                detail: parts.joined(separator: " · "), machine: r["machine"] as? String ?? "",
                                count: max(1, LocalJSON.count(r["count"])), reported: r["reported"] as? Bool == true)
        }
    }
}

enum LocalJSON {
    /// A number, or the length of a list.
    static func count(_ v: Any?) -> Int {
        if let n = v as? NSNumber { return n.intValue }
        if let a = v as? [Any] { return a.count }
        return 0
    }

    /// Milliseconds or seconds since 1970, or an ISO 8601 string.
    static func date(_ v: Any?) -> Date? {
        if let n = v as? NSNumber {
            let x = n.doubleValue
            return Date(timeIntervalSince1970: x > 10_000_000_000 ? x / 1000 : x)
        }
        if let s = v as? String {
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let d = f.date(from: s) { return d }
            f.formatOptions = [.withInternetDateTime]
            return f.date(from: s)
        }
        return nil
    }
}

/// The server's error text in `{error: "…"}` or `{message: "…"}`, if it sent one.
public func localErrorCode(_ data: Data) -> String? {
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    return obj["code"] as? String
}

public func localErrorMessage(_ data: Data) -> String? {
    guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    return (obj["error"] ?? obj["message"]) as? String
}
