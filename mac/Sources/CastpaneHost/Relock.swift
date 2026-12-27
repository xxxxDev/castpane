import Foundation
import os

/// A Mac unlocked from Remote, or used at its lock screen from Remote, is locked again when that
/// viewer leaves (or when Castpane stops). One a person unlocked at the Mac itself is left alone.
///
/// macOS takes a moment to check a password, a second or more: a viewer that presses Return at
/// the lock screen and leaves at once has gone while the Mac is still locked, and the Mac unlocks
/// after. So a Mac still locked as the viewer leaves is watched until any password given there
/// has been checked (`checkLimit` from the last press), and locked as soon as it unlocks. A
/// person who unlocks it at its own keyboard within those seconds has it locked too: the two
/// cannot be told apart.
final class Relock: Sendable {
    static let checkLimit: Duration = .seconds(15)

    /// `used`: when its lock screen was last used from Remote, nil once nothing is owed.
    /// `turn`: which watch counts; a newer one, or a later viewer's press, ends the one before.
    /// `watching`: that watch, or its second look (`lockNow`), is under way.
    private struct State { var used: ContinuousClock.Instant?; var turn = 0; var watching = false }
    private let state = OSAllocatedUnfairLock(initialState: State())
    private let limit: Duration
    private let locked: @Sendable () -> Bool
    private let lock: @Sendable () -> Bool

    init(limit: Duration = checkLimit, locked: @escaping @Sendable () -> Bool = { Wake.locked }, lock: @escaping @Sendable () -> Bool = { Lock.now() }) {
        self.limit = limit
        self.locked = locked
        self.lock = lock
    }

    /// A press or a password from the viewer, about to go to the Mac: noted while it is locked.
    /// From here on it is this viewer's leaving that locks the Mac again.
    func used() {
        guard locked() else { return }
        state.withLock { $0.used = .now; $0.turn += 1; $0.watching = false }
    }

    /// The viewer has gone, or Castpane stops.
    func left() {
        let still = locked()
        let turn = state.withLock { s -> Int? in
            guard s.used != nil else { return nil }
            if !still { s.used = nil }
            s.turn += 1
            s.watching = true
            return s.turn
        }
        guard let turn else { return }
        if still { Task.detached { await self.watch(turn) } } else { lockNow(turn) }
    }

    /// As Castpane quits, after it has stopped: returns once nothing is owed any more
    /// (`checkLimit` and a second at most after the last press), as nothing would lock the Mac
    /// after it. A press read while it waits, its viewer already gone, counts too.
    func settled() async {
        while true {
            let (owed, watching) = state.withLock { ($0.used != nil, $0.watching) }
            guard owed || watching else { return }
            if !watching { left() }
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private func watch(_ turn: Int) async {
        while true {
            let still = locked()
            // Nil: another has taken over, or the time is up and nothing more is owed. True: to
            // be locked now.
            let act = state.withLock { s -> Bool? in
                guard s.turn == turn, let used = s.used else { return nil }
                if !still { s.used = nil; return true }
                if .now - used >= limit { s.used = nil; s.watching = false; return nil }
                return false
            }
            guard let act else { return }
            if act { return lockNow(turn) }
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    /// Locks the Mac and, as it may only just have unlocked, looks again a second later: not
    /// locked then, and its lock screen not used by a later viewer since, it is asked once more.
    private func lockNow(_ turn: Int) {
        ask()
        Task.detached {
            try? await Task.sleep(for: .seconds(1))
            if !self.locked(), self.state.withLock({ $0.turn == turn }) { self.ask() }
            // Only now: Castpane may quit as soon as this is said (settled).
            self.state.withLock { if $0.turn == turn { $0.watching = false } }
        }
    }

    private func ask() {
        if !lock() { Session.log.error("the Mac could not be locked again after Remote unlocked it") }
    }
}
