# Test-only hooks, never on main: lets the build server press buttons and read the log.
import re
p='ios/AzleemMaps/WebScreen.swift'; s=open(p).read()
s=s.replace('            case "locate": ride.locate()','            case "log": print("LOG", body["text"] as? String ?? "")\n            case "locate": ride.locate()',1)
s=s.replace('        func webViewWebContentProcessDidTerminate','''        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            print("LOG page loaded", webView.url?.absoluteString ?? "")
            if let js = ProcessInfo.processInfo.environment["AZLEEM_JS"] { webView.evaluateJavaScript(js) { _, e in if let e { print("LOG js error", e) } } }
        }

        func webViewWebContentProcessDidTerminate''',1)
s=s.replace('withError error: Error) {\n            let page','withError error: Error) {\n            print("LOG failed", error)\n            let page',1)
open(p,'w').write(s)
p='ios/AzleemMaps/RideGuard.swift'; s=open(p).read()
s=s.replace('        loud?.play()\n        buzz?','        loud?.play()\n        print("RING", stage, "stops to go", max(0, stops.count - next), "playing", loud?.isPlaying ?? false, "app", ["active", "inactive", "background"][UIApplication.shared.applicationState.rawValue], "volume", session.outputVolume)\n        buzz?',1)
open(p,'w').write(s)
p='ios/AzleemMaps/AzleemMapsApp.swift'; s=open(p).read()
s=s.replace('    init() {','    init() {\n        setbuf(stdout, nil)',1); open(p,'w').write(s)
