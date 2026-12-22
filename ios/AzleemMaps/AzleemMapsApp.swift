import SwiftUI

@main
struct AzleemMapsApp: App {
    @StateObject private var ride = RideGuard()

    init() {
        #if DEBUG
        if CommandLine.arguments.contains("-selftest") { SelfTest.run() }
        #endif
    }

    var body: some Scene {
        WindowGroup {
            WebScreen(ride: ride)
                .ignoresSafeArea()
                .background(Color("Launch").ignoresSafeArea())
        }
    }
}
