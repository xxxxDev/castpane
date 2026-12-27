import Foundation
import AppKit
import ApplicationServices

// The Mac's apps for the page's home: those installed in the usual folders and those
// running, each with a small icon, and an app started on request. Only an app found
// this way can be started by the page, which names it by its bundle id, never by a path;
// the one other way is an item kept at the right of the Dock, opened as a click there would
// (dockOthers, openDockOther), named by its place and name in the Dock.
enum Apps {
    static let iconSize = 64
    private static let folders = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities",
                                  NSHomeDirectory() + "/Applications"]

    /// Installed and running apps by bundle id: name and whether it runs. The icons come
    /// apart (`icons`), only those the page has not kept: all at once were a megabyte.
    @MainActor static func list() -> [[String: Any]] { found().map { ["bundle": $0.id, "name": $0.name, "running": $0.running] } }

    /// Icons (PNG data URLs) of apps `found` gives, by bundle id; at most 40 at a time.
    @MainActor static func icons(_ bundles: [String]) -> [String: String] {
        let all = Dictionary(found().map { ($0.id, $0.url) }, uniquingKeysWith: { a, _ in a })
        var out: [String: String] = [:]
        for b in bundles.prefix(40) { if let url = all[b], let i = icon(url) { out[b] = i } }
        return out
    }

    @MainActor private static func found() -> [(id: String, name: String, url: URL, running: Bool)] {
        var found: [String: (name: String, url: URL)] = [:]
        // A browser's web apps (Chrome Apps, Edge Apps) sit in a folder of their own inside the
        // home's Applications: those one level down too.
        let home = NSHomeDirectory() + "/Applications"
        let inside = ((try? FileManager.default.contentsOfDirectory(atPath: home)) ?? []).filter { !$0.hasSuffix(".app") && !$0.hasPrefix(".") }.map { home + "/" + $0 }
            .filter { var d: ObjCBool = false; return FileManager.default.fileExists(atPath: $0, isDirectory: &d) && d.boolValue }
        for folder in folders + inside {
            guard let names = try? FileManager.default.contentsOfDirectory(atPath: folder) else { continue }
            for n in names where n.hasSuffix(".app") {
                let url = URL(fileURLWithPath: folder).appendingPathComponent(n)
                guard let id = Bundle(url: url)?.bundleIdentifier, found[id] == nil else { continue }
                found[id] = (FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: ""), url)
            }
        }
        var running = Set<String>()
        for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
            guard let id = app.bundleIdentifier, id != Bundle.main.bundleIdentifier else { continue }
            running.insert(id)
            if found[id] == nil, let url = app.bundleURL { found[id] = (app.localizedName ?? url.deletingPathExtension().lastPathComponent, url) }
        }
        found.removeValue(forKey: Bundle.main.bundleIdentifier ?? "")
        return found.sorted { $0.value.name.localizedStandardCompare($1.value.name) == .orderedAscending }.prefix(300).map { id, v in
            (id, v.name, v.url, running.contains(id))
        }
    }

    @MainActor private static func icon(_ url: URL) -> String? {
        let image = NSWorkspace.shared.icon(forFile: url.path)
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: iconSize, pixelsHigh: iconSize, bitsPerSample: 8, samplesPerPixel: 4,
                                         hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(x: 0, y: 0, width: iconSize, height: iconSize))
        NSGraphicsContext.restoreGraphicsState()
        guard let png = rep.representation(using: .png, properties: [:]) else { return nil }
        return "data:image/png;base64," + png.base64EncodedString()
    }

    /// Starts (or brings forward) the app with this bundle id, if it is one `list` gives.
    /// Presses the app's menu item for ⌘N with no other modifier (File › New Window, New Finder
    /// Window…), as a person would from its menu bar; false when it has none enabled.
    /// Given up after 4 seconds in all, or as soon as the app does not answer.
    nonisolated static func pressNewWindow(_ pid: pid_t) -> Bool {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 1)
        let until = Date().addingTimeInterval(4)
        var gone = false
        func get(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
            if gone || Date() > until { gone = true;return nil }
            var v: CFTypeRef?
            let r = AXUIElementCopyAttributeValue(e, name as CFString, &v)
            if r == .cannotComplete { gone = true }
            return r == .success ? v : nil
        }
        func children(_ e: AXUIElement) -> [AXUIElement] { get(e, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
        func attr(_ e: AXUIElement, _ name: String) -> CFTypeRef? { get(e, name) }
        guard let bar = attr(app, kAXMenuBarAttribute) else { return false }
        // The menus after the app's own (File first), a menu's items one level down.
        for top in children(bar as! AXUIElement).dropFirst(2).prefix(4) {
            for menu in children(top) {
                for item in children(menu) {
                    guard (attr(item, kAXMenuItemCmdCharAttribute) as? String)?.uppercased() == "N",
                          (attr(item, kAXMenuItemCmdModifiersAttribute) as? Int) ?? -1 == 0,
                          (attr(item, kAXEnabledAttribute) as? Bool) == true else { continue }
                    return AXUIElementPerformAction(item, kAXPressAction as CFString) == .success
                }
            }
        }
        return false
    }

    /// The running copy of an app `apps` lists (the one listed, by its place on disk), for a
    /// new window: nil for an app not listed, or not running from there.
    nonisolated static func listedRunning(_ bundle: String, listed: [(id: String, url: URL)], running: [(bundle: String?, url: URL?, pid: pid_t)]) -> pid_t? {
        guard let url = listed.first(where: { $0.id == bundle })?.url.standardizedFileURL else { return nil }
        return running.first(where: { $0.bundle == bundle && $0.url?.standardizedFileURL == url })?.pid
    }
    @MainActor static func listed(_ bundle: String) -> (listed: Bool, pid: pid_t?) {
        let all = found().map { (id: $0.id, url: $0.url) }
        guard all.contains(where: { $0.id == bundle }) else { return (false, nil) }
        let running = NSWorkspace.shared.runningApplications.map { (bundle: $0.bundleIdentifier, url: $0.bundleURL, pid: $0.processIdentifier) }
        return (true, listedRunning(bundle, listed: all, running: running))
    }

    @MainActor static func launch(_ bundle: String) -> Bool {
        // The copy that was listed, not whichever one macOS would pick for the bundle id.
        guard let url = found().first(where: { $0.id == bundle })?.url else { return false }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: config)
        return true
    }

    /// The Mac's Dock as it shows its apps: those kept there, in its order, then the others
    /// running, each one `found` gives (so the page can only start what it could anyway).
    @MainActor static func dock() -> [[String: Any]] {
        let all = found()
        let byID = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let kept = (CFPreferencesCopyAppValue("persistent-apps" as CFString, "com.apple.dock" as CFString) as? [[String: Any]] ?? [])
            .compactMap { ($0["tile-data"] as? [String: Any])?["bundle-identifier"] as? String }
        var seen = Set<String>(), out: [[String: Any]] = []
        for id in kept where !seen.contains(id) {
            guard let a = byID[id] else { continue }
            seen.insert(id)
            out.append(["bundle": id, "name": a.name, "running": a.running, "kept": true])
        }
        for a in all where a.running && !seen.contains(a.id) {
            out.append(["bundle": a.id, "name": a.name, "running": true, "kept": false])
        }
        return out
    }

    /// The folders and files kept at the right of the Mac's Dock (Downloads, Documents…), in
    /// its order: those with a local file URL to something that exists, at most 64. Other
    /// tiles (a web link, a spacer, Recent Applications) have none and are left out. The page
    /// gets their names and kinds only, never a path, and opens one by its place here.
    // Not on the main thread: a Dock item on a network disk can take a while to check.
    nonisolated static func dockOthers() -> [(name: String, folder: Bool, url: URL)] {
        let tiles = CFPreferencesCopyAppValue("persistent-others" as CFString, "com.apple.dock" as CFString) as? [[String: Any]] ?? []
        var out: [(name: String, folder: Bool, url: URL)] = []
        for tile in tiles {
            guard let data = tile["tile-data"] as? [String: Any], let file = data["file-data"] as? [String: Any],
                  let s = file["_CFURLString"] as? String else { continue }
            // A URL string (type 15, the usual) or, from older Docks, a plain path (type 0).
            let url: URL? = s.hasPrefix("/") ? URL(fileURLWithPath: s) : URL(string: s)
            guard let url, url.isFileURL else { continue }
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) else { continue }
            // A package (an app, a bundle) is opened as a file, not shown as a folder.
            let folder = isDir.boolValue && !NSWorkspace.shared.isFilePackage(atPath: url.path)
            let label = (data["file-label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? FileManager.default.displayName(atPath: url.path)
            out.append((cut(label, 200), folder, url))
            if out.count == 64 { break }
        }
        return out
    }

    /// Opens the Dock's folder or file at this place, as `dockOthers` lists them now (the
    /// Finder shows a folder, a file opens in its app, as a double click would: an app or a
    /// script kept there runs). Only if it is still the one the page saw there, by its name:
    /// the Dock may have changed since, or a disk gone, and another item be at that place.
    nonisolated static func openDockOther(_ index: Int, name: String) -> Bool {
        let others = dockOthers()
        guard others.indices.contains(index), others[index].name == name else { return false }
        return NSWorkspace.shared.open(others[index].url)
    }

    /// A name no longer than `max` UTF-16 units, which is how the page and the server count it,
    /// whole characters kept.
    nonisolated static func cut(_ name: String, _ max: Int) -> String {
        var out = name
        while out.utf16.count > max { out.removeLast() }
        return out
    }

    /// The Trash's window title in the Finder, in the Finder's own words for this user's
    /// language (its folder's name is always "Trash"); nil when the Finder does not say.
    nonisolated static let trashTitle: String? = trashTitle(languages: Locale.preferredLanguages)
    /// The Finder keeps the word in one of two ways: under the key "Trash" of its
    /// Localizable.strings (up to macOS 26), or, since macOS 27, in LocalizableMerged.strings
    /// under keys that say nothing; there it is the word of the entries whose English is
    /// "Trash", when they all agree on it. `finder`: the Finder's bundle (another in the tests).
    nonisolated static func trashTitle(languages: [String], finder path: String = "/System/Library/CoreServices/Finder.app") -> String? {
        guard let finder = Bundle(path: path),
              let language = Bundle.preferredLocalizations(from: finder.localizations, forPreferences: languages).first else { return nil }
        func words(_ file: String, _ localization: String) -> [String: Any]? {
            guard let url = finder.url(forResource: file, withExtension: "strings", subdirectory: nil, localization: localization) else { return nil }
            return NSDictionary(contentsOf: url) as? [String: Any]
        }
        func title(_ value: Any?) -> String? {
            guard let title = value as? String, !title.isEmpty, title.utf16.count <= 100 else { return nil }
            return title
        }
        if let named = title(words("Localizable", language)?["Trash"]) { return named }
        guard let english = words("LocalizableMerged", "en"), let merged = words("LocalizableMerged", language) else { return nil }
        let keys = english.filter { $0.value as? String == "Trash" }.map(\.key)
        let said = Set(keys.map { title(merged[$0]) })
        // No such entry, one of them without a word here, or two words for it: not said.
        guard said.count == 1, let only = said.first else { return nil }
        return only
    }

    /// Opens the Trash in the Finder.
    nonisolated static func openTrash() -> Bool {
        guard let url = try? FileManager.default.url(for: .trashDirectory, in: .userDomainMask, appropriateFor: nil, create: false) else { return false }
        return NSWorkspace.shared.open(url)
    }

    /// An app asked to quit that is still running, brought to the front with its windows.
    @MainActor static func bringForwardIfRunning(_ bundle: String) {
        let me = ProcessInfo.processInfo.processIdentifier
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
        where app.activationPolicy == .regular && app.processIdentifier != me && !app.isTerminated && !neverQuit.contains((app.bundleIdentifier ?? "").lowercased()) {
            app.activate(options: [.activateAllWindows])
        }
    }

    /// Apps never quit from the page: the Finder (nothing here starts it again).
    static let neverQuit: Set<String> = ["com.apple.finder"]

    /// Quits the running app with this bundle id as ⌘Q would (it may ask on the Mac about
    /// unsaved documents first); an app in the Dock only, never the Finder nor this process
    /// (Castpane), whatever the id's spelling.
    @MainActor static func quit(_ bundle: String, force: Bool = false) -> Bool {
        guard !neverQuit.contains(bundle.lowercased()) else { return false }
        let me = ProcessInfo.processInfo.processIdentifier
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
            .filter { $0.activationPolicy == .regular && $0.processIdentifier != me && !neverQuit.contains(($0.bundleIdentifier ?? "").lowercased()) }
        guard !apps.isEmpty else { return false }
        for app in apps { if force { app.forceTerminate() } else { app.terminate() } }
        return true
    }
}

