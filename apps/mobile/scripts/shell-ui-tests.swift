import XCTest

final class HoliShellAcceptance: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication(bundleIdentifier: "ai.syv.holi.compatibility")
        app.launchEnvironment["HOLI_MOBILE_LAUNCH"] = "shell-fixture"
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] = ProcessInfo.processInfo.environment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] ?? ""
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testDefaultLaunchIsShell() {
        app.launchEnvironment.removeValue(forKey: "HOLI_MOBILE_LAUNCH")
        app.launchEnvironment.removeValue(forKey: "HOLI_MOBILE_SHELL_FIXTURE_RUN_ID")
        app.launch()
        XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["vault-status"].exists)
        capture("default-native-shell")
    }

    func testWaitingAndCancel() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "waiting"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        app.buttons["github-sign-in"].tap()
        XCTAssertTrue(app.buttons["github-cancel"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["github-code"].waitForExistence(timeout: 20))
        capture("native-device-code")
        app.buttons["github-open-browser"].tap()
        let browser = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(browser.wait(for: .runningForeground, timeout: 20))
        app.activate()
        XCTAssertTrue(app.staticTexts["github-code"].waitForExistence(timeout: 20))
        app.buttons["github-cancel"].tap()
        XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 20))
    }

    func testTransientErrorCanRetryAndCredentialPersists() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "error-once"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        app.buttons["github-sign-in"].tap()
        XCTAssertTrue(app.buttons["github-retry"].waitForExistence(timeout: 20))
        app.buttons["github-retry"].tap()
        XCTAssertTrue(app.buttons["github-sign-out"].waitForExistence(timeout: 30))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["github-sign-out"].waitForExistence(timeout: 30))
        capture("native-persisted-credential")
        app.buttons["github-sign-out"].tap()
        XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 20))
        app.terminate()
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.buttons["github-sign-out"].exists)
        capture("native-sign-out-survives-relaunch")
    }

    func testOfflineVaultStatusRemainsVisible() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["vault-status"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["github-status"].exists)
    }
}
