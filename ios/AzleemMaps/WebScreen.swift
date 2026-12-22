import SwiftUI
import WebKit

/// The app itself is the web app, so both versions always match. This screen
/// adds the two things Safari can't do: location and an alarm while locked.
struct WebScreen: UIViewRepresentable {
    static let home = URL(string: "https://azleem01.github.io/azleem-maps/")!
    let ride: RideGuard

    func makeCoordinator() -> Coordinator { Coordinator(ride: ride) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.limitsNavigationsToAppBoundDomains = true // lets the page work offline
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(context.coordinator, name: "azleem")

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.scrollView.isScrollEnabled = false
        web.isOpaque = false
        web.backgroundColor = UIColor(named: "Launch")
        #if DEBUG
        web.isInspectable = true
        #endif
        context.coordinator.web = web
        ride.send = { [weak web] script in web?.evaluateJavaScript(script, completionHandler: nil) }
        web.load(URLRequest(url: Self.home))
        return web
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        let ride: RideGuard
        weak var web: WKWebView?

        init(ride: RideGuard) { self.ride = ride }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
            switch type {
            case "locate": ride.locate()
            case "start": ride.start(body)
            case "update": ride.update(body)
            case "ring": ride.ring(body["stage"] as? Int ?? 2, test: body["stop"] as? String == "Alarm test")
            case "hush": ride.hush()
            case "stop": ride.stop()
            default: break
            }
        }

        // Links to other sites open in Safari.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let url = action.request.url, let host = url.host, host != WebScreen.home.host, action.navigationType == .linkActivated || action.targetFrame == nil {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let page = """
            <meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light dark}
            body{font:500 19px/1.4 'Gill Sans',sans-serif;margin:0;padding:120px 24px}h1{font-size:30px;margin:0 0 8px}
            a{display:block;margin-top:24px;background:#ffd21f;color:#000;text-align:center;padding:16px;border-radius:12px;font-weight:700;text-decoration:none}</style>
            <h1>No signal</h1>Azleem Maps needs a connection the first time it opens. After that it starts without one.<a href="\(WebScreen.home.absoluteString)">Try again</a>
            """
            webView.loadHTMLString(page, baseURL: WebScreen.home)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
    }
}