// A window made the shape of the device it is used from (a phone's tall and narrow), so
// its text is about the size of the device's own apps and a finger can hit its buttons;
// put back as it was when the page leaves it.
enum Fit {
    /// The Accessibility window behind a window number, waiting a second at most for its app.
    static func axWindow(_ id: CGWindowID, pid: pid_t) -> AXUIElement? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 1)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success, let list = value as? [AXUIElement] else { return nil }
        for w in list {
            var wid: CGWindowID = 0
            if _AXUIElementGetWindow(w, &wid) == .success, wid == id { return w }
        }
        return nil
    }

    static func frame(_ w: AXUIElement) -> CGRect? {
        var pos: CFTypeRef?, size: CFTypeRef?
        var p = CGPoint.zero, s = CGSize.zero
        guard AXUIElementCopyAttributeValue(w, kAXPositionAttribute as CFString, &pos) == .success, let pos,
              AXUIElementCopyAttributeValue(w, kAXSizeAttribute as CFString, &size) == .success, let size,
              AXValueGetValue(pos as! AXValue, .cgPoint, &p), AXValueGetValue(size as! AXValue, .cgSize, &s) else { return nil }
        return CGRect(origin: p, size: s)
    }

    static func set(_ w: AXUIElement, _ r: CGRect) {
        var p = r.origin, s = r.size
        if let size = AXValueCreate(.cgSize, &s) { AXUIElementSetAttributeValue(w, kAXSizeAttribute as CFString, size) }
        if let pos = AXValueCreate(.cgPoint, &p) { AXUIElementSetAttributeValue(w, kAXPositionAttribute as CFString, pos) }
        // Some apps take the size only once the window is where it can have it.
        if let size = AXValueCreate(.cgSize, &s) { AXUIElementSetAttributeValue(w, kAXSizeAttribute as CFString, size) }
    }

    /// Whether a window is in full screen (its own desktop), and taking it in or out.
    static func isFullScreen(_ w: AXUIElement) -> Bool {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(w, "AXFullScreen" as CFString, &v) == .success && (v as? Bool) == true
    }
    static func setFullScreen(_ w: AXUIElement, _ on: Bool) {
        AXUIElementSetAttributeValue(w, "AXFullScreen" as CFString, on ? kCFBooleanTrue : kCFBooleanFalse)
    }

    /// Whether a window is in the Dock, and putting it there.
    static func isMinimized(_ w: AXUIElement) -> Bool {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(w, kAXMinimizedAttribute as CFString, &v) == .success && (v as? Bool) == true
    }
    /// The windows of an app that are in the Dock, by window number: one Accessibility call for
    /// the app's windows (a second at most) and one for each window's minimized state (a window
    /// does not take the app's time limit, so a hung app can slow the list).
    static func minimizedIDs(pid: pid_t) -> Set<CGWindowID> {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 1)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success, let list = value as? [AXUIElement] else { return [] }
        var out = Set<CGWindowID>()
        for w in list where isMinimized(w) {
            var wid: CGWindowID = 0
            if _AXUIElementGetWindow(w, &wid) == .success { out.insert(wid) }
        }
        return out
    }
    static func minimize(_ w: AXUIElement) {
        AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanTrue)
    }

    /// Presses the window's close button.
    static func close(_ w: AXUIElement) {
        var button: CFTypeRef?
        if AXUIElementCopyAttributeValue(w, kAXCloseButtonAttribute as CFString, &button) == .success, let button {
            AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString)
        }
    }

    /// The usable part of the display a window is on (global, top-left), without the menu bar and Dock.
    @MainActor static func usable(for r: CGRect) -> CGRect {
        let top = NSScreen.screens.first?.frame.maxY ?? 0
        let screens = NSScreen.screens.map { s -> (CGRect, CGRect) in
            let f = s.frame, v = s.visibleFrame
            return (CGRect(x: f.minX, y: top - f.maxY, width: f.width, height: f.height), CGRect(x: v.minX, y: top - v.maxY, width: v.width, height: v.height))
        }
        let mid = CGPoint(x: r.midX, y: r.midY)
        return (screens.first { $0.0.contains(mid) } ?? screens.first)?.1 ?? r
    }

    /// Where a window of `size` goes: its top-left kept where it can be, inside `usable`.
    static func place(_ size: CGSize, from r: CGRect, in usable: CGRect) -> CGRect {
        let w = min(size.width, usable.width), h = min(size.height, usable.height)
        let x = min(max(r.minX, usable.minX), usable.maxX - w), y = min(max(r.minY, usable.minY), usable.maxY - h)
        return CGRect(x: x, y: y, width: w, height: h)
    }
}
