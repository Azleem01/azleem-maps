import AudioToolbox
import AVFoundation
import CoreLocation
import UIKit
import UserNotifications

/// Watches the stops on a bus ride and rings 2 stops before yours and again as
/// you reach it. It works with the phone locked or on silent, because it keeps a
/// location session and an audio session open for the length of the ride.
final class RideGuard: NSObject, ObservableObject {
    struct Stop {
        let name: String
        let id: String
        let place: CLLocation
    }

    /// Runs a line of JavaScript in the page.
    var send: ((String) -> Void)?
    /// Called instead of making a noise when testing.
    var onRing: ((Int) -> Void)?

    private(set) var next = 1
    private(set) var rang = 0

    private let location = CLLocationManager()
    private var stops: [Stop] = []
    private var riding = false
    private var rings = true
    private var line = ""
    private var vehicle: String?
    private var lastGoodFix = Date.distantPast
    private var sawGoal = false // TfL has listed your stop on this ride
    private var quiet: AVAudioPlayer?
    private var loud: AVAudioPlayer?
    private var buzz: Timer?
    private var poll: Timer?
    private var giveUp: DispatchWorkItem?

    override init() {
        super.init()
        location.delegate = self
        location.desiredAccuracy = kCLLocationAccuracyBest
        location.distanceFilter = 8
        location.activityType = .otherNavigation
        location.pausesLocationUpdatesAutomatically = false
        NotificationCenter.default.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
    }

    // MARK: Messages from the page

    func locate() {
        if location.authorizationStatus == .notDetermined { location.requestWhenInUseAuthorization() }
        location.startUpdatingLocation()
        if let here = location.location { tell(here) }
    }

    func start(_ body: [String: Any]) {
        next = 1
        rang = body["rang"] as? Int ?? 0
        lastGoodFix = .distantPast
        sawGoal = false
        update(body)
        if body["test"] as? Bool == true { openAudio(); return }
        riding = true
        locate()
        location.allowsBackgroundLocationUpdates = true
        location.showsBackgroundLocationIndicator = true
        openAudio()
        let centre = UNUserNotificationCenter.current()
        centre.delegate = self
        centre.requestAuthorization(options: [.alert, .sound]) { _, _ in }
        centre.setNotificationCategories([
            UNNotificationCategory(identifier: "alarm", actions: [UNNotificationAction(identifier: "stop", title: "Stop the alarm", options: [])], intentIdentifiers: [], options: [.customDismissAction]),
        ])
        poll?.invalidate()
        poll = Timer.scheduledTimer(withTimeInterval: 25, repeats: true) { [weak self] _ in self?.askTfL() }
        if AVAudioSession.sharedInstance().outputVolume < 0.35 {
            send?("window.azleemSay&&azleemSay('Turn your volume up. The alarm plays as loud as your music does.')")
        }
    }

    func update(_ body: [String: Any]) {
        line = body["line"] as? String ?? line
        rings = body["on"] as? Bool ?? true
        vehicle = body["vehicle"] as? String
        let ids = body["stopIds"] as? [String] ?? []
        let list = (body["stops"] as? [[String: Any]] ?? []).enumerated().compactMap { i, s -> Stop? in
            guard let lat = s["lat"] as? Double, let lon = s["lon"] as? Double else { return nil }
            return Stop(name: s["name"] as? String ?? "", id: i < ids.count ? ids[i] : "", place: CLLocation(latitude: lat, longitude: lon))
        }
        if !list.isEmpty {
            if list.count != stops.count || list.last?.name != stops.last?.name { next = 1; sawGoal = false; if !stops.isEmpty { rang = 0 } }
            stops = list
        }
    }

    func stop() {
        riding = false
        stops = []
        hush()
        poll?.invalidate(); poll = nil
        location.allowsBackgroundLocationUpdates = false
        quiet?.stop(); quiet = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: Progress

    /// Where the phone is along the line of stops.
    func moved(to here: CLLocation) {
        guard stops.count > 1, here.horizontalAccuracy >= 0, here.horizontalAccuracy < 90 else { return }
        let scale = cos(here.coordinate.latitude * .pi / 180) * 111_320
        func offset(_ place: CLLocation) -> (x: Double, y: Double) {
            ((place.coordinate.longitude - here.coordinate.longitude) * scale, (place.coordinate.latitude - here.coordinate.latitude) * 111_320)
        }
        var nearest = Double.infinity
        var ahead = next
        let first = max(0, next - 1)
        let last = min(stops.count - 1, next + 12)
        guard first < last else { check(metres: here.distance(from: stops[stops.count - 1].place), seconds: nil); return }
        for i in first..<last {
            let a = offset(stops[i].place), b = offset(stops[i + 1].place)
            let vx = b.x - a.x, vy = b.y - a.y
            let length = vx * vx + vy * vy
            let t = length > 0 ? min(1, max(0, -(a.x * vx + a.y * vy) / length)) : 0
            let away = hypot(a.x + t * vx, a.y + t * vy)
            if away < nearest - 8 {
                nearest = away
                ahead = t > 0.93 && hypot(b.x, b.y) < 45 ? i + 2 : i + 1
            }
        }
        guard nearest < 160 else { return }
        if here.horizontalAccuracy < 45 { lastGoodFix = Date() }
        next = max(next, ahead)
        check(metres: here.distance(from: stops[stops.count - 1].place), seconds: nil)
    }

    private func check(metres: Double?, seconds: Double?) {
        let total = stops.count - 1
        guard total > 0 else { return }
        let toGo = max(0, total - next + 1)
        let arriving = toGo == 0 || (metres ?? .infinity) < 190 || (seconds ?? .infinity) < 40
        if toGo <= 1, arriving {
            ring(2)
        } else if toGo <= 2, total > 2 {
            ring(1)
        }
    }

    /// Second opinion for when GPS is poor: TfL's own tracking of this bus.
    private func askTfL() {
        guard riding, rang < 2, Date().timeIntervalSince(lastGoodFix) > 20, let vehicle, !vehicle.isEmpty,
              let url = URL(string: "https://api.tfl.gov.uk/Vehicle/\(vehicle)/Arrivals") else { return }
        let ask = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        URLSession.shared.dataTask(with: ask) { [weak self] data, reply, _ in
            guard let data, (reply as? HTTPURLResponse)?.statusCode == 200,
                  let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return }
            // Answers can be 40 seconds old, and so is the countdown in them. The
            // arrival time itself stays right.
            let clock = ISO8601DateFormatter()
            let calls = list.compactMap { p -> (String, Double)? in
                guard let id = p["naptanId"] as? String, let at = p["expectedArrival"] as? String, let due = clock.date(from: at) else { return nil }
                return (id, due.timeIntervalSinceNow)
            }.filter { $0.1 > -10 }.sorted { $0.1 < $1.1 }
            DispatchQueue.main.async { self?.tracked(calls) }
        }.resume()
    }

