import XCTest

final class HoliShellAcceptance: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        app = XCUIApplication(bundleIdentifier: "ai.syv.holi.compatibility")
        app.launchEnvironment["HOLI_MOBILE_LAUNCH"] = "shell-fixture"
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] = ProcessInfo.processInfo.environment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] ?? ""
    }

    private func signIn() {
        if app.buttons["github-sign-out"].waitForExistence(timeout: 2) { return }
        let signIn = app.buttons["github-sign-in"]
        XCTAssertTrue(signIn.waitForExistence(timeout: 30))
        signIn.tap()
        let retry = app.buttons["github-retry"]
        if retry.waitForExistence(timeout: 10) { retry.tap() }
        XCTAssertTrue(app.buttons["github-sign-out"].waitForExistence(timeout: 30))
    }

    private func swipeUntilHittable(_ element: XCUIElement) {
        for _ in 0..<8 {
            if element.isHittable { return }
            app.swipeUp()
        }
        XCTAssertTrue(element.isHittable)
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

    func testPickerRecoveryStates() {
        let modes = ["empty", "empty-branches", "error-once", "forbidden-once", "rate-limited-once", "branch-forbidden-once", "branch-rate-limited-once", "expired", "delayed"]
        for mode in modes {
            app.terminate()
            app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = mode
            app.launch()
            XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
            signIn()
            app.buttons["vault-add"].tap()
            let heading = app.staticTexts["repository-heading"]
            XCTAssertTrue(heading.waitForExistence(timeout: 30))

            switch mode {
            case "empty":
                XCTAssertTrue(app.staticTexts["repository-empty"].waitForExistence(timeout: 30))
                XCTAssertTrue(app.buttons["repository-refresh"].isEnabled)
                capture("picker-recovery-empty-repositories")
            case "empty-branches", "branch-forbidden-once", "branch-rate-limited-once":
                let repository = app.buttons["repository-fixture-vault"]
                XCTAssertTrue(repository.waitForExistence(timeout: 30))
                swipeUntilHittable(repository)
                repository.tap()
                if mode == "empty-branches" {
                    XCTAssertTrue(app.staticTexts["branch-empty"].waitForExistence(timeout: 30))
                    XCTAssertTrue(app.buttons["branch-refresh"].isEnabled)
                    XCTAssertFalse(app.buttons["acquisition-start"].isEnabled)
                } else {
                    XCTAssertTrue(app.staticTexts["branch-error"].waitForExistence(timeout: 30))
                    app.buttons["branch-refresh"].tap()
                    XCTAssertTrue(app.buttons["branch-main"].waitForExistence(timeout: 30))
                }
                capture("picker-recovery-\(mode)")
            case "error-once":
                XCTAssertTrue(app.staticTexts["repository-error"].waitForExistence(timeout: 30))
                app.buttons["repository-refresh"].tap()
                XCTAssertTrue(app.buttons["repository-fixture-vault"].waitForExistence(timeout: 30))
                capture("picker-recovery-repository-retry")
            case "forbidden-once", "rate-limited-once", "expired":
                XCTAssertTrue(app.staticTexts["repository-error"].waitForExistence(timeout: 30))
                XCTAssertTrue(app.buttons["repository-refresh"].isEnabled)
                XCTAssertTrue(app.buttons["github-sign-out"].exists)
                capture("picker-recovery-\\(mode)")
                if mode == "expired" {
                    app.buttons["repository-refresh"].tap()
                    XCTAssertTrue(app.staticTexts["repository-error"].waitForExistence(timeout: 30))
                    app.buttons["vault-picker-close"].tap()
                    app.buttons["github-sign-out"].tap()
                    signIn()
                    app.buttons["vault-add"].tap()
                } else {
                    app.buttons["repository-refresh"].tap()
                }
                XCTAssertTrue(app.buttons["repository-fixture-vault"].waitForExistence(timeout: 30))
                capture("picker-recovered-\\(mode)")
            case "delayed":
                XCTAssertTrue(app.activityIndicators["repository-loading"].waitForExistence(timeout: 10))
                app.buttons["vault-picker-close"].tap()
                let headingReturns = XCTNSPredicateExpectation(
                    predicate: NSPredicate(format: "exists == true"),
                    object: heading,
                )
                headingReturns.isInverted = true
                XCTAssertEqual(XCTWaiter.wait(for: [headingReturns], timeout: 3), .completed)
                XCTAssertTrue(app.buttons["vault-add"].exists)
                capture("picker-recovery-delayed-closed")
            default:
                XCTFail("Unexpected picker fixture mode")
            }
        }
        if app.buttons["vault-picker-close"].exists { app.buttons["vault-picker-close"].tap() }
        if app.buttons["github-sign-out"].exists { app.buttons["github-sign-out"].tap() }
    }

    func testPickerAcquiresPagedRepositoryAndBranch() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "picker"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        signIn()
        app.buttons["vault-add"].tap()
        let readonly = app.buttons["repository-fixture-readonly"]
        XCTAssertTrue(readonly.waitForExistence(timeout: 30))
        XCTAssertFalse(readonly.isEnabled)
        let repository = app.buttons["repository-fixture-vault"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        swipeUntilHittable(repository)
        repository.tap()
        let branch = app.buttons["branch-review/mobile"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        swipeUntilHittable(branch)
        branch.tap()
        app.buttons["acquisition-start"].tap()
        let status = app.staticTexts["vault-status"]
        let active = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/vault", "review/mobile")
        expectation(for: active, evaluatedWith: status)
        waitForExpectations(timeout: 60)
        capture("picker-acquired-paged-selection")
    }

    func testPartialPackFailurePreservesSavedVaultForRetry() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "partial"
        app.launch()
        signIn()
        app.buttons["vault-add"].tap()
        let repository = app.buttons["repository-fixture-partial"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        branch.tap()
        app.buttons["acquisition-start"].tap()
        XCTAssertTrue(app.staticTexts["acquisition-error"].waitForExistence(timeout: 60))
        XCTAssertTrue(app.staticTexts["vault-status"].label.contains("fixture/vault"))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts["vault-status"].waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["vault-status"].label.contains("fixture/vault"))
        capture("partial-pack-failure-keeps-previous-vault-after-relaunch")
    }

    func testPartialPackAcquisitionSucceedsAfterRetry() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "partial-retry"
        app.launch()
        signIn()
        app.buttons["vault-add"].tap()
        let repository = app.buttons["repository-fixture-partial"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        branch.tap()
        app.buttons["acquisition-start"].tap()
        let status = app.staticTexts["vault-status"]
        let active = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/partial", "main")
        expectation(for: active, evaluatedWith: status)
        waitForExpectations(timeout: 60)
        capture("partial-pack-retry-acquired-vault")
        let saved = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(saved.waitForExistence(timeout: 30))
        swipeUntilHittable(saved)
        saved.tap()
        let restored = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/vault", "review/mobile")
        expectation(for: restored, evaluatedWith: status)
        waitForExpectations(timeout: 30)
    }

    func testMissingBranchAcquisitionPreservesSavedVault() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "missing-branch"
        app.launch()
        signIn()
        app.buttons["vault-add"].tap()
        let repository = app.buttons["repository-fixture-missing"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        repository.tap()
        let branch = app.buttons["branch-missing/mobile"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        branch.tap()
        app.buttons["acquisition-start"].tap()
        XCTAssertTrue(app.staticTexts["acquisition-error"].waitForExistence(timeout: 30))
        let status = app.staticTexts["vault-status"]
        XCTAssertTrue(status.label.contains("fixture/vault"))
        capture("missing-branch-keeps-previous-selection")
        let main = app.buttons["branch-main"]
        XCTAssertTrue(main.waitForExistence(timeout: 30))
        main.tap()
        app.buttons["acquisition-start"].tap()
        let recovered = NSPredicate(
            format: "label CONTAINS %@ AND label CONTAINS %@",
            "fixture/missing",
            "main",
        )
        expectation(for: recovered, evaluatedWith: status)
        waitForExpectations(timeout: 60)
        capture("missing-branch-recovery-selects-main")
        XCTAssertTrue(app.buttons["vault-add"].waitForExistence(timeout: 20))
        let remembered = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(remembered.waitForExistence(timeout: 20))
        swipeUntilHittable(remembered)
        remembered.tap()
        let restored = NSPredicate(
            format: "label CONTAINS %@ AND label CONTAINS %@",
            "fixture/vault",
            "review/mobile",
        )
        expectation(for: restored, evaluatedWith: status)
        waitForExpectations(timeout: 30)
    }

    func testCancelsNativeAcquisitionAndReopensSavedVault() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "cancel"
        app.launch()
        signIn()
        app.buttons["vault-add"].tap()
        let repository = app.buttons["repository-fixture-cancel"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        swipeUntilHittable(repository)
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        swipeUntilHittable(branch)
        branch.tap()
        app.buttons["acquisition-start"].tap()
        let cancel = app.buttons["acquisition-cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 30))
        capture("native-acquisition-stalled-before-cancel")
        cancel.tap()
        XCTAssertTrue(app.buttons["acquisition-start"].waitForExistence(timeout: 60))
        XCTAssertFalse(app.staticTexts["acquisition-error"].exists)
        app.buttons["vault-picker-close"].tap()
        let status = app.staticTexts["vault-status"]
        let shell = app.buttons["vault-open-fixture-shell"]
        XCTAssertTrue(shell.waitForExistence(timeout: 20))
        swipeUntilHittable(shell)
        shell.tap()
        let shellStatus = NSPredicate(format: "label CONTAINS %@", "fixture/shell")
        expectation(for: shellStatus, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        let saved = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(saved.waitForExistence(timeout: 20))
        swipeUntilHittable(saved)
        saved.tap()
        let selected = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/vault", "review/mobile")
        expectation(for: selected, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        capture("native-acquisition-cancelled-saved-vault-selected")
    }

    func testCancelledAcquisitionCanRetry() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "cancel"
        app.launch()
        signIn()
        app.buttons["vault-add"].tap()
        let repository = app.buttons["repository-fixture-cancel"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        branch.tap()
        app.buttons["acquisition-start"].tap()
        let status = app.staticTexts["vault-status"]
        let active = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/cancel", "main")
        expectation(for: active, evaluatedWith: status)
        waitForExpectations(timeout: 60)
        capture("cancelled-acquisition-retry-succeeds")
        let saved = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(saved.waitForExistence(timeout: 30))
        swipeUntilHittable(saved)
        saved.tap()
        let restored = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/vault", "review/mobile")
        expectation(for: restored, evaluatedWith: status)
        waitForExpectations(timeout: 30)
    }

    func testReopensAndSwitchesRememberedVaultsOffline() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        if app.buttons["github-sign-out"].exists {
            app.buttons["github-sign-out"].tap()
            XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 20))
        }
        let status = app.staticTexts["vault-status"]
        let shell = NSPredicate(format: "label CONTAINS %@", "fixture/shell")
        let shellVault = app.buttons["vault-open-fixture-shell"]
        XCTAssertTrue(shellVault.waitForExistence(timeout: 20))
        swipeUntilHittable(shellVault)
        shellVault.tap()
        expectation(for: shell, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        let savedVault = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(savedVault.waitForExistence(timeout: 20))
        swipeUntilHittable(savedVault)
        savedVault.tap()
        let acquired = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/vault", "review/mobile")
        expectation(for: acquired, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        XCTAssertFalse(app.staticTexts["vault-error"].exists)
        capture("offline-remembered-acquired-vault-opened")
        app.terminate()
        app.launch()
        expectation(for: acquired, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        XCTAssertFalse(app.buttons["github-sign-out"].exists)
        let openedShell = app.buttons["vault-open-fixture-shell"]
        XCTAssertTrue(openedShell.waitForExistence(timeout: 20))
        swipeUntilHittable(openedShell)
        openedShell.tap()
        expectation(for: shell, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        XCTAssertFalse(app.staticTexts["vault-error"].exists)
        capture("offline-remembered-shell-vault-reopened")
        app.terminate()
        app.launch()
        expectation(for: shell, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        XCTAssertFalse(app.buttons["github-sign-out"].exists)
        capture("offline-vault-selection-persists-after-relaunch")
    }

    func testOfflineVaultStatusRemainsVisible() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        let status = app.staticTexts["vault-status"]
        let ready = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "fixture/shell", "main")
        expectation(for: ready, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        XCTAssertTrue(app.staticTexts["github-status"].exists)
        XCTAssertFalse(app.staticTexts["vault-error"].exists)
        XCTAssertTrue(app.buttons["vault-open"].exists)
        app.buttons["vault-open"].tap()
        expectation(for: ready, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        XCTAssertFalse(app.staticTexts["vault-error"].exists)
        capture("offline-saved-checkout-reopened")
    }
}
