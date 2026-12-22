# Test-only hooks, never on main: lets the build server press buttons and read the log.
import re
p='ios/AzleemMaps/WebScreen.swift'; s=open(p).read()
s=s.replace('            case "locate": ride.locate()','            case "log": print("LOG", body["text"] as? String ?? "")\n            case "locate": ride.locate()',1)
s=s.replace('        func webViewWebContentProcessDidTerminate','''        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            print("LOG", Date().description.dropFirst(11).prefix(8), "page loaded")
            if let js = ProcessInfo.processInfo.environment["AZLEEM_JS"] { webView.evaluateJavaScript(js) { _, e in if let e { print("LOG js error", e) } } }
        }

        func webViewWebContentProcessDidTerminate''',1)
s=s.replace('withError error: Error) {\n            let page','withError error: Error) {\n            print("LOG failed", error)\n            let page',1)
open(p,'w').write(s)
s=s.replace('func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }','func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { print("LOG", Date().description.dropFirst(11).prefix(8), "WEB PROCESS DIED"); webView.reload() }',1)
if 'WEB PROCESS DIED' not in s: raise SystemExit('patch missed')
s=s.replace('        config.userContentController.add(context.coordinator, name: "azleem")','''        config.userContentController.add(context.coordinator, name: "azleem")
        // The build server's pretend graphics card crashes on any 3D page, so test without the map.
        config.userContentController.addUserScript(WKUserScript(source: "HTMLCanvasElement.prototype.getContext=()=>null", injectionTime: .atDocumentStart, forMainFrameOnly: true))''',1)
if 'getContext' not in s: raise SystemExit('patch missed')
open(p,'w').write(s)
p='ios/AzleemMaps/RideGuard.swift'; s=open(p).read()
s=s.replace('        let due = calls.first { $0.0 == goal.id }?.1\n','        let due = calls.first { $0.0 == goal.id }?.1\n        print("TRACK", Date().description.dropFirst(11).prefix(8), "stops to go", max(0, stops.count - next), "due in", due.map { Int($0) } ?? -999, "app", ["active", "inactive", "background"][UIApplication.shared.applicationState.rawValue])\n',1)
s=s.replace('options: [.alert, .sound]','options: [.alert, .sound, .provisional]',1)
s=s.replace('        loud?.play()\n        buzz?','        loud?.play()\n        print("RING", stage, Date().description.dropFirst(11).prefix(8), "stops to go", max(0, stops.count - next), "playing", loud?.isPlaying ?? false, "app", ["active", "inactive", "background"][UIApplication.shared.applicationState.rawValue], "volume", session.outputVolume)\n        buzz?',1)
open(p,'w').write(s)
p='ios/AzleemMaps/AzleemMapsApp.swift'; s=open(p).read()
s=s.replace('    init() {','    init() {\n        setbuf(stdout, nil)',1); open(p,'w').write(s)
