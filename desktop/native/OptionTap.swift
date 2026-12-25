import Foundation

// Two clean Option taps within 550 ms. Shared by the Electron helper and the Tauri pilot.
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
