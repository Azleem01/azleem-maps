#if DEBUG
import CoreLocation
import Foundation

/// Rides a real stretch of the 453 with made-up GPS and checks where the alarm
/// rings. Run by the build server: launch the app with -selftest.
enum SelfTest {
    static let stops: [(String, Double, Double)] = [
        ("Westminster Stn / Parliament Square", 51.50187, -0.12637),
        ("Horse Guards Parade", 51.50405, -0.12641),
        ("Trafalgar Square", 51.50753, -0.12991),
        ("Regent Street / St James’s", 51.50894, -0.13423),
        ("Piccadilly Circus", 51.50988, -0.13735),
        ("Beak Street", 51.51127, -0.13914),
        ("Conduit Street / Hamleys Toy Store", 51.51237, -0.14017),
        ("Oxford Circus Station / Regent Street", 51.51462, -0.14194),
        ("Oxford Circus Station / Margaret Street", 51.51694, -0.14276),
        ("Portland Place", 51.52056, -0.14536),
    ]

    static func run() {
        var failures: [String] = []
        func check(_ ok: Bool, _ what: String) { print(ok ? "pass" : "FAIL", what); if !ok { failures.append(what) } }

        let body: [String: Any] = ["line": "453", "on": true, "vehicle": "LTZ1278",
                                   "stopIds": stops.indices.map { "stop\($0)" },
                                   "stops": stops.map { ["name": $0.0, "lat": $0.1, "lon": $0.2] }]

        // By GPS, a fix every fifth of the way between stops, 9 m of wobble.
        var rung: [Int: Double] = [:]
        var at = 0.0
        let gps = RideGuard()
        gps.onRing = { rung[$0] = at }
        gps.update(body)
        for i in 0..<(stops.count - 1) {
            for step in 0..<5 {
                let f = Double(step) / 5
                at = Double(i) + f
                let wobble = (step % 2 == 0 ? 1.0 : -1.0) * 0.00008
                let lat = stops[i].1 + (stops[i + 1].1 - stops[i].1) * f + wobble
                let lon = stops[i].2 + (stops[i + 1].2 - stops[i].2) * f
                gps.moved(to: CLLocation(coordinate: .init(latitude: lat, longitude: lon), altitude: 0, horizontalAccuracy: 12, verticalAccuracy: 5, timestamp: Date()))
            }
        }
        check(rung[1].map { $0 >= 6.7 && $0 <= 7.2 } ?? false, "GPS: first alarm 2 stops before, at \(rung[1] ?? -1)")
        check(rung[2].map { $0 >= 8.3 && $0 < 9 } ?? false, "GPS: second alarm just before the stop, at \(rung[2] ?? -1)")

        // By TfL's tracking alone, as if GPS had failed.
        var heard: [Int] = []
        let feed = RideGuard()
        feed.onRing = { heard.append($0) }
        feed.update(body)
        feed.tracked((3...9).map { ("stop\($0)", Double($0 - 2) * 90) })
        check(heard.isEmpty, "Tracking: silent with 7 stops to go")
        feed.tracked([("stop8", 60), ("stop9", 150)])
        check(heard == [1], "Tracking: first alarm with 2 stops to go")
        feed.tracked([("stop9", 25)])
        check(heard == [1, 2], "Tracking: second alarm on arrival")
        feed.tracked([("stop9", 5)])
        check(heard == [1, 2], "Tracking: does not ring twice")

        // TfL can drop your stop from its list before it ever reads "due".
        var late: [Int] = []
        let gone = RideGuard()
        gone.onRing = { late.append($0) }
        gone.update(body)
        gone.tracked([])
        check(late.isEmpty, "Tracking: an empty answer at the start is ignored")
        gone.tracked([("stop8", 20), ("stop9", 95)])
        gone.tracked([("stop9", 60)])
        check(late == [1], "Tracking: waits while the last stop is a minute away")
        gone.tracked([("stop10", 30)])
        check(late == [1, 2], "Tracking: rings when your stop drops off the list")

        // A two-stop hop has no room for an early warning.
        var hop: [Int] = []
        let short = RideGuard()
        short.onRing = { hop.append($0) }
        short.update(["line": "53", "on": true, "stops": stops.prefix(3).map { ["name": $0.0, "lat": $0.1, "lon": $0.2] }])
        for (_, lat, lon) in stops.prefix(3) { short.moved(to: CLLocation(latitude: lat, longitude: lon)) }
        check(hop == [2], "Short hop: one alarm, at the stop")

        print(failures.isEmpty ? "SELFTEST OK" : "SELFTEST FAILED: \(failures.count)")
        fflush(stdout)
        sleep(3) // or the simulator can drop the last of the output
        exit(failures.isEmpty ? 0 : 1)
    }
}
#endif