    func tracked(_ calls: [(String, Double)]) {
        guard let goal = stops.last else { return }
        for (id, _) in calls {
            if let i = stops.indices.first(where: { $0 >= max(1, next) && stops[$0].id == id }) { next = max(next, i); break }
        }
        let due = calls.first { $0.0 == goal.id }?.1
        // Your stop was next and has dropped off TfL's list: the bus is there.
        if due != nil { sawGoal = true } else if sawGoal, next >= stops.count - 1 { ring(2); return }
        check(metres: nil, seconds: due)
    }

    // MARK: Ringing

    func ring(_ stage: Int, test: Bool = false) {
        guard test || (rings && stage > rang) else { return }
        if !test { rang = stage }
        if let onRing { onRing(stage); return }
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [.duckOthers])
        try? session.setActive(true)
        if loud == nil, let url = Bundle.main.url(forResource: "alarm", withExtension: "wav") {
            loud = try? AVAudioPlayer(contentsOf: url)
            loud?.numberOfLoops = -1
        }
        loud?.volume = 1
        loud?.currentTime = 0
        loud?.play()
        buzz?.invalidate()
        AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
        buzz = Timer.scheduledTimer(withTimeInterval: 1.4, repeats: true) { _ in AudioServicesPlaySystemSound(kSystemSoundID_Vibrate) }
        giveUp?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.hush() }
        giveUp = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (stage == 1 ? 60 : 120), execute: work)
        if test { return }

        send?("window.azleemRing&&azleemRing(\(stage))")
        let note = UNMutableNotificationContent()
        let name = stops.last?.name ?? "your stop"
        note.title = stage == 1 ? "2 stops to go" : "Get off here"
        note.body = stage == 1 ? "Get off the \(line) at \(name)." : name
        note.categoryIdentifier = "alarm"
        note.interruptionLevel = .timeSensitive
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "alarm", content: note, trigger: nil))
    }

    func hush() {
        giveUp?.cancel(); giveUp = nil
        buzz?.invalidate(); buzz = nil
        loud?.stop()
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["alarm"])
        send?("window.azleemAlarmStopped&&azleemAlarmStopped()")
        if riding { openAudio() }
    }

    /// iOS only lets a locked phone start a sound if the app is already playing
    /// one, so a silent loop runs under your music for the whole ride.
    private func openAudio() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? session.setActive(true)
        if quiet == nil, let url = Bundle.main.url(forResource: "hush", withExtension: "wav") {
            quiet = try? AVAudioPlayer(contentsOf: url)
            quiet?.numberOfLoops = -1
        }
        quiet?.play()
    }

    @objc private func interrupted(_ note: Notification) {
        guard riding, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
        openAudio()
    }

    private func tell(_ here: CLLocation) {
        let moving = here.speed > 1.2 && here.course >= 0
        let at = Int(here.timestamp.timeIntervalSince1970 * 1000)
        send?("window.azleemLocation&&azleemLocation({lat:\(here.coordinate.latitude),lon:\(here.coordinate.longitude),acc:\(here.horizontalAccuracy),head:\(moving ? String(here.course) : "null"),at:\(at)})")
    }
}

extension RideGuard: CLLocationManagerDelegate {
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let here = locations.last, here.horizontalAccuracy >= 0 else { return }
        tell(here)
        if riding { moved(to: here) }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: manager.startUpdatingLocation()
        case .denied, .restricted: send?("window.azleemNoLocation&&azleemNoLocation()")
        default: break
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}

extension RideGuard: UNUserNotificationCenterDelegate {
    // With the app open, the red alarm screen says it already.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) { done([]) }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        DispatchQueue.main.async { self.hush(); done() }
    }
}
