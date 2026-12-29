import Flutter
import UIKit
import WebKit
import ContactsUI

@main
@objc class AppDelegate: FlutterAppDelegate, CNContactPickerDelegate {
  private var contact: FlutterResult?
  private var channel: FlutterMethodChannel?

  override func application(_ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    GeneratedPluginRegistrant.register(with: self)
    if let screen = window?.rootViewController as? FlutterViewController {
      let bridge = FlutterMethodChannel(name: "hadramout/starlink", binaryMessenger: screen.binaryMessenger)
      channel = bridge
      bridge.setMethodCallHandler { [weak self, weak screen] call, result in
        guard let self = self, let screen = screen, screen.presentedViewController == nil else {
          result(FlutterError(code: "busy", message: nil, details: nil))
          return
        }
        if call.method == "phone" {
          let picker = CNContactPickerViewController()
          picker.displayedPropertyKeys = [CNContactPhoneNumbersKey]
          picker.predicateForSelectionOfContact = NSPredicate(value: false)
          picker.predicateForSelectionOfProperty = NSPredicate(format: "key == %@", CNContactPhoneNumbersKey)
          picker.delegate = self
          self.contact = result
          screen.present(picker, animated: true)
          return
        }
        guard #available(iOS 17.0, *),
              let args = call.arguments as? [String: Any],
              let key = args["profile"] as? String, let id = UUID(uuidString: key) else {
          result(FlutterError(code: "unsupported", message: nil, details: nil))
          return
        }
        switch call.method {
        case "clear":
          WKWebsiteDataStore.remove(forIdentifier: id) { error in
            if error != nil { result(FlutterError(code: "clear", message: nil, details: nil)) }
            else { result(true) }
          }
        case "open":
          let page = AccountController()
          page.storeID = id
          page.reply = result
          page.title = args["label"] as? String
          let nav = UINavigationController(rootViewController: page)
          nav.modalPresentationStyle = .fullScreen
          screen.present(nav, animated: true)
        default: result(FlutterMethodNotImplemented)
        }
      }
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func contactPickerDidCancel(_ picker: CNContactPickerViewController) {
    contact?(nil)
    contact = nil
  }

  func contactPicker(_ picker: CNContactPickerViewController, didSelect property: CNContactProperty) {
    contact?((property.value as? CNPhoneNumber)?.stringValue)
    contact = nil
  }
}

@available(iOS 17.0, *)
final class AccountController: UIViewController, WKNavigationDelegate {
  var storeID: UUID?
  var reply: FlutterResult?
  private var web: WKWebView?
  private var progress: NSKeyValueObservation?

  override func viewDidLoad() {
    super.viewDidLoad()
    guard let id = storeID else { finish("return"); return }
    let config = WKWebViewConfiguration()
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
    let browser = WKWebView(frame: .zero, configuration: config)
    browser.navigationDelegate = self
    web = browser
    let bar = UIProgressView(progressViewStyle: .default)
    let stack = UIStackView(arrangedSubviews: [bar, browser])
    stack.axis = .vertical
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.backgroundColor = .systemBackground
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: view.trailingAnchor),
    ])
    progress = browser.observe(\.estimatedProgress, options: [.new]) { view, _ in
      bar.progress = Float(view.estimatedProgress)
      bar.isHidden = bar.progress == 1
    }
    navigationItem.leftBarButtonItem = UIBarButtonItem(title: "الحسابات", style: .done,
      target: self, action: #selector(close))
    navigationItem.rightBarButtonItems = [
      UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: UIMenu(children: [
        UIAction(title: "تأكيد رقم الحساب") { [weak self] _ in self?.finish("confirm") },
        UIAction(title: "انتهت الجلسة") { [weak self] _ in self?.finish("expired") }
      ])),
      UIBarButtonItem(barButtonSystemItem: .refresh, target: self, action: #selector(refresh)),
      UIBarButtonItem(title: "رجوع", style: .plain, target: self, action: #selector(back))
    ]
    browser.load(URLRequest(url: URL(string: "https://www.starlink.com/account")!))
  }

  private func allowed(_ url: URL?) -> Bool {
    guard let url = url, url.scheme == "https", url.user == nil,
          url.port == nil || url.port == 443, let host = url.host?.lowercased() else { return false }
    return host == "starlink.com" || host.hasSuffix(".starlink.com")
  }
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler(action.targetFrame?.isMainFrame == false || allowed(action.request.url) ? .allow : .cancel)
  }
  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    decisionHandler(!response.isForMainFrame || allowed(response.response.url) ? .allow : .cancel)
  }
  @objc private func close() { finish("return") }
  @objc private func refresh() { web?.reload() }
  @objc private func back() { if web?.canGoBack == true { web?.goBack() } else { close() } }
  private func finish(_ state: String) {
    let callback = reply
    reply = nil
    progress = nil
    web?.stopLoading()
    web?.removeFromSuperview()
    web = nil
    dismiss(animated: true) { callback?(state) }
  }
}
