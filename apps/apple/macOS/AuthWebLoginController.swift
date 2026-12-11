import AppKit
import WebKit

@MainActor
final class AuthWebLoginController: NSObject, WKNavigationDelegate, NSWindowDelegate {
    private static var activeControllers = Set<AuthWebLoginController>()

    private let window: NSWindow
    private let webView: WKWebView
    private let successHost: String
    private let loginPathKeywords: [String]
    private var continuation: CheckedContinuation<[String: Any], Error>?
    private var settled = false

    private init(url: URL, successHost: String, loginPathKeywords: [String], parent: NSWindow?) {
        self.successHost = successHost.lowercased()
        self.loginPathKeywords = loginPathKeywords
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 460, height: 640), configuration: config)
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 460, height: 640),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        super.init()
        window.title = "内蒙古师范大学统一身份认证"
        window.minSize = NSSize(width: 400, height: 520)
        window.contentView = webView
        window.delegate = self
        window.isReleasedWhenClosed = false
        if let parent {
            let pf = parent.frame
            let x = pf.midX - 230
            let y = pf.midY - 320
            window.setFrameOrigin(NSPoint(x: x, y: y))
        } else {
            window.center()
        }
        webView.navigationDelegate = self
        webView.load(URLRequest(url: url))
    }

    static func present(url: URL, successHost: String, loginPathKeywords: [String], parent: NSWindow?) async throws -> [String: Any] {
        let controller = AuthWebLoginController(url: url, successHost: successHost, loginPathKeywords: loginPathKeywords, parent: parent)
        activeControllers.insert(controller)
        return try await withCheckedThrowingContinuation { continuation in
            controller.continuation = continuation
            controller.window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !settled, let current = webView.url,
              current.host?.lowercased() == successHost else { return }
        let path = current.path.lowercased()
        if loginPathKeywords.contains(where: { path.contains($0.lowercased()) }) {
            return
        }
        Task { @MainActor [weak self] in
            await self?.tryCompleteIfAuthenticated(finalUrl: current.absoluteString)
        }
    }

    func windowWillClose(_ notification: Notification) {
        guard !settled else { return }
        settled = true
        webView.navigationDelegate = nil
        window.delegate = nil
        let pending = continuation
        continuation = nil
        Self.activeControllers.remove(self)
        pending?.resume(throwing: HostFailure("cancelled", "用户取消了网页登录"))
    }

    private func tryCompleteIfAuthenticated(finalUrl: String) async {
        guard !settled else { return }
        let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies()
        let imnuCookies = cookies.filter { cookie in
            let domain = cookie.domain.lowercased()
            return domain == "imnu.edu.cn" || domain.hasSuffix(".imnu.edu.cn")
        }
        let hasJwxtSession = imnuCookies.contains { cookie in
            let name = cookie.name.lowercased()
            return name == "jw_uf" || name == "jsessionid" || name == "tgc_uid_enc"
        }
        guard hasJwxtSession else { return }
        guard !settled else { return }
        settled = true
        webView.navigationDelegate = nil
        window.delegate = nil

        let serialized: [[String: Any]] = imnuCookies.map { cookie in
            var item: [String: Any] = [
                "name": cookie.name,
                "value": cookie.value,
                "domain": cookie.domain,
                "path": cookie.path,
                "secure": cookie.isSecure,
                "httpOnly": cookie.isHTTPOnly,
            ]
            if let expires = cookie.expiresDate {
                item["expiresAt"] = expires.timeIntervalSince1970 * 1000
            }
            return item
        }
        let pending = continuation
        continuation = nil
        window.close()
        Self.activeControllers.remove(self)
        pending?.resume(returning: [
            "finalUrl": finalUrl,
            "cookies": serialized,
        ])
    }
}
