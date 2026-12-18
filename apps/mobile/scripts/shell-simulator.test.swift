import XCTest

final class HoliShellAcceptance: XCTestCase {
    func testNativeShellCanStartAndRenderGitHubAndVaultStatus() throws {
        let app = XCUIApplication()
        app.launchEnvironment["HOLI_MOBILE_LAUNCH"] = "shell-fixture"
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] = ProcessInfo.processInfo.environment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] ?? ""
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["github-status"].exists)
        XCTAssertTrue(app.staticTexts["vault-status"].exists)
        XCTAssertTrue(app.buttons["github-sign-in"].exists || app.buttons["github-open-browser"].exists)
    }
}
