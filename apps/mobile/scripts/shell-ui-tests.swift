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

    private func returnFromNotes(browserExpected: Bool = true) {
        let back = app.buttons["notes-back"]
        if back.waitForExistence(timeout: 10) {
            XCTAssertTrue(back.isHittable)
            back.tap()
        } else {
            let nativeBack = app.navigationBars.buttons.firstMatch
            XCTAssertTrue(nativeBack.exists)
            nativeBack.tap()
        }
        if browserExpected {
            XCTAssertTrue(app.descendants(matching: .any)["notes-browser"].waitForExistence(timeout: 20))
        } else {
            XCTAssertTrue(app.staticTexts["vault-status"].waitForExistence(timeout: 20))
        }
    }

    private func openRememberedVault(_ button: XCUIElement) {
        button.tap()
        XCTAssertTrue(app.descendants(matching: .any)["notes-browser"].waitForExistence(timeout: 20))
        returnFromNotes(browserExpected: false)
    }

    private func openShellBrowser() {
        let status = app.staticTexts["vault-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 30))
        let current = NSPredicate(format: "label CONTAINS %@", "fixture/shell")
        let saved = app.buttons["vault-open-fixture-shell"]
        if saved.waitForExistence(timeout: 2) {
            swipeUntilHittable(saved)
            saved.tap()
        } else {
            XCTAssertTrue(current.evaluate(with: status))
            app.buttons["vault-open"].tap()
        }
        XCTAssertTrue(app.descendants(matching: .any)["notes-browser"].waitForExistence(timeout: 30))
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
        openRememberedVault(saved)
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
        openRememberedVault(remembered)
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
        openRememberedVault(shell)
        let shellStatus = NSPredicate(format: "label CONTAINS %@", "fixture/shell")
        expectation(for: shellStatus, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        let saved = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(saved.waitForExistence(timeout: 20))
        swipeUntilHittable(saved)
        openRememberedVault(saved)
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
        openRememberedVault(saved)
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
        openShellBrowser()
        returnFromNotes(browserExpected: false)
        expectation(for: shell, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        let savedVault = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(savedVault.waitForExistence(timeout: 20))
        swipeUntilHittable(savedVault)
        openRememberedVault(savedVault)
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
        openRememberedVault(openedShell)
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

    private func notesRow(_ identifier: String, swipingUp: Bool? = nil) throws -> XCUIElement {
        for attempt in 0...8 {
            let cells = app.tables["notes-folder-list"].cells
                .containing(.button, identifier: identifier).allElementsBoundByIndex
                .filter { $0.isHittable }
            if !cells.isEmpty {
                XCTAssertEqual(cells.count, 1)
                let cell = try XCTUnwrap(cells.count == 1 ? cells.first : nil)
                XCTAssertEqual(cell.buttons.matching(identifier: identifier).count, 1)
                return cell.buttons[identifier]
            }
            guard attempt < 8, let swipingUp else { break }
            if swipingUp { app.swipeUp() } else { app.swipeDown() }
        }
        return try XCTUnwrap(nil as XCUIElement?, "No visible notes row: \(identifier)")
    }

    func testNativeNotesBrowserReadsNestedNotesAndPreservesNavigationContext() throws {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        openShellBrowser()
        let browser = app.descendants(matching: .any)["notes-browser"]
        XCTAssertTrue(browser.waitForExistence(timeout: 30))
        XCTAssertTrue(app.descendants(matching: .any)["notes-folder-list"].exists)
        XCTAssertTrue(app.buttons["folder-Projects"].exists)
        XCTAssertTrue(app.buttons["folder-Empty"].exists)
        XCTAssertTrue(app.buttons["folder-Assets"].exists)
        XCTAssertTrue(app.buttons["note-Note 01.md"].exists)
        XCTAssertTrue(app.buttons["notes-refresh"].isEnabled)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] %@", ".local.")).firstMatch.exists)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] %@", ".secrets")).firstMatch.exists)
        try app.performAccessibilityAudit()
        capture("native-notes-browser-root")

        try notesRow("folder-Projects").tap()
        XCTAssertTrue(app.descendants(matching: .any)["notes-browser"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["note-Projects/nested.md"].waitForExistence(timeout: 20))
        try notesRow("note-Projects/nested.md").tap()
        let source = app.textViews["note-source"]
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        XCTAssertEqual(source.label, "Projects/nested.md")
        XCTAssertTrue(source.value as? String == "Nested source fixture.\n")
        XCTAssertEqual(app.keyboards.count, 0)
        capture("native-notes-nested-source")
        returnFromNotes()
        XCTAssertTrue(app.buttons["note-Projects/nested.md"].exists)
        returnFromNotes()
        XCTAssertTrue(app.buttons["folder-Projects"].exists)

        let row = try notesRow("note-Note 24.md", swipingUp: true)
        XCTAssertTrue(row.isHittable)
        let rowY = row.frame.minY
        row.tap()
        XCTAssertTrue(app.textViews["note-source"].waitForExistence(timeout: 20))
        returnFromNotes()
        XCTAssertEqual(abs(try notesRow("note-Note 24.md").frame.minY - rowY), 0, accuracy: 3)

        let firstNote = try notesRow("note-Note 01.md", swipingUp: false)
        XCTAssertTrue(firstNote.isHittable)
        firstNote.tap()
        XCTAssertTrue(app.textViews["note-source"].waitForExistence(timeout: 20))
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertTrue(browser.waitForExistence(timeout: 20))
        let list = app.tables["notes-folder-list"]
        let viewport = list.frame.intersection(app.frame)
        let visibleRows = list.cells.allElementsBoundByIndex.filter {
            $0.isHittable && viewport.contains($0.frame)
        }
        XCTAssertFalse(visibleRows.isEmpty)
        for cell in visibleRows {
            XCTAssertEqual(cell.buttons.count, 1)
        }
        capture("native-notes-edge-back")
    }

    func testNativeNotesEmptyFolderAndRecoverableReadFailure() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "notes-error-once"
        app.launch()
        openShellBrowser()
        app.buttons["folder-Empty"].tap()
        XCTAssertTrue(app.staticTexts["notes-empty"].waitForExistence(timeout: 20))
        returnFromNotes()
        app.buttons["folder-Assets"].tap()
        XCTAssertTrue(app.staticTexts["notes-empty"].waitForExistence(timeout: 20))
        returnFromNotes()
        app.buttons["note-Note 01.md"].tap()
        XCTAssertTrue(app.staticTexts["notes-error"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["notes-retry"].exists)
        app.buttons["notes-retry"].tap()
        let source = app.textViews["note-source"]
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        XCTAssertEqual(source.value as? String, "Public root fixture.\n")
        XCTAssertEqual(app.keyboards.count, 0)
        capture("native-notes-read-retry")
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
        openRememberedVault(app.buttons["vault-open"])
        expectation(for: ready, evaluatedWith: status)
        waitForExpectations(timeout: 30)
        XCTAssertFalse(app.staticTexts["vault-error"].exists)
        capture("offline-saved-checkout-reopened")
    }
}
