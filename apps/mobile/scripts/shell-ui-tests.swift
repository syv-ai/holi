import XCTest

final class HoliShellAcceptance: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = false
        addTeardownBlock { XCUIDevice.shared.orientation = .portrait }
        app = XCUIApplication(bundleIdentifier: "ai.syv.holi.compatibility")
        app.launchEnvironment["HOLI_MOBILE_LAUNCH"] = "shell-fixture"
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] = ProcessInfo.processInfo.environment["HOLI_MOBILE_SHELL_FIXTURE_RUN_ID"] ?? ""
    }

    private func showSettings() {
        let settings = app.buttons["notes-settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 30))
        XCTAssertTrue(settings.isHittable)
        settings.tap()
        XCTAssertTrue(app.staticTexts["github-status"].waitForExistence(timeout: 20))
    }

    private func showVaults() {
        let vaults = app.buttons["notes-vaults"]
        XCTAssertTrue(vaults.waitForExistence(timeout: 30))
        XCTAssertTrue(vaults.isHittable)
        vaults.tap()
        XCTAssertTrue(app.staticTexts["vault-status"].waitForExistence(timeout: 20))
    }

    private func overlayBack() {
        let back = app.navigationBars.buttons.firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 20))
        XCTAssertTrue(back.isHittable)
        XCTAssertFalse(back.label.isEmpty)
        back.tap()
    }

    private func signIn() {
        showSettings()
        if !app.buttons["github-sign-out"].exists {
            let signIn = app.buttons["github-sign-in"]
            XCTAssertTrue(signIn.waitForExistence(timeout: 30))
            signIn.tap()
            let retry = app.buttons["github-retry"]
            if retry.waitForExistence(timeout: 10) { retry.tap() }
            XCTAssertTrue(app.buttons["github-sign-out"].waitForExistence(timeout: 30))
        }
        overlayBack()
    }

    private func addVault() {
        showVaults()
        let add = app.buttons["vault-add"]
        XCTAssertTrue(add.waitForExistence(timeout: 20))
        swipeUntilHittable(add)
        add.tap()
    }

    private func swipeUntilHittable(_ element: XCUIElement, swipingUp: Bool = true) {
        for _ in 0..<8 {
            if element.isHittable { return }
            if swipingUp { app.swipeUp() } else { app.swipeDown() }
        }
        XCTAssertTrue(element.isHittable)
    }

    private func returnFromNotes() {
        let back = app.buttons["BackButton"]
        XCTAssertTrue(back.waitForExistence(timeout: 20))
        XCTAssertTrue(back.isHittable)
        XCTAssertFalse(back.label.isEmpty)
        back.tap()
        XCTAssertTrue(app.descendants(matching: .any)["notes-browser"].waitForExistence(timeout: 20))
    }

    private func notesHome(_ remote: String, timeout: TimeInterval = 30) {
        let identity = app.staticTexts["notes-vault-identity"]
        let matches = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND label == %@", remote), object: identity)
        XCTAssertEqual(XCTWaiter.wait(for: [matches], timeout: timeout), .completed)
        XCTAssertTrue(app.tables["notes-folder-list"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["notes-recents"].isHittable)
        XCTAssertTrue(app.buttons["notes-favourites"].isHittable)
    }

    private func expectVaultStatus(_ remote: String, _ branch: String) {
        let status = app.staticTexts["vault-status"]
        let current = NSPredicate(format: "exists == true AND label CONTAINS %@ AND label CONTAINS %@", remote, "(\(branch))")
        let match = XCTNSPredicateExpectation(predicate: current, object: status)
        XCTAssertEqual(XCTWaiter.wait(for: [match], timeout: 30), .completed)
    }

    private func openRememberedVault(_ remote: String) {
        showVaults()
        let open = app.buttons["vault-open-" + remote.replacingOccurrences(of: "/", with: "-")]
        XCTAssertTrue(open.waitForExistence(timeout: 20))
        swipeUntilHittable(open)
        open.tap()
        notesHome(remote)
    }

    private func openShellBrowser() {
        let identity = app.staticTexts["notes-vault-identity"]
        XCTAssertTrue(identity.waitForExistence(timeout: 30))
        if identity.label != "fixture/shell" { openRememberedVault("fixture/shell") }
        notesHome("fixture/shell")
    }

    private func verifyRememberedStatus(_ remote: String, _ branch: String) {
        showVaults()
        expectVaultStatus(remote, branch)
        XCTAssertTrue(app.staticTexts["github-status"].exists)
        XCTAssertFalse(app.staticTexts["vault-error"].exists)
        overlayBack()
        notesHome(remote)
    }

    private func typeNativeKeyboardText(_ text: String) {
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 10))
        for character in text {
            switch character {
            case " ":
                keyboard.keys["space"].tap()
            case ".", "/", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9":
                keyboard.keys["more"].tap()
                keyboard.keys[String(character)].tap()
                keyboard.keys["more"].tap()
            case "\\":
                keyboard.keys["more"].tap()
                keyboard.buttons["shift"].tap()
                keyboard.keys["\\"].tap()
                keyboard.keys["more"].tap()
            default:
                let key = String(character).lowercased()
                if String(character) != key {
                    keyboard.buttons["shift"].tap()
                }
                keyboard.keys.matching(NSPredicate(format: "label ==[c] %@", key)).firstMatch.tap()
            }
        }
    }

    private func capture(_ name: String) {
        let screenshot = name.hasPrefix("native-note-summary")
            ? XCUIScreen.main.screenshot() : app.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testOfflineEditSurvivesRestartAsPendingSync() throws {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "picker"
        app.launch()
        signIn()
        if app.staticTexts["notes-vault-identity"].label != "fixture/vault" { openRememberedVault("fixture/vault") }
        notesHome("fixture/vault")
        try notesRow("note-selected.md").tap()
        let source = expectSource("selected.md", "selected branch bytes\n")
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.96)).tap()
        typeNativeKeyboardText("123")
        let edited = "selected branch bytes\n123"
        XCTAssertEqual(source.value as? String, edited)
        app.buttons["BackButton"].tap()
        showSettings()
        app.buttons["vault-sync-start"].tap()
        XCTAssertTrue(app.staticTexts["vault-sync-status"].waitForExistence(timeout: 30))
        let offline = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label CONTAINS %@", "Offline"),
            object: app.staticTexts["vault-sync-status"]
        )
        XCTAssertEqual(XCTWaiter.wait(for: [offline], timeout: 30), .completed)
        app.terminate()
        app.launch()
        notesHome("fixture/vault")
        try notesRow("note-selected.md").tap()
        expectSource("selected.md", edited)
        app.buttons["BackButton"].tap()
        showSettings()
        let pending = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label CONTAINS %@", "Pending"),
            object: app.staticTexts["vault-sync-status"]
        )
        XCTAssertEqual(XCTWaiter.wait(for: [pending], timeout: 30), .completed)
        capture("mobile-sync-pending-after-restart")
        app.terminate()
    }

    func testUpgradedOfflineNote() throws {
        app.launch()
        notesHome("fixture/vault")
        try notesRow("note-selected.md").tap()
        expectSource("selected.md", "selected branch bytes\n123")
        capture("mobile-upgrade-offline-edit")
        app.buttons["BackButton"].tap()
        showSettings()
        let pending = app.staticTexts["vault-sync-status"]
        XCTAssertTrue(pending.waitForExistence(timeout: 30))
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "Pending"), object: pending)], timeout: 30), .completed)
        capture("mobile-upgrade-pending")
        app.terminate()
    }

    func testReconnectRequiresExplicitSyncAndPublishesSelectedNote() throws {
        app.launch()
        notesHome("fixture/vault")
        showSettings()
        let pending = app.staticTexts["vault-sync-status"]
        XCTAssertTrue(pending.waitForExistence(timeout: 30))
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "Pending"), object: pending)], timeout: 30), .completed)
        XCTAssertTrue(app.buttons["vault-sync-start"].exists)
        capture("mobile-sync-reconnect-pending")
        app.buttons["vault-sync-start"].tap()
        let complete = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label CONTAINS %@", "Sync complete"),
            object: app.staticTexts["vault-sync-status"]
        )
        XCTAssertEqual(XCTWaiter.wait(for: [complete], timeout: 60), .completed)
        capture("mobile-sync-complete")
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
        showSettings()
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
        showSettings()
        app.buttons["github-sign-in"].tap()
        XCTAssertTrue(app.buttons["github-retry"].waitForExistence(timeout: 20))
        app.buttons["github-retry"].tap()
        XCTAssertTrue(app.buttons["github-sign-out"].waitForExistence(timeout: 30))
        app.terminate()
        app.launch()
        showSettings()
        XCTAssertTrue(app.buttons["github-sign-out"].waitForExistence(timeout: 30))
        capture("native-persisted-credential")
        app.buttons["github-sign-out"].tap()
        XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 20))
        app.terminate()
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        showSettings()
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
            addVault()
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
                    swipeUntilHittable(app.buttons["branch-refresh"])
                    app.buttons["branch-refresh"].tap()
                    XCTAssertTrue(app.buttons["branch-main"].waitForExistence(timeout: 30))
                }
                capture("picker-recovery-\(mode)")
            case "error-once":
                XCTAssertTrue(app.staticTexts["repository-error"].waitForExistence(timeout: 30))
                swipeUntilHittable(app.buttons["repository-refresh"])
                app.buttons["repository-refresh"].tap()
                XCTAssertTrue(app.buttons["repository-fixture-vault"].waitForExistence(timeout: 30))
                capture("picker-recovery-repository-retry")
            case "forbidden-once", "rate-limited-once", "expired":
                XCTAssertTrue(app.staticTexts["repository-error"].waitForExistence(timeout: 30))
                XCTAssertTrue(app.buttons["repository-refresh"].isEnabled)
                XCTAssertTrue(app.buttons["github-sign-out"].exists)
                capture("picker-recovery-\(mode)")
                if mode == "expired" {
                    swipeUntilHittable(app.buttons["repository-refresh"])
                    app.buttons["repository-refresh"].tap()
                    XCTAssertTrue(app.staticTexts["repository-error"].waitForExistence(timeout: 30))
                    swipeUntilHittable(app.buttons["vault-picker-close"], swipingUp: false)
                    app.buttons["vault-picker-close"].tap()
                    showSettings()
                    app.buttons["github-sign-out"].tap()
                    XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 20))
                    overlayBack()
                    signIn()
                    addVault()
                } else {
                    swipeUntilHittable(app.buttons["repository-refresh"])
                    app.buttons["repository-refresh"].tap()
                }
                XCTAssertTrue(app.buttons["repository-fixture-vault"].waitForExistence(timeout: 30))
                capture("picker-recovered-\(mode)")
            case "delayed":
                XCTAssertTrue(app.activityIndicators["repository-loading"].waitForExistence(timeout: 10))
                swipeUntilHittable(app.buttons["vault-picker-close"], swipingUp: false)
                app.buttons["vault-picker-close"].tap()
                let headingReturns = XCTNSPredicateExpectation(
                    predicate: NSPredicate(format: "exists == true"),
                    object: heading,
                )
                headingReturns.isInverted = true
                XCTAssertEqual(XCTWaiter.wait(for: [headingReturns], timeout: 3), .completed)
                notesHome("fixture/shell")
                showVaults()
                XCTAssertTrue(app.buttons["vault-add"].exists)
                XCTAssertFalse(heading.exists)
                capture("picker-recovery-delayed-closed")
            default:
                XCTFail("Unexpected picker fixture mode")
            }
        }
        overlayBack()
        showSettings()
        app.buttons["github-sign-out"].tap()
        XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 20))
    }

    func testPickerAcquiresPagedRepositoryAndBranch() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "picker"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        signIn()
        addVault()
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
        swipeUntilHittable(app.buttons["acquisition-start"])
        app.buttons["acquisition-start"].tap()
        notesHome("fixture/vault", timeout: 60)
        XCTAssertTrue(app.buttons["note-selected.md"].exists)
        verifyRememberedStatus("fixture/vault", "review/mobile")
        capture("picker-acquired-paged-selection")
    }

    func testPartialPackFailurePreservesSavedVaultForRetry() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "partial"
        app.launch()
        signIn()
        addVault()
        let repository = app.buttons["repository-fixture-partial"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        swipeUntilHittable(repository)
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        swipeUntilHittable(branch)
        branch.tap()
        swipeUntilHittable(app.buttons["acquisition-start"])
        app.buttons["acquisition-start"].tap()
        XCTAssertTrue(app.staticTexts["acquisition-error"].waitForExistence(timeout: 60))
        expectVaultStatus("fixture/vault", "review/mobile")
        app.terminate()
        app.launch()
        notesHome("fixture/vault")
        verifyRememberedStatus("fixture/vault", "review/mobile")
        capture("partial-pack-failure-keeps-previous-vault-after-relaunch")
    }

    func testPartialPackAcquisitionSucceedsAfterRetry() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "partial-retry"
        app.launch()
        signIn()
        addVault()
        let repository = app.buttons["repository-fixture-partial"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        swipeUntilHittable(repository)
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        swipeUntilHittable(branch)
        branch.tap()
        swipeUntilHittable(app.buttons["acquisition-start"])
        app.buttons["acquisition-start"].tap()
        notesHome("fixture/partial", timeout: 60)
        verifyRememberedStatus("fixture/partial", "main")
        capture("partial-pack-retry-acquired-vault")
        openRememberedVault("fixture/vault")
        verifyRememberedStatus("fixture/vault", "review/mobile")
    }

    func testMissingBranchAcquisitionPreservesSavedVault() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "missing-branch"
        app.launch()
        signIn()
        addVault()
        let repository = app.buttons["repository-fixture-missing"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        swipeUntilHittable(repository)
        repository.tap()
        let branch = app.buttons["branch-missing/mobile"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        swipeUntilHittable(branch)
        branch.tap()
        swipeUntilHittable(app.buttons["acquisition-start"])
        app.buttons["acquisition-start"].tap()
        XCTAssertTrue(app.staticTexts["acquisition-error"].waitForExistence(timeout: 30))
        expectVaultStatus("fixture/vault", "review/mobile")
        capture("missing-branch-keeps-previous-selection")
        let main = app.buttons["branch-main"]
        XCTAssertTrue(main.waitForExistence(timeout: 30))
        swipeUntilHittable(main, swipingUp: false)
        main.tap()
        swipeUntilHittable(app.buttons["acquisition-start"])
        app.buttons["acquisition-start"].tap()
        notesHome("fixture/missing", timeout: 60)
        verifyRememberedStatus("fixture/missing", "main")
        capture("missing-branch-recovery-selects-main")
        showVaults()
        XCTAssertTrue(app.buttons["vault-add"].waitForExistence(timeout: 20))
        overlayBack()
        openRememberedVault("fixture/vault")
        verifyRememberedStatus("fixture/vault", "review/mobile")
    }

    func testCancelsNativeAcquisitionAndReopensSavedVault() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "cancel"
        app.launch()
        signIn()
        addVault()
        let repository = app.buttons["repository-fixture-cancel"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        swipeUntilHittable(repository)
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        swipeUntilHittable(branch)
        branch.tap()
        swipeUntilHittable(app.buttons["acquisition-start"])
        app.buttons["acquisition-start"].tap()
        let cancel = app.buttons["acquisition-cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 30))
        capture("native-acquisition-stalled-before-cancel")
        swipeUntilHittable(cancel)
        cancel.tap()
        XCTAssertTrue(app.buttons["acquisition-start"].waitForExistence(timeout: 60))
        XCTAssertFalse(app.staticTexts["acquisition-error"].exists)
        swipeUntilHittable(app.buttons["vault-picker-close"], swipingUp: false)
        app.buttons["vault-picker-close"].tap()
        notesHome("fixture/vault")
        openRememberedVault("fixture/shell")
        verifyRememberedStatus("fixture/shell", "main")
        openRememberedVault("fixture/vault")
        verifyRememberedStatus("fixture/vault", "review/mobile")
        capture("native-acquisition-cancelled-saved-vault-selected")
    }

    func testCancelledAcquisitionCanRetry() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "cancel"
        app.launch()
        signIn()
        addVault()
        let repository = app.buttons["repository-fixture-cancel"]
        XCTAssertTrue(repository.waitForExistence(timeout: 30))
        swipeUntilHittable(repository)
        repository.tap()
        let branch = app.buttons["branch-main"]
        XCTAssertTrue(branch.waitForExistence(timeout: 30))
        swipeUntilHittable(branch)
        branch.tap()
        swipeUntilHittable(app.buttons["acquisition-start"])
        app.buttons["acquisition-start"].tap()
        notesHome("fixture/cancel", timeout: 60)
        verifyRememberedStatus("fixture/cancel", "main")
        capture("cancelled-acquisition-retry-succeeds")
        openRememberedVault("fixture/vault")
        verifyRememberedStatus("fixture/vault", "review/mobile")
    }

    func testReopensAndSwitchesRememberedVaultsOffline() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        showSettings()
        if app.buttons["github-sign-out"].exists {
            app.buttons["github-sign-out"].tap()
            XCTAssertTrue(app.buttons["github-sign-in"].waitForExistence(timeout: 20))
        }
        overlayBack()
        openShellBrowser()
        verifyRememberedStatus("fixture/shell", "main")
        openRememberedVault("fixture/vault")
        verifyRememberedStatus("fixture/vault", "review/mobile")
        capture("offline-remembered-acquired-vault-opened")
        app.terminate()
        app.launch()
        notesHome("fixture/vault")
        showSettings()
        XCTAssertFalse(app.buttons["github-sign-out"].exists)
        overlayBack()
        openRememberedVault("fixture/shell")
        verifyRememberedStatus("fixture/shell", "main")
        capture("offline-remembered-shell-vault-reopened")
        app.terminate()
        app.launch()
        notesHome("fixture/shell")
        showSettings()
        XCTAssertFalse(app.buttons["github-sign-out"].exists)
        overlayBack()
        capture("offline-vault-selection-persists-after-relaunch")
    }

    private func notesRow(
        _ identifier: String, in table: String = "notes-folder-list", swipingUp: Bool? = nil
    ) throws -> XCUIElement {
        for attempt in 0...40 {
            let cells = app.tables[table].cells
                .containing(.button, identifier: identifier).allElementsBoundByIndex
                .filter { $0.isHittable }
            if !cells.isEmpty {
                XCTAssertEqual(cells.count, 1)
                let cell = try XCTUnwrap(cells.count == 1 ? cells.first : nil)
                XCTAssertEqual(cell.buttons.matching(identifier: identifier).count, 1)
                return cell.buttons[identifier]
            }
            guard attempt < 40, let swipingUp else { break }
            let list = app.tables[table]
            if !app.launchArguments.contains("UICTContentSizeCategoryAccessibilityXXXL") {
                if swipingUp { list.swipeUp() } else { list.swipeDown() }
                continue
            }
            let start = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: swipingUp ? 0.8 : 0.2))
            let end = list.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: swipingUp ? 0.2 : 0.8))
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        return try XCTUnwrap(nil as XCUIElement?, "No visible notes row: \(identifier)")
    }

    func testNativeAskAboutVaultShowsRetrievedSource() throws {
        launchOffline("notes-agent-deterministic")
        openShellBrowser()
        notesHome("fixture/shell")
        try notesRow("note-Note 01.md").tap()
        app.buttons["note-agent-open"].tap()
        let question = app.textFields["note-agent-question"]
        XCTAssertTrue(question.waitForExistence(timeout: 10), app.debugDescription)
        question.tap()
        question.typeText("Where is the nested source?")
        app.buttons["note-agent-ask-vault"].tap()
        XCTAssertTrue(app.staticTexts["note-agent-response"].waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertEqual(app.staticTexts["note-agent-vault-source-0"].label, "Source: Projects/nested.md", app.debugDescription)
        capture("native-ask-about-vault-source")
    }

    func testNativeNoteExplanationUsesExplicitSelectionOnly() throws {
        launchOffline("notes-summary-deterministic")
        openShellBrowser()
        notesHome("fixture/shell")
        try notesRow("note-Note 01.md").tap()
        expectSource("Note 01.md", "Public root fixture.\n")
        let explain = app.buttons["note-explain-selection"]
        XCTAssertTrue(explain.waitForExistence(timeout: 20))
        explain.tap()
        let guidance = app.staticTexts["note-summary-status"]
        XCTAssertTrue(guidance.waitForExistence(timeout: 10))
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-output"].exists)
        capture("native-note-explanation-no-selection")
        app.buttons["note-summary-dismiss"].tap()

        let source = app.textViews["note-source"]
        let passage = source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 25, dy: 18))
        passage.doubleTap()
        capture("native-note-explanation-native-selection")
        explain.tap()
        let simulated = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Simulated explanation output:")
        ).firstMatch
        XCTAssertTrue(simulated.waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertTrue(simulated.label.contains("Public"), simulated.label)
        XCTAssertFalse(simulated.label.contains("saved source"), simulated.label)
        XCTAssertFalse(simulated.label.contains("root fixture"), simulated.label)
        XCTAssertTrue(app.buttons["note-summary-dismiss"].waitForExistence(timeout: 10))
        capture("native-note-explanation-selected-passage")
        app.buttons["note-summary-dismiss"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        passage.doubleTap()
        explain.tap()
        XCTAssertTrue(app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Simulated explanation output:")
        ).firstMatch.waitForExistence(timeout: 10))
        let cancel = app.buttons["note-summary-cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        cancel.tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        capture("native-note-explanation-cancelled")
        passage.doubleTap()
        explain.tap()
        XCTAssertTrue(app.buttons["note-summary-cancel"].waitForExistence(timeout: 10))
        capture("native-note-explanation-held")
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0)).withOffset(CGVector(dx: 0, dy: 18)).tap()
        typeNativeKeyboardText("X")
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        XCTAssertEqual(source.value as? String, "Public root fixture.X\n")
        capture("native-note-explanation-edit-invalidated")
    }

    func testNativeNoteExplanationSimulatorUnavailableRefusal() throws {
        launchOffline("notes-summary-native")
        openShellBrowser()
        notesHome("fixture/shell")
        try notesRow("note-Note 03.md").tap()
        expectSource("Note 03.md", "Public note 03.\n")
        let source = app.textViews["note-source"]
        source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 25, dy: 18)).doubleTap()
        app.buttons["note-explain-selection"].tap()
        let status = app.staticTexts["note-summary-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 15), app.debugDescription)
        XCTAssertTrue(
            status.label.contains("does not support on-device explanation") ||
                status.label.contains("unavailable in the iOS simulator"),
            status.label + "\\n" + app.debugDescription
        )
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-output"].exists)
        capture("native-note-explanation-simulator-refusal")
    }

    func testNativeNoteExplanationLargestTypeLandscapeKeepsActionReachable() throws {
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        launchOffline("notes-summary-deterministic-large")
        openShellBrowser()
        try notesRow("note-Note 04.md", swipingUp: true).tap()
        expectSource("Note 04.md", "Public note 04.\n")
        XCUIDevice.shared.orientation = .landscapeLeft
        let explain = app.buttons["note-explain-selection"]
        swipeUntilHittable(explain)
        XCTAssertTrue(explain.isHittable, app.debugDescription)
        capture("native-note-explanation-largest-type-landscape-action")
        let source = app.textViews["note-source"]
        XCTAssertGreaterThan(source.frame.height, 44)
        let start = source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 25, dy: 18))
        start.doubleTap()
        app.navigationBars["Note 04.md"].staticTexts["Note 04.md"].tap()
        XCTAssertEqual(source.value as? String, "Public note 04.\n")
        XCTAssertTrue(explain.isHittable, app.debugDescription)
        explain.tap()
        let simulated = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Simulated explanation output:")
        ).firstMatch
        XCTAssertTrue(simulated.waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertTrue(simulated.label.contains("Public"), simulated.label)
        XCTAssertFalse(simulated.label.contains("note 04"), simulated.label)
        XCTAssertGreaterThan(source.frame.height, 44)
        capture("native-note-explanation-largest-type-landscape-output")
        XCTAssertTrue(app.scrollViews["note-summary-output"].isHittable, app.debugDescription)
        let dismiss = app.buttons["note-summary-dismiss"]
        XCTAssertTrue(dismiss.isHittable, app.debugDescription)
        dismiss.tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        XCTAssertTrue(explain.isHittable, app.debugDescription)
        start.doubleTap()
        app.navigationBars["Note 04.md"].staticTexts["Note 04.md"].tap()
        XCTAssertEqual(source.value as? String, "Public note 04.\n")
        XCTAssertTrue(explain.isHittable, app.debugDescription)
        explain.tap()
        let cancel = app.buttons["note-summary-cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        XCTAssertTrue(cancel.isHittable, app.debugDescription)
        cancel.tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        XCTAssertTrue(source.isHittable, app.debugDescription)
    }

    func testNativeNoteAgentProposalRequiresApprovalAndSavesDraft() throws {
        launchOffline("notes-agent-deterministic")
        openShellBrowser()
        notesHome("fixture/shell")
        try notesRow("note-Note 02.md").tap()
        let source = app.textViews["note-source"]
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        XCTAssertEqual(source.value as? String, "Public note 02.\n")
        let passage = source.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 25, dy: 18))
        passage.doubleTap()
        app.buttons["note-agent-selection"].tap()
        app.buttons["note-agent-explain"].tap()
        let answer = app.staticTexts["note-agent-response"]
        XCTAssertTrue(answer.waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertEqual(answer.label, "Selected text: Public")
        capture("native-note-agent-selection")
        app.buttons["note-agent-dismiss"].tap()
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.8)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        let launcher = app.buttons["note-agent-open"]
        XCTAssertTrue(launcher.isHittable, app.debugDescription)
        XCTAssertLessThan(launcher.frame.maxY, app.keyboards.firstMatch.frame.minY)
        launcher.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        let improve = app.buttons["note-agent-improve"]
        XCTAssertTrue(improve.waitForExistence(timeout: 10), app.debugDescription)
        improve.tap()
        let approve = app.buttons["note-agent-approve"]
        XCTAssertTrue(approve.waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertEqual(source.value as? String, "Public note 02.\n")
        app.buttons["note-agent-dismiss"].tap()
        XCTAssertEqual(source.value as? String, "Public note 02.\n")
        app.buttons["note-agent-open"].tap()
        improve.tap()
        XCTAssertTrue(approve.waitForExistence(timeout: 10), app.debugDescription)
        capture("native-note-agent-edit-awaits-approval")
        approve.tap()
        let edited = XCTNSPredicateExpectation(
            predicate: NSPredicate(
                format: "value == %@",
                "Public note 02.\n\nImproved fixture passage."
            ),
            object: source,
        )
        XCTAssertEqual(XCTWaiter.wait(for: [edited], timeout: 20), .completed, app.debugDescription)
        let saved = app.staticTexts["note-save-status"]
        let savedExpectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", "Saved on this device"),
            object: saved,
        )
        XCTAssertEqual(XCTWaiter.wait(for: [savedExpectation], timeout: 20), .completed)
        capture("native-note-agent-approved-edit")
    }

    func testNativeNoteSummaryExplicitDeterministicLifecycleAndInvalidation() throws {
        launchOffline("notes-summary-deterministic")
        openShellBrowser()
        notesHome("fixture/shell")
        try notesRow("note-Note 01.md").tap()
        expectSource("Note 01.md", "Public root fixture.\n")
        XCTAssertTrue(app.buttons["note-summary-start"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        capture("native-note-summary-idle-no-generation")

        app.buttons["note-summary-start"].tap()
        let simulated = app.staticTexts.matching(
            NSPredicate(format: "label CONTAINS %@", "Simulated summary:")
        ).firstMatch
        XCTAssertTrue(simulated.waitForExistence(timeout: 10))
        let revised = app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Simulated summary: revised fixture text.")
        ).firstMatch
        XCTAssertTrue(revised.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["note-summary-cancel"].waitForNonExistence(timeout: 10))
        capture("native-note-summary-after-action")
        XCTAssertTrue(app.buttons["note-summary-dismiss"].waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertGreaterThan(revised.label.count, 1000, revised.label + "\n" + app.debugDescription)
        capture("native-note-summary-simulated-complete")
        app.buttons["note-summary-dismiss"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)

        app.buttons["note-summary-start"].tap()
        XCTAssertTrue(simulated.waitForExistence(timeout: 10))
        app.buttons["note-summary-cancel"].tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        let lateOutput = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true"),
            object: revised,
        )
        lateOutput.isInverted = true
        XCTAssertEqual(XCTWaiter.wait(for: [lateOutput], timeout: 1), .completed)

        app.buttons["note-summary-start"].tap()
        XCTAssertTrue(simulated.waitForExistence(timeout: 10))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10))
        expectation(
            for: NSPredicate(format: "value == %@", "active"),
            evaluatedWith: app.otherElements["shell-root"]
        )
        waitForExpectations(timeout: 10)
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        XCTAssertTrue(app.buttons["note-summary-start"].isEnabled, app.debugDescription)

        app.buttons["note-summary-start"].tap()
        XCTAssertTrue(simulated.waitForExistence(timeout: 10), app.debugDescription)
        let source = app.textViews["note-source"]
        source.tap()
        typeNativeKeyboardText(" changed")
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        for _ in 0..<8 { app.keyboards.keys["delete"].tap() }
        XCTAssertEqual(source.value as? String, "Public root fixture.\n")
        let saved = app.staticTexts["note-save-status"]
        let restored = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", "Saved on this device"), object: saved
        )
        XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 20), .completed)
        app.buttons["note-summary-start"].tap()
        XCTAssertTrue(simulated.waitForExistence(timeout: 10))
        returnFromNotes()
        try notesRow("note-Note 02.md").tap()
        expectSource("Note 02.md", "Public note 02.\n")
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        app.buttons["note-summary-start"].tap()
        XCTAssertTrue(simulated.waitForExistence(timeout: 10))
        showVaults()
        let otherVault = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(otherVault.waitForExistence(timeout: 20))
        swipeUntilHittable(otherVault)
        otherVault.tap()
        notesHome("fixture/vault")
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        openRememberedVault("fixture/shell")
    }

    func testNativeNoteSummaryLargestTypeLandscapeKeepsControlsAndEditorReachable() throws {
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        launchOffline("notes-summary-deterministic-large")
        openShellBrowser()
        try notesRow("note-Note 04.md", swipingUp: true).tap()
        expectSource("Note 04.md", "Public note 04.\n")
        app.buttons["note-summary-start"].tap()
        let dismiss = app.buttons["note-summary-dismiss"]
        XCTAssertTrue(dismiss.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["note-summary-cancel"].waitForNonExistence(timeout: 10))
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(dismiss.isHittable)
        capture("native-note-summary-landscape-layout")
        XCTAssertTrue(app.scrollViews["note-summary-output"].isHittable, app.debugDescription)
        XCTAssertGreaterThan(app.textViews["note-source"].frame.height, 44)
        capture("native-note-summary-largest-type-landscape-complete")
        dismiss.tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        app.buttons["note-summary-start"].tap()
        let cancel = app.buttons["note-summary-cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 10))
        XCTAssertTrue(cancel.isHittable)
        capture("native-note-summary-largest-type-landscape-running")
        cancel.tap()
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
    }

    func testNativeNoteSummarySimulatorUnavailableRefusal() throws {
        launchOffline("notes-summary-native")
        openShellBrowser()
        notesHome("fixture/shell")
        try notesRow("note-Note 03.md").tap()
        expectSource("Note 03.md", "Public note 03.\n")
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-panel"].exists)
        app.buttons["note-summary-start"].tap()
        let status = app.staticTexts["note-summary-status"]
        XCTAssertTrue(status.waitForExistence(timeout: 15))
        capture("native-note-summary-native-after-action")
        XCTAssertTrue(
            status.label.contains("does not support on-device summarisation") ||
                status.label.contains("unavailable in the iOS simulator"),
            status.label + "\n" + app.debugDescription
        )
        XCTAssertFalse(app.descendants(matching: .any)["note-summary-output"].exists)
        capture("native-note-summary-simulator-refusal")
    }

    func testNativeNotesBrowserReadsNestedNotesAndPreservesNavigationContext() throws {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "notes-cancelled-back"
        app.launchEnvironment["HOLI_MOBILE_SHELL_OBSERVE_FOCUS"] = "1"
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
        XCTAssertTrue(app.activityIndicators["notes-loading"].waitForExistence(timeout: 20))
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        let short = app.coordinate(withNormalizedOffset: CGVector(dx: 0.18, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: short, withVelocity: .slow, thenHoldForDuration: 0.3)
        expectSource("Note 01.md", "Public root fixture.\n")
        showSettings()
        overlayBack()
        expectSource("Note 01.md", "Public root fixture.\n")
        capture("native-notes-cancelled-edge-back")
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertTrue(browser.waitForExistence(timeout: 20))
        let list = app.tables["notes-folder-list"]
        let viewport = list.frame.intersection(app.frame)
        XCTAssertTrue(app.frame.contains(list.frame))
        let visibleRows = list.cells.allElementsBoundByIndex.filter {
            $0.isHittable && viewport.contains($0.frame)
        }
        XCTAssertFalse(visibleRows.isEmpty)
        for cell in visibleRows {
            if cell.buttons.count != 1 { print(cell.debugDescription) }
            XCTAssertEqual(cell.buttons.count, 1)
        }
        capture("native-notes-edge-back")
        try notesRow("note-Note 01.md").tap()
        expectSource("Note 01.md", "Public root fixture.\n")
        returnFromNotes()
    }

    func testNativeNotesCreationAndRestart() throws {
        launchOffline()
        openShellBrowser()
        app.buttons["notes-new-note"].tap()
        let cancelledName = app.textFields["notes-new-note-name"]
        XCTAssertTrue(cancelledName.waitForExistence(timeout: 20))
        cancelledName.tap()
        typeNativeKeyboardText("cancelled")
        app.buttons["notes-new-note-cancel"].tap()
        XCTAssertTrue(app.tables["notes-folder-list"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["note-cancelled.md"].exists)

        app.buttons["notes-new-note"].tap()
        let name = app.textFields["notes-new-note-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        name.tap()
        typeNativeKeyboardText("../invalid")
        app.buttons["notes-new-note-create"].tap()
        XCTAssertTrue(app.staticTexts["notes-new-note-error"].waitForExistence(timeout: 20))
        XCTAssertEqual(name.value as? String, "../invalid")
        capture("native-notes-create-invalid-path")
        app.buttons["notes-new-note-cancel"].tap()

        app.buttons["notes-new-note"].tap()
        let collisionName = app.textFields["notes-new-note-name"]
        XCTAssertTrue(collisionName.waitForExistence(timeout: 20))
        collisionName.tap()
        typeNativeKeyboardText("Note 01")
        app.buttons["notes-new-note-create"].tap()
        XCTAssertTrue(app.staticTexts["notes-new-note-error"].waitForExistence(timeout: 20))
        XCTAssertEqual(collisionName.value as? String, "Note 01")
        capture("native-notes-create-collision")
        app.buttons["notes-new-note-cancel"].tap()

        app.buttons["notes-new-note"].tap()
        let rootName = app.textFields["notes-new-note-name"]
        XCTAssertTrue(rootName.waitForExistence(timeout: 20))
        rootName.tap()
        typeNativeKeyboardText("created root")
        app.buttons["notes-new-note-create"].tap()
        let rootSource = app.textViews["note-source"]
        XCTAssertTrue(rootSource.waitForExistence(timeout: 20))
        XCTAssertEqual(app.keyboards.count, 0)
        rootSource.tap()
        typeNativeKeyboardText("root note body")
        XCTAssertEqual(rootSource.value as? String, "root note body")
        capture("native-notes-created-root")
        returnFromNotes()
        XCTAssertTrue(app.buttons["note-created root.md"].waitForExistence(timeout: 20))
        app.terminate()
        app.launch()
        openShellBrowser()
        try notesRow("note-created root.md").tap()
        expectSource("created root.md", "root note body")
        XCTAssertEqual(app.keyboards.count, 0)
        capture("native-notes-created-root-reopened")
        returnFromNotes()
        app.buttons["folder-Empty"].tap()
        app.buttons["notes-new-note"].tap()
        let nestedName = app.textFields["notes-new-note-name"]
        XCTAssertTrue(nestedName.waitForExistence(timeout: 20))
        nestedName.tap()
        typeNativeKeyboardText("nested note")
        app.buttons["notes-new-note-create"].tap()
        let nestedSource = app.textViews["note-source"]
        XCTAssertTrue(nestedSource.waitForExistence(timeout: 20))
        XCTAssertEqual(app.keyboards.count, 0)
        nestedSource.tap()
        typeNativeKeyboardText("nested note body")
        XCTAssertEqual(nestedSource.value as? String, "nested note body")
        capture("native-notes-created-nested")
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertEqual(app.textViews["note-source"].value as? String, "nested note body")
        app.terminate()
        app.launch()
        openShellBrowser()
        app.buttons["folder-Empty"].tap()
        XCTAssertTrue(app.buttons["note-Empty/nested note.md"].waitForExistence(timeout: 20))
        try notesRow("note-Empty/nested note.md").tap()
        expectSource("Empty/nested note.md", "nested note body")
        XCTAssertEqual(app.keyboards.count, 0)
        capture("native-notes-created-nested-reopened")
    }


    func testNativeNotesCreationCompletionSurvivesSettings() throws {
        launchOffline("notes-create-completion-overlay")
        openShellBrowser()
        app.buttons["notes-new-note"].tap()
        let name = app.textFields["notes-new-note-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        name.tap()
        typeNativeKeyboardText("overlay note")
        app.buttons["notes-new-note-create"].tap()
        let edgeStart = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        let edgeEnd = app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        edgeStart.press(forDuration: 0.05, thenDragTo: edgeEnd, withVelocity: .slow, thenHoldForDuration: 0.1)
        XCTAssertTrue(name.exists)
        XCTAssertFalse(app.buttons["BackButton"].exists)
        showSettings()
        overlayBack()
        XCTAssertTrue(app.staticTexts["notes-created-status"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["notes-new-note-create"].exists)
        XCTAssertFalse(app.textFields["notes-new-note-name"].exists)
        let open = app.buttons["notes-created-open"]
        XCTAssertTrue(open.waitForExistence(timeout: 20))
        open.tap()
        XCTAssertTrue(app.textViews["note-source"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.textViews["note-source"].value as? String, "")
        returnFromNotes()
        XCTAssertTrue(app.buttons["note-overlay note.md"].waitForExistence(timeout: 20))
        try notesRow("note-overlay note.md", swipingUp: true).tap()
        expectSource("overlay note.md", "")
    }

    func testNativeNotesCreationDynamicTypeLandscape() {
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        defer { XCUIDevice.shared.orientation = .portrait }
        launchOffline()
        openShellBrowser()
        app.buttons["notes-new-note"].tap()
        let name = app.textFields["notes-new-note-name"]
        XCTAssertTrue(name.waitForExistence(timeout: 20))
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertGreaterThan(app.windows.firstMatch.frame.width, app.windows.firstMatch.frame.height)
        name.tap()
        typeNativeKeyboardText("../invalid")
        let scroll = app.scrollViews.firstMatch
        XCTAssertTrue(scroll.waitForExistence(timeout: 20))
        let create = app.buttons["notes-new-note-create"]
        for _ in 0..<8 {
            if create.isHittable { break }
            scroll.swipeUp()
        }
        XCTAssertTrue(create.isHittable)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        create.tap()
        let error = app.staticTexts["notes-new-note-error"]
        XCTAssertTrue(error.waitForExistence(timeout: 20))
        XCTAssertEqual(name.value as? String, "../invalid")
        for _ in 0..<8 {
            if name.isHittable { break }
            scroll.swipeDown()
        }
        XCTAssertTrue(name.isHittable)
        name.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10))
        for _ in 0..<16 {
            if error.isHittable { break }
            let top = max(scroll.frame.minY, app.navigationBars.firstMatch.frame.maxY)
            let bottom = min(scroll.frame.maxY, app.keyboards.firstMatch.frame.minY)
            let below = error.frame.midY > (top + bottom) / 2
            scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.7)).press(
                forDuration: 0.1,
                thenDragTo: scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: below ? 0.5 : 0.9)),
                withVelocity: 100,
                thenHoldForDuration: 0.2
            )
        }
        XCTAssertTrue(error.isHittable)
        let cancel = app.buttons["notes-new-note-cancel"]
        for _ in 0..<8 {
            if cancel.isHittable { break }
            scroll.swipeUp()
        }
        XCTAssertTrue(cancel.isHittable)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        capture("native-notes-create-dynamic-type-landscape")
        cancel.tap()
        XCTAssertTrue(app.descendants(matching: .any)["notes-browser"].waitForExistence(timeout: 20))
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(app.tables["notes-folder-list"].waitForExistence(timeout: 20))
    }

    func testNativeNotesEditingFaultRetrySwitchAndRestart() throws {
        launchOffline("notes-save-error-once")
        openShellBrowser()
        let note = app.buttons["note-Editing.md"]
        XCTAssertTrue(note.waitForExistence(timeout: 20))
        note.tap()
        let source = app.textViews["note-source"]
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        let initialBody = "Original [link](Note%2002.md)\nliteral \\r stays\n"
        let editedBody = initialBody + "Edited native body \\r"
        XCTAssertEqual(source.value as? String, initialBody)
        XCTAssertEqual(app.keyboards.count, 0)
        XCTAssertEqual(app.staticTexts["note-save-status"].label, "Saved on this device")
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.9)).tap()
        typeNativeKeyboardText("Edited native body \\r")
        let retry = app.buttons["note-save-retry"]
        XCTAssertTrue(retry.waitForExistence(timeout: 20))
        XCTAssertEqual(source.value as? String, editedBody)
        XCTAssertTrue(app.buttons["note-copy-retained"].exists)
        capture("native-notes-edit-failure-retained")
        showSettings()
        overlayBack()
        XCTAssertEqual(source.value as? String, editedBody)
        let edgeStart = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        let edgeShort = app.coordinate(withNormalizedOffset: CGVector(dx: 0.18, dy: 0.5))
        edgeStart.press(
            forDuration: 0.05,
            thenDragTo: edgeShort,
            withVelocity: .slow,
            thenHoldForDuration: 0.3
        )
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        XCTAssertEqual(source.value as? String, editedBody)
        returnFromNotes()
        try notesRow("note-Note 02.md").tap()
        expectSource("Note 02.md", "Public note 02.\n")
        returnFromNotes()
        XCTAssertTrue(app.buttons["note-Editing.md"].waitForExistence(timeout: 20))
        app.buttons["note-Editing.md"].tap()
        expectSource("Editing.md", editedBody)
        XCTAssertTrue(app.buttons["note-save-retry"].waitForExistence(timeout: 20))
        capture("native-notes-edit-after-switch")
        openRememberedVault("fixture/vault")
        XCTAssertFalse(app.textViews["note-source"].exists)
        openRememberedVault("fixture/shell")
        try notesRow("note-Editing.md").tap()
        expectSource("Editing.md", editedBody)
        XCTAssertTrue(app.buttons["note-save-retry"].waitForExistence(timeout: 20))
        capture("native-notes-edit-after-vault-switch")
        app.terminate()
        app.launch()
        openShellBrowser()
        try notesRow("note-Editing.md").tap()
        expectSource("Editing.md", editedBody)
        XCTAssertTrue(app.buttons["note-save-retry"].waitForExistence(timeout: 20))
        capture("native-notes-unsaved-restart")
        app.buttons["note-save-retry"].tap()
        let saved = app.staticTexts["note-save-status"]
        let savedPredicate = NSPredicate(format: "label == %@", "Saved on this device")
        expectation(for: savedPredicate, evaluatedWith: saved)
        waitForExpectations(timeout: 20)
        returnFromNotes()
        try notesRow("note-Suspension.md", swipingUp: true).tap()
        let suspendedSource = app.textViews["note-source"]
        XCTAssertTrue(suspendedSource.waitForExistence(timeout: 20))
        XCTAssertEqual(suspendedSource.value as? String, "")
        XCTAssertEqual(app.keyboards.count, 0)
        suspendedSource.tap()
        typeNativeKeyboardText("Suspended native body")
        XCUIDevice.shared.press(.home)
        app.activate()
        expectSource("Suspension.md", "Suspended native body", keyboardVisible: true)
        let suspensionSaved = app.staticTexts["note-save-status"]
        let suspensionSavedPredicate = NSPredicate(
            format: "label == %@",
            "Saved on this device"
        )
        expectation(for: suspensionSavedPredicate, evaluatedWith: suspensionSaved)
        waitForExpectations(timeout: 20)
        app.terminate()
        app.launch()
        openShellBrowser()
        try notesRow("note-Suspension.md", swipingUp: true).tap()
        expectSource("Suspension.md", "Suspended native body")
        capture("native-notes-edit-after-restart")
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

    private func launchOffline(_ mode: String = "offline") {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = mode
        app.launch()
    }

    @discardableResult
    private func expectSource(
        _ path: String, _ bytes: String, keyboardVisible: Bool = false
    ) -> XCUIElement {
        let source = app.textViews["note-source"]
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        XCTAssertEqual(source.label, path)
        XCTAssertEqual(source.value as? String, bytes)
        XCTAssertEqual(app.keyboards.count, keyboardVisible ? 1 : 0)
        return source
    }

    private func favouriteButton(_ label: String, enabled: Bool = true) -> XCUIElement {
        let favourite = app.buttons["note-favourite"]
        XCTAssertTrue(favourite.waitForExistence(timeout: 20))
        XCTAssertTrue(favourite.isHittable)
        XCTAssertEqual(favourite.label, label)
        XCTAssertEqual(favourite.isEnabled, enabled)
        return favourite
    }

    private func collection(_ id: String, contains path: String, expected: Bool) throws {
        let button = app.buttons[id]
        XCTAssertTrue(button.isHittable)
        button.tap()
        let table = app.tables["notes-library-list"]
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            table.exists || self.app.staticTexts["notes-empty"].exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 20), .completed)
        let row = "note-\(path)"
        if expected {
            let item = try notesRow(row, in: "notes-library-list", swipingUp: true)
            XCTAssertTrue(item.label.contains(path))
        } else {
            XCTAssertFalse(table.cells.containing(.button, identifier: row).firstMatch.exists)
        }
        returnFromNotes()
    }

    private func openNestedSource() throws {
        try notesRow("folder-Projects").tap()
        XCTAssertTrue(app.buttons["note-Projects/nested.md"].waitForExistence(timeout: 20))
        try notesRow("note-Projects/nested.md").tap()
        expectSource("Projects/nested.md", "Nested source fixture.\n")
    }

    func testNativeNotesOverlaysRestoreNestedSourceAndRowTarget() throws {
        app.launchEnvironment["HOLI_MOBILE_SHELL_OBSERVE_FOCUS"] = "1"
        launchOffline()
        openShellBrowser()
        try notesRow("folder-Projects").tap()
        XCTAssertTrue(app.buttons["note-Projects/nested.md"].waitForExistence(timeout: 20))
        let row = try notesRow("note-Projects/nested.md")
        let rowFrame = row.frame
        let rowLabel = row.label
        row.tap()
        let source = expectSource("Projects/nested.md", "Nested source fixture.\n")
        let sourceFrame = source.frame
        XCTAssertEqual(app.buttons["notes-settings"].label, "Settings")
        XCTAssertEqual(app.buttons["notes-vaults"].label, "Switch vault")
        XCTAssertFalse(app.buttons["BackButton"].label.isEmpty)
        XCTAssertTrue(app.buttons["note-favourite"].isEnabled)
        XCTAssertFalse(app.buttons["note-favourite"].label.isEmpty)
        try app.performAccessibilityAudit(for: [.hitRegion])

        showSettings()
        capture("settings-above-nested-source")
        overlayBack()
        XCTAssertEqual(expectSource("Projects/nested.md", "Nested source fixture.\n").frame, sourceFrame)
        showVaults()
        expectVaultStatus("fixture/shell", "main")
        overlayBack()
        XCTAssertEqual(expectSource("Projects/nested.md", "Nested source fixture.\n").frame, sourceFrame)
        returnFromNotes()
        let returned = try notesRow("note-Projects/nested.md")
        XCTAssertEqual(returned.label, rowLabel)
        XCTAssertEqual(returned.frame, rowFrame)
        XCTAssertTrue(app.tables["notes-folder-list"].frame.contains(returned.frame))
        capture("native-accessibility-row-return-target")
        returned.tap()
        expectSource("Projects/nested.md", "Nested source fixture.\n")
    }

    func testNativeNotesFailedSwitchPreservesSourceAndSuccessfulSwitchClearsHistory() throws {
        launchOffline("notes-checkout-unavailable-once")
        notesHome("fixture/shell")
        try openNestedSource()
        showVaults()
        let saved = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(saved.waitForExistence(timeout: 20))
        swipeUntilHittable(saved)
        saved.tap()
        XCTAssertTrue(app.staticTexts["vault-loading"].waitForExistence(timeout: 5))
        let cancel = app.buttons["vault-picker-close"]
        XCTAssertFalse(cancel.isEnabled)
        XCTAssertEqual(app.navigationBars.buttons.count, 0)
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["vault-loading"].exists)
        XCTAssertFalse(app.textViews["note-source"].exists)
        let error = app.staticTexts["vault-error"]
        XCTAssertTrue(error.waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["vault-retry"].isEnabled)
        expectVaultStatus("fixture/shell", "main")
        capture("failed-remembered-switch-keeps-current-vault")
        overlayBack()
        expectSource("Projects/nested.md", "Nested source fixture.\n")
        XCTAssertTrue(app.buttons["note-favourite"].isEnabled)
        returnFromNotes()
        try notesRow("note-Projects/nested.md").tap()
        expectSource("Projects/nested.md", "Nested source fixture.\n")
        openRememberedVault("fixture/vault")
        XCTAssertFalse(app.buttons["BackButton"].exists)
        XCTAssertEqual(app.navigationBars.buttons.count, 2)
        XCTAssertFalse(app.textViews["note-source"].exists)
        let identity = app.staticTexts["notes-vault-identity"]
        let swipeY = (identity.frame.midY - app.frame.minY) / app.frame.height
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: swipeY))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: swipeY))
        start.press(forDuration: 0.05, thenDragTo: end)
        notesHome("fixture/vault")
        capture("successful-switch-clears-native-notes-history")
        openRememberedVault("fixture/shell")
    }

    func testNativeNotesDelayedReadCannotPublishAfterSwitch() throws {
        launchOffline("notes-delayed-read")
        openShellBrowser()
        try notesRow("note-Note 02.md", swipingUp: true).tap()
        XCTAssertTrue(app.activityIndicators["notes-loading"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.textViews["note-source"].exists)
        capture("native-note-read-pending-before-switch")
        openRememberedVault("fixture/vault")
        XCTAssertFalse(app.activityIndicators["notes-loading"].exists)
        XCTAssertFalse(app.textViews["note-source"].exists)
        openRememberedVault("fixture/shell")
        try collection("notes-recents", contains: "Note 02.md", expected: false)
        capture("native-delayed-read-discarded-after-switch")
    }

    func testNativeNotesCollectionsPersistOfflineAndSeparateSamePathAcrossVaults() throws {
        launchOffline()
        openShellBrowser()
        let samePath = "selected.md"
        try notesRow("note-\(samePath)", swipingUp: true).tap()
        expectSource(samePath, "Shell copy of the selected note.\n")
        favouriteButton("Add favourite").tap()
        _ = favouriteButton("Remove favourite")
        app.terminate()
        launchOffline()
        notesHome("fixture/shell")
        try collection("notes-recents", contains: samePath, expected: true)
        try collection("notes-favourites", contains: samePath, expected: true)
        openRememberedVault("fixture/vault")
        try collection("notes-recents", contains: samePath, expected: false)
        try collection("notes-favourites", contains: samePath, expected: false)
        try notesRow("note-\(samePath)").tap()
        expectSource(samePath, "selected branch bytes\n")
        favouriteButton("Add favourite").tap()
        _ = favouriteButton("Remove favourite")
        capture("same-path-uses-other-vault-source-and-metadata")
        openRememberedVault("fixture/shell")
        app.buttons["notes-favourites"].tap()
        XCTAssertTrue(app.tables["notes-library-list"].waitForExistence(timeout: 20))
        try notesRow("note-\(samePath)", in: "notes-library-list").tap()
        expectSource(samePath, "Shell copy of the selected note.\n")
        favouriteButton("Remove favourite").tap()
        _ = favouriteButton("Add favourite")
        returnFromNotes()
        let removed = app.buttons["note-\(samePath)"]
        XCTAssertTrue(removed.waitForNonExistence(timeout: 20))
        returnFromNotes()
        try notesRow("note-Note 01.md", swipingUp: false).tap()
        expectSource("Note 01.md", "Public root fixture.\n")
        returnFromNotes()
        app.buttons["notes-recents"].tap()
        let recents = app.tables["notes-library-list"]
        XCTAssertTrue(recents.waitForExistence(timeout: 20))
        XCTAssertEqual(recents.cells.element(boundBy: 0).buttons.firstMatch.identifier, "note-Note 01.md")
        try notesRow("note-\(samePath)", in: "notes-library-list").tap()
        expectSource(samePath, "Shell copy of the selected note.\n")
        returnFromNotes()
        let first = XCTNSPredicateExpectation(predicate: NSPredicate(format: "identifier == %@", "note-\(samePath)"), object: recents.cells.element(boundBy: 0).buttons.firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [first], timeout: 20), .completed)
        app.terminate()
        launchOffline()
        notesHome("fixture/shell")
        try collection("notes-favourites", contains: samePath, expected: false)
        try collection("notes-recents", contains: samePath, expected: true)
        capture("unfavourite-and-recents-persist-offline")
        openRememberedVault("fixture/vault")
        try collection("notes-favourites", contains: samePath, expected: true)
        try collection("notes-recents", contains: samePath, expected: true)
        openRememberedVault("fixture/shell")
    }

    func testNativeNotesMetadataFaultsKeepSourceAndRetryPersists() throws {
        let scenarios = [
            ("notes-metadata-read-once", "Note 03.md", "Public note 03.\n", "loaded", "Favourite unavailable"),
            ("notes-metadata-write-once", "Note 04.md", "Public note 04.\n", "Recents", "Add favourite"),
            ("notes-favourite-write-once", "Note 05.md", "Public note 05.\n", "favourite", "Add favourite"),
        ]
        for (mode, path, bytes, failure, beforeRetry) in scenarios {
            launchOffline(mode)
            notesHome("fixture/shell")
            try notesRow("note-\(path)", swipingUp: true).tap()
            expectSource(path, bytes)
            let savingFavourite = mode == "notes-favourite-write-once"
            if savingFavourite { favouriteButton("Add favourite").tap() }
            let error = app.staticTexts["note-metadata-error"]
            XCTAssertTrue(error.waitForExistence(timeout: 20))
            XCTAssertTrue(error.label.localizedCaseInsensitiveContains(failure))
            XCTAssertFalse(app.staticTexts["notes-error"].exists)
            _ = favouriteButton(beforeRetry, enabled: mode != "notes-metadata-read-once")
            let retry = app.buttons["note-metadata-retry"]
            XCTAssertTrue(retry.isHittable)
            XCTAssertTrue(retry.label.localizedCaseInsensitiveContains(savingFavourite ? "saving favourite" : "note metadata"))
            capture("recoverable-\(mode)")
            retry.tap()
            XCTAssertTrue(error.waitForNonExistence(timeout: 20))
            expectSource(path, bytes)
            if !savingFavourite { favouriteButton("Add favourite").tap() }
            _ = favouriteButton("Remove favourite")
            app.terminate()
            launchOffline()
            notesHome("fixture/shell")
            try collection("notes-recents", contains: path, expected: true)
            try collection("notes-favourites", contains: path, expected: true)
            app.terminate()
        }
        launchOffline()
        notesHome("fixture/shell")
        capture("metadata-retries-survive-offline-relaunch")
    }

    func testNativeNotesDynamicTypePreservesReachableRowsAndControls() throws {
        launchOffline()
        openShellBrowser()
        try notesRow("folder-Projects").tap()
        XCTAssertTrue(app.buttons["note-Projects/nested.md"].waitForExistence(timeout: 20))
        let standardHeight = try notesRow("note-Projects/nested.md").frame.height
        app.terminate()
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityM"]
        launchOffline()
        notesHome("fixture/shell")
        try notesRow("folder-Projects").tap()
        XCTAssertTrue(app.buttons["note-Projects/nested.md"].waitForExistence(timeout: 20))
        let row = try notesRow("note-Projects/nested.md")
        XCTAssertGreaterThan(row.frame.height, standardHeight)
        XCTAssertTrue(app.tables["notes-folder-list"].frame.intersection(app.frame).contains(row.frame))
        row.tap()
        expectSource("Projects/nested.md", "Nested source fixture.\n")
        XCTAssertTrue(app.buttons["notes-settings"].isHittable)
        XCTAssertTrue(app.buttons["notes-vaults"].isHittable)
        XCTAssertTrue(app.buttons["note-favourite"].isHittable)
        capture("native-notes-accessibility-text-size")
        returnFromNotes()
        XCTAssertTrue(try notesRow("note-Projects/nested.md").isHittable)
    }

    func testNativeNotesSearchMatchesPathAndBodyAndRestoresContext() throws {
        launchOffline("notes-checkout-unavailable-once")
        openShellBrowser()
        try notesRow("folder-Projects").tap()
        let search = app.descendants(matching: .any)["notes-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 20))
        XCTAssertTrue(search.isHittable)
        XCTAssertFalse(search.label.isEmpty)
        XCTAssertGreaterThanOrEqual(search.frame.height + 0.001, 44)
        search.tap()
        search.typeText("Projects/nested")
        let results = app.tables["notes-search-list"]
        XCTAssertTrue(results.waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["notes-search-result-Projects/nested.md"].exists)
        XCTAssertFalse(app.buttons["notes-search-result-Searchable.md"].exists)
        capture("native-notes-search-path-results")
        app.buttons["notes-search-clear"].tap()
        search.tap()
        search.typeText("PathOnly")
        XCTAssertTrue(app.buttons["notes-search-result-PathOnly.md"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["notes-search-result-Searchable.md"].exists)
        app.buttons["notes-search-clear"].tap()
        search.tap()
        search.typeText("needle body")
        let searchable = app.buttons["notes-search-result-Searchable.md"]
        XCTAssertTrue(searchable.waitForExistence(timeout: 20))
        XCTAssertTrue(searchable.label.contains("Searchable.md"))
        XCTAssertFalse(app.buttons["notes-search-result-.secrets.md"].exists)
        XCTAssertFalse(app.buttons["notes-search-result-USER.local.md"].exists)
        XCTAssertFalse(app.buttons["notes-search-result-node_modules/Ignored.md"].exists)
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion])
        capture("native-notes-search-body-results")
        search.typeText("\n")
        XCTAssertEqual(app.keyboards.count, 0)
        let finalMatchId = "notes-search-result-SearchPages/Match 28.md"
        let finalMatch = try notesRow(finalMatchId, in: "notes-search-list", swipingUp: true)
        XCTAssertTrue(finalMatch.isHittable)
        let rowFrame = finalMatch.frame
        finalMatch.tap()
        expectSource("SearchPages/Match 28.md", "needle body scrolling match 28.\n")
        returnFromNotes()
        XCTAssertEqual(search.value as? String, "needle body")
        let restored = app.buttons[finalMatchId]
        XCTAssertTrue(restored.exists)
        XCTAssertEqual(restored.frame, rowFrame)
        showVaults()
        let unavailable = app.buttons["vault-open-fixture-vault"]
        XCTAssertTrue(unavailable.waitForExistence(timeout: 20))
        swipeUntilHittable(unavailable)
        unavailable.tap()
        XCTAssertTrue(app.staticTexts["vault-error"].waitForExistence(timeout: 20))
        capture("native-notes-search-failed-switch-preserves-context")
        overlayBack()
        XCTAssertEqual(search.value as? String, "needle body")
        XCTAssertTrue(app.buttons[finalMatchId].exists)
        let clear = app.buttons["notes-search-clear"]
        XCTAssertTrue(clear.isHittable)
        XCTAssertFalse(clear.label.isEmpty)
        XCTAssertGreaterThanOrEqual(clear.frame.height + 0.001, 44)
        clear.tap()
        XCTAssertTrue(app.tables["notes-folder-list"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["note-Projects/nested.md"].exists)
        capture("native-notes-search-context-restored")
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion])
    }

    func testNativeNotesSearchNavigationRetryPreservesContext() throws {
        launchOffline("notes-search-navigation-error-once")
        openShellBrowser()
        let search = app.descendants(matching: .any)["notes-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 20))
        search.tap()
        search.typeText("Searchable.md")
        let result = app.buttons["notes-search-result-Searchable.md"]
        XCTAssertTrue(result.waitForExistence(timeout: 20))
        result.tap()
        XCTAssertTrue(app.staticTexts["notes-navigation-error"].waitForExistence(timeout: 20))
        let retry = app.buttons["notes-navigation-retry"]
        XCTAssertTrue(retry.isEnabled)
        XCTAssertTrue(retry.isHittable)
        XCTAssertEqual(search.value as? String, "Searchable.md")
        XCTAssertTrue(result.exists)
        capture("native-notes-search-navigation-retry")
        retry.tap()
        expectSource("Searchable.md", "needle body fixture for literal search.\n")
        returnFromNotes()
        XCTAssertEqual(search.value as? String, "Searchable.md")
        XCTAssertTrue(result.isHittable)
        XCTAssertEqual(app.keyboards.count, 0)
        capture("native-notes-search-navigation-recovered")
    }

    func testNativeNotesSearchDynamicTypeKeepsResultsReachable() throws {
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        launchOffline()
        openShellBrowser()
        let search = app.descendants(matching: .any)["notes-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 20))
        search.tap()
        search.typeText("needle body")
        let result = app.buttons["notes-search-result-Searchable.md"]
        XCTAssertTrue(result.waitForExistence(timeout: 20))
        XCTAssertTrue(result.isEnabled)
        XCTAssertTrue(result.isHittable)
        XCTAssertGreaterThanOrEqual(result.frame.height + 0.001, 44)
        let clear = app.buttons["notes-search-clear"]
        XCTAssertTrue(clear.isEnabled)
        XCTAssertTrue(clear.isHittable)
        XCTAssertGreaterThanOrEqual(clear.frame.height + 0.001, 44)
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion])
    }

    func testNativeNotesSearchRetryAndDelayedCompletionDrain() throws {
        launchOffline("notes-search-enumeration-error-once")
        openShellBrowser()
        let search = app.descendants(matching: .any)["notes-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 20))
        search.tap()
        search.typeText("needle body")
        let retry = app.buttons["notes-search-retry"]
        XCTAssertTrue(retry.waitForExistence(timeout: 20))
        XCTAssertTrue(retry.isEnabled)
        XCTAssertEqual(retry.label, "Retry search")
        XCTAssertTrue(retry.isHittable)
        XCTAssertGreaterThanOrEqual(retry.frame.height + 0.001, 44)
        capture("native-notes-search-enumeration-error")
        retry.tap()
        XCTAssertTrue(app.buttons["notes-search-result-Searchable.md"].waitForExistence(timeout: 20))
        app.buttons["notes-search-clear"].tap()
        app.terminate()

        launchOffline("notes-search-read-error-once")
        openShellBrowser()
        let partialSearch = app.descendants(matching: .any)["notes-search"]
        partialSearch.tap()
        partialSearch.typeText("Searchable.md")
        XCTAssertTrue(app.staticTexts["notes-search-incomplete"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["notes-search-result-Searchable.md"].exists)
        let incompleteRetry = app.buttons["notes-search-retry"]
        XCTAssertTrue(incompleteRetry.isEnabled)
        XCTAssertEqual(incompleteRetry.label, "Retry search")
        XCTAssertTrue(incompleteRetry.isHittable)
        XCTAssertGreaterThanOrEqual(incompleteRetry.frame.height + 0.001, 44)
        capture("native-notes-search-incomplete")
        app.buttons["notes-search-retry"].tap()
        XCTAssertTrue(app.staticTexts["notes-search-incomplete"].waitForNonExistence(timeout: 20))
        app.buttons["notes-search-clear"].tap()
        partialSearch.tap()
        partialSearch.typeText("no such note")
        XCTAssertTrue(app.staticTexts["notes-search-empty"].waitForExistence(timeout: 20))
        capture("native-notes-search-complete-empty")
        app.buttons["notes-search-clear"].tap()
        partialSearch.tap()
        partialSearch.typeText("hidden-sentinel-8f31")
        XCTAssertTrue(app.staticTexts["notes-search-empty"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["notes-search-result-.secrets.md"].exists)
        XCTAssertFalse(app.buttons["notes-search-result-USER.local.md"].exists)
        XCTAssertFalse(app.buttons["notes-search-result-.env"].exists)
        XCTAssertFalse(app.buttons["notes-search-result-node_modules/Ignored.md"].exists)
        app.terminate()

        launchOffline("notes-search-delayed-read")
        openShellBrowser()
        let delayedSearch = app.descendants(matching: .any)["notes-search"]
        delayedSearch.tap()
        delayedSearch.typeText("needle body")
        XCTAssertTrue(app.activityIndicators["notes-search-loading"].waitForExistence(timeout: 20))
        capture("native-notes-search-real-read-pending")
        app.buttons["notes-search-clear"].tap()
        delayedSearch.tap()
        delayedSearch.typeText("Searchable.md")
        XCTAssertTrue(app.buttons["notes-search-result-Searchable.md"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["notes-search-result-SearchPages/Match 28.md"].exists)
        capture("native-notes-search-superseding-query")
        app.buttons["notes-search-clear"].tap()
        openRememberedVault("fixture/vault")
        XCTAssertFalse(app.tables["notes-search-list"].exists)
        openRememberedVault("fixture/shell")
        XCTAssertFalse(app.tables["notes-search-list"].exists)
        XCTAssertEqual(app.keyboards.count, 0)
        capture("native-notes-search-drained-after-clear-and-switch")
    }

    private func openLocation(_ title: String? = nil) {
        let open = app.buttons["note-location"]
        XCTAssertTrue(open.waitForExistence(timeout: 20))
        open.tap()
        let field = app.textFields["note-location-title"]
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        XCTAssertEqual(app.keyboards.count, 0)
        if let title {
            field.tap()
            if field.value as? String != title {
                field.tap(withNumberOfTaps: 3, numberOfTouches: 1)
                field.typeText(title)
            }
            XCTAssertEqual(field.value as? String, title)
            field.typeText("\n")
        }
    }

    private func saveLocation(_ folder: String? = nil) {
        if let folder {
            let choice = app.buttons["note-location-folder-\(folder)"]
            swipeUntilHittable(choice)
            choice.tap()
        }
        let save = app.buttons["note-location-save"]
        swipeUntilHittable(save)
        XCTAssertTrue(save.isEnabled)
        save.tap()
    }

    func testNativeNoteRelocationCreationRenameNestedAndRoot() throws {
        launchOffline()
        openShellBrowser()
        app.buttons["notes-new-note"].tap()
        let field = app.textFields["notes-new-note-name"]
        XCTAssertTrue(field.waitForExistence(timeout: 20))
        field.tap()
        field.typeText("Relocation created")
        app.buttons["notes-new-note-create"].tap()
        let source = expectSource("Relocation created.md", "")
        source.tap()
        typeNativeKeyboardText("relocation created body")
        showSettings()
        overlayBack()
        openLocation("Relocation renamed")
        saveLocation()
        expectSource("Relocation renamed.md", "relocation created body")
        openLocation()
        saveLocation("Projects/Archive")
        expectSource("Projects/Archive/Relocation renamed.md", "relocation created body")
        openLocation()
        saveLocation("root")
        expectSource("Relocation renamed.md", "relocation created body")
        returnFromNotes()
        XCTAssertTrue(try notesRow("note-Relocation renamed.md", swipingUp: true).exists)
        XCTAssertFalse(app.buttons["note-Relocation created.md"].exists)
        capture("native-relocation-created-renamed-nested-root")
    }

    func testNativeNoteRelocationLinksSearchAndBackContext() throws {
        guard #available(iOS 27.0, *) else {
            XCTFail("Authentic VoiceOver focus testing requires iOS 27 or later")
            return
        }
        let voiceOver = XCUIDevice.shared.voiceOverService
        let initiallyEnabled = voiceOver.isEnabled
        addTeardownBlock {
            if initiallyEnabled && !voiceOver.isEnabled { try voiceOver.enable() }
            if !initiallyEnabled && voiceOver.isEnabled { try voiceOver.disable() }
        }
        if voiceOver.isEnabled { try voiceOver.disable() }
        func returnWithVoiceOver(_ control: XCUIElement, to target: XCUIElement) throws {
            try voiceOver.enable()
            defer { XCTAssertNoThrow(try voiceOver.disable()) }
            XCTAssertTrue(voiceOver.isEnabled)
            XCTAssertTrue(control.waitForExistence(timeout: 20))
            XCTAssertTrue(control.isHittable)
            control.tap()
            control.doubleTap()
            let visible = XCTNSPredicateExpectation(
                predicate: NSPredicate(format: "exists == true AND hittable == true"),
                object: target
            )
            XCTAssertEqual(XCTWaiter.wait(for: [visible], timeout: 20), .completed)
        }
        app.launchEnvironment["HOLI_MOBILE_SHELL_OBSERVE_FOCUS"] = "1"
        launchOffline("notes-move-focus")
        openShellBrowser()
        let search = app.descendants(matching: .any)["notes-search"]
        search.tap()
        search.typeText("relocation needle\n")
        let identifier = "notes-search-result-Relocate.md"
        let originalResult = try notesRow(identifier, in: "notes-search-list", swipingUp: true)
        let originalFrame = originalResult.frame
        let listFrame = app.tables["notes-search-list"].frame
        originalResult.tap()
        expectSource("Relocate.md", "relocation needle [asset](Assets/image.png)\n[self](Relocate.md)\n")
        openLocation()
        try returnWithVoiceOver(app.buttons["note-location-cancel"], to: app.buttons["note-location"])
        XCTAssertTrue(app.buttons["note-location"].waitForExistence(timeout: 20))
        openLocation("Relocated")
        saveLocation()
        expectSource("Relocated.md", "relocation needle [asset](Assets/image.png)\n[self](Relocated.md)\n")
        try returnWithVoiceOver(app.buttons["BackButton"], to: app.buttons["notes-search-result-Relocated.md"])
        XCTAssertEqual(search.value as? String, "relocation needle")
        let renamed = app.buttons["notes-search-result-Relocated.md"]
        XCTAssertTrue(renamed.waitForExistence(timeout: 20))
        XCTAssertEqual(app.tables["notes-search-list"].frame, listFrame)
        XCTAssertEqual(renamed.frame, originalFrame)
        XCTAssertFalse(app.buttons[identifier].exists)
        renamed.tap()
        openLocation()
        saveLocation("Projects/Archive")
        expectSource("Projects/Archive/Relocated.md", "relocation needle [asset](../../Assets/image.png)\n[self](Relocated.md)\n")
        try returnWithVoiceOver(app.buttons["BackButton"], to: app.buttons["notes-search-result-Projects/Archive/Relocated.md"])
        XCTAssertEqual(search.value as? String, "relocation needle")
        XCTAssertTrue(app.buttons["notes-search-result-Projects/Archive/Relocated.md"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["notes-search-result-Relocated.md"].exists)
        app.buttons["notes-search-clear"].tap()
        try notesRow("note-Focus rename.md", swipingUp: false).tap()
        openLocation("Z focus renamed")
        saveLocation()
        expectSource("Z focus renamed.md", "Focus body.\n")
        try returnWithVoiceOver(app.buttons["BackButton"], to: app.buttons["note-Z focus renamed.md"])
        XCTAssertTrue(app.buttons["note-Z focus renamed.md"].waitForExistence(timeout: 20))
        try notesRow("note-Move away.md", swipingUp: false).tap()
        openLocation()
        saveLocation("Projects/Archive")
        expectSource("Projects/Archive/Move away.md", "Move-away body.\n")
        try returnWithVoiceOver(app.buttons["BackButton"], to: app.buttons["notes-refresh"])
        XCTAssertFalse(app.buttons["note-Move away.md"].exists)
        capture("native-relocation-search-preserved-and-move-away")
    }

    func testNativeNoteRelocationRefusalsRetainFormAndDraft() throws {
        launchOffline("notes-move-refusal-once")
        openShellBrowser()
        try notesRow("note-Refused.md", swipingUp: true).tap()
        let retained = expectSource("Refused.md", "Refused body.\n")
        retained.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.9)).tap()
        typeNativeKeyboardText("retained")
        openLocation("Note 01")
        XCTAssertEqual(app.textFields.count, 1)
        XCTAssertFalse(app.buttons["note-location-folder-node_modules"].exists)
        XCTAssertFalse(app.buttons["note-location-folder-.holi"].exists)
        saveLocation()
        XCTAssertTrue(app.staticTexts["note-location-error"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.textFields["note-location-title"].value as? String, "Note 01")
        app.buttons["note-location-cancel"].tap()
        expectSource("Refused.md", "Refused body.\nretained")
        openLocation("Refused renamed")
        saveLocation()
        XCTAssertTrue(app.staticTexts["note-location-error"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.textFields["note-location-title"].value as? String, "Refused renamed")
        XCTAssertTrue(app.staticTexts["note-location-selected"].label.contains("Vault root"))
        capture("native-relocation-publication-refusal-retains-form")
        app.buttons["note-location-cancel"].tap()
        expectSource("Refused.md", "Refused body.\nretained")
        app.terminate()
        launchOffline("notes-move-stale-once")
        openShellBrowser()
        try notesRow("note-Stale move.md", swipingUp: true).tap()
        let stale = expectSource("Stale move.md", "Original stale body.\n")
        stale.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.9)).tap()
        typeNativeKeyboardText("stale retained")
        openLocation("Stale renamed")
        saveLocation()
        XCTAssertTrue(app.staticTexts["note-location-error"].waitForExistence(timeout: 20))
        XCTAssertEqual(app.textFields["note-location-title"].value as? String, "Stale renamed")
        app.buttons["note-location-cancel"].tap()
        expectSource("Stale move.md", "Original stale body.\nstale retained")
        capture("native-relocation-stale-retains-draft")
    }

    func testNativeNoteRelocationMetadataOnlyRecoveryAndRestart() throws {
        launchOffline("notes-move-metadata-once")
        openShellBrowser()
        try notesRow("note-Metadata move.md", swipingUp: true).tap()
        expectSource("Metadata move.md", "Metadata body.\n")
        favouriteButton("Add favourite").tap()
        openLocation("Metadata moved")
        saveLocation()
        XCTAssertTrue(app.staticTexts["note-location-success"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["note-location-metadata-error"].exists)
        XCTAssertFalse(app.buttons["note-location-save"].exists)
        showSettings()
        overlayBack()
        app.buttons["note-location-retry"].tap()
        XCTAssertTrue(app.staticTexts["note-location-metadata-error"].waitForNonExistence(timeout: 20))
        app.buttons["note-location-open"].tap()
        expectSource("Metadata moved.md", "Metadata body.\n")
        favouriteButton("Remove favourite").tap()
        returnFromNotes()
        try collection("notes-favourites", contains: "Metadata moved.md", expected: false)
        try notesRow("note-Metadata moved.md", swipingUp: true).tap()
        expectSource("Metadata moved.md", "Metadata body.\n")
        favouriteButton("Add favourite").tap()
        XCUIDevice.shared.press(.home)
        app.activate()
        app.terminate()
        launchOffline()
        openShellBrowser()
        try collection("notes-recents", contains: "Metadata moved.md", expected: true)
        try collection("notes-favourites", contains: "Metadata moved.md", expected: true)
        try collection("notes-recents", contains: "Metadata move.md", expected: false)
        try collection("notes-favourites", contains: "Metadata move.md", expected: false)
        capture("native-relocation-metadata-only-recovery-persisted")
    }

    func testNativeNoteRelocationPendingRecoveryProtectsFavouriteAcrossRestart() throws {
        launchOffline("notes-move-metadata-pending-once")
        openShellBrowser()
        try notesRow("note-Pending metadata move.md", swipingUp: true).tap()
        expectSource("Pending metadata move.md", "Metadata body.\n")
        favouriteButton("Add favourite").tap()
        openLocation("Metadata pending")
        saveLocation()
        XCTAssertTrue(app.staticTexts["note-location-metadata-error"].waitForExistence(timeout: 20))
        app.buttons["note-location-open"].tap()
        let source = expectSource("Metadata pending.md", "Metadata body.\n")
        _ = favouriteButton("Add favourite", enabled: false)
        XCTAssertFalse(app.buttons["note-location"].isEnabled)
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.9)).tap()
        typeNativeKeyboardText("Edited while recovery is pending")
        let saved = app.staticTexts["note-save-status"]
        let savedPredicate = NSPredicate(format: "label == %@", "Saved on this device")
        expectation(for: savedPredicate, evaluatedWith: saved)
        waitForExpectations(timeout: 20)
        XCTAssertTrue(app.buttons["note-move-retry"].exists)
        XCTAssertFalse(app.buttons["note-favourite"].isEnabled)
        app.terminate()
        launchOffline()
        openShellBrowser()
        try notesRow("note-Metadata pending.md", swipingUp: true).tap()
        expectSource("Metadata pending.md", "Metadata body.\nEdited while recovery is pending")
        _ = favouriteButton("Add favourite", enabled: false)
        XCTAssertFalse(app.buttons["note-location"].isEnabled)
        app.buttons["note-move-retry"].tap()
        let favourite = app.buttons["note-favourite"]
        let recovered = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@ AND enabled == true", "Remove favourite"),
            object: favourite
        )
        XCTAssertEqual(XCTWaiter.wait(for: [recovered], timeout: 20), .completed)
        XCTAssertFalse(app.buttons["note-move-retry"].exists)
        XCTAssertTrue(app.buttons["note-location"].isEnabled)
        favourite.tap()
        _ = favouriteButton("Add favourite")
        app.terminate()
        launchOffline()
        openShellBrowser()
        try collection("notes-favourites", contains: "Metadata pending.md", expected: false)
        try collection("notes-favourites", contains: "Pending metadata move.md", expected: false)
        capture("native-relocation-pending-recovery-preserves-favourite-intent")
    }

    func testNativeNoteRelocationCompletionCoveredBySettingsAndSwitch() throws {
        launchOffline("notes-move-completion-overlay")
        openShellBrowser()
        try notesRow("note-Overlay move.md", swipingUp: true).tap()
        openLocation("Overlay moved")
        saveLocation()
        let save = app.buttons["note-location-save"]
        let cancel = app.buttons["note-location-cancel"]
        let disabled = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "enabled == false"),
            object: save
        )
        XCTAssertEqual(XCTWaiter.wait(for: [disabled], timeout: 20), .completed)
        XCTAssertFalse(cancel.isEnabled)
        showSettings()
        overlayBack()
        XCTAssertTrue(app.staticTexts["note-location-success"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["note-location-save"].exists)
        app.buttons["note-location-open"].tap()
        expectSource("Overlay moved.md", "Overlay body.\n")
        app.terminate()
        launchOffline("notes-checkout-unavailable-once")
        openShellBrowser()
        try notesRow("note-Overlay moved.md", swipingUp: true).tap()
        showVaults()
        let unavailable = app.buttons["vault-open-fixture-vault"]
        swipeUntilHittable(unavailable)
        unavailable.tap()
        XCTAssertTrue(app.staticTexts["vault-error"].waitForExistence(timeout: 20))
        overlayBack()
        expectSource("Overlay moved.md", "Overlay body.\n")
        openRememberedVault("fixture/vault")
        openRememberedVault("fixture/shell")
        try notesRow("note-Overlay moved.md", swipingUp: true).tap()
        expectSource("Overlay moved.md", "Overlay body.\n")
        capture("native-relocation-durable-through-overlays-and-switch")
    }

    func testNativeNoteRelocationNavigationFailureAcknowledgesDurableResult() throws {
        launchOffline("notes-move-navigation-error-once")
        openShellBrowser()
        try notesRow("note-Navigation move.md", swipingUp: true).tap()
        openLocation("Navigation moved")
        saveLocation()
        XCTAssertTrue(app.staticTexts["notes-navigation-error"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["note-location-success"].exists)
        XCTAssertFalse(app.buttons["note-location-save"].exists)
        capture("native-relocation-navigation-failure-retains-durable-acknowledgment")
        app.buttons["notes-navigation-retry"].tap()
        expectSource("Navigation moved.md", "Navigation body.\n")
        returnFromNotes()
        XCTAssertFalse(app.buttons["note-Navigation move.md"].exists)
        XCTAssertTrue(try notesRow("note-Navigation moved.md", swipingUp: true).exists)
    }

    func testNativeNoteRelocationLargestTypeLandscapeKeyboard() throws {
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        launchOffline()
        openShellBrowser()
        try notesRow("note-Refused.md", swipingUp: true).tap()
        openLocation("../invalid")
        defer { XCUIDevice.shared.orientation = .portrait }
        XCUIDevice.shared.orientation = .landscapeLeft
        let field = app.textFields["note-location-title"]
        swipeUntilHittable(field, swipingUp: false)
        field.tap()
        let scroll = app.scrollViews.firstMatch
        let save = app.buttons["note-location-save"]
        for _ in 0..<12 { if save.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(save.isHittable)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        save.tap()
        let error = app.staticTexts["note-location-error"]
        XCTAssertTrue(error.waitForExistence(timeout: 20))
        for _ in 0..<12 { if error.isHittable { break }; scroll.swipeUp() }
        XCTAssertTrue(error.isHittable)
        XCTAssertEqual(field.value as? String, "../invalid")
        let cancel = app.buttons["note-location-cancel"]
        for _ in 0..<12 { if cancel.isHittable { break }; scroll.swipeDown() }
        XCTAssertTrue(cancel.isHittable)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        capture("native-relocation-largest-type-landscape-error-and-actions")
        cancel.tap()
        XCUIDevice.shared.orientation = .portrait
    }

    private func openRetainedConflict(_ change: String? = nil) {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "picker"
        if let change { app.launchEnvironment[change] = "1" }
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        notesHome("fixture/vault")
        showSettings()
        if change != nil {
            let sync = app.buttons["vault-sync-start"]
            swipeUntilHittable(sync)
            sync.tap()
            let status = app.staticTexts["vault-sync-status"]
            let held = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS[c] %@", "conflict"), object: status)
            XCTAssertEqual(XCTWaiter.wait(for: [held], timeout: 60), .completed, status.label)
        }
        enterInspection()
    }

    private func enterInspection() {
        let conflict = app.buttons["vault-conflict-open"]
        XCTAssertTrue(conflict.waitForExistence(timeout: 60))
        swipeUntilHittable(conflict, swipingUp: false)
        conflict.tap()
        XCTAssertTrue(app.buttons["merge-path-0"].waitForExistence(timeout: 30))
    }

    private func inspectRetainedSides(base: String = "Base text") {
        for (identifier, text) in [
            ("merge-side-base", base),
            ("merge-side-ours", "Local text"),
            ("merge-side-theirs", "Incoming text"),
            ("merge-side-result", "Local text"),
        ] {
            let side = app.buttons[identifier]
            XCTAssertTrue(side.waitForExistence(timeout: 20))
            swipeUntilHittable(side)
            side.tap()
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.waitForExistence(timeout: 20))
            XCTAssertFalse(app.keyboards.firstMatch.exists)
        }
        XCTAssertTrue(app.staticTexts["merge-selected-path"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["merge-selected-path"].label.contains("selected.md"))
    }

    func testRetainedAbort() throws {
        openRetainedConflict("HOLI_RETAINED_UNRELATED")
        overlayBack()
        XCTAssertTrue(app.staticTexts["github-status"].waitForExistence(timeout: 20))
        overlayBack()
        notesHome("fixture/vault")
        try notesRow("note-sibling.md").tap()
        let source = expectSource("sibling.md", "Local sibling")
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.96)).tap()
        typeNativeKeyboardText("1")
        let kept = app.staticTexts["note-save-status"]
        let protected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "Review the merge"), object: kept)
        XCTAssertEqual(XCTWaiter.wait(for: [protected], timeout: 20), .completed)
        XCTAssertEqual(source.value as? String, "Local sibling1")
        capture("retained-ordinary-draft-protects-abort")
        app.keyboards.firstMatch.keys["delete"].tap()
        XCTAssertEqual(source.value as? String, "Local sibling")
        app.buttons["BackButton"].tap()
        notesHome("fixture/vault")
        showSettings()
        enterInspection()
        let added = app.buttons.matching(NSPredicate(format: "label == %@", "selected.md")).firstMatch
        let sibling = app.buttons.matching(NSPredicate(format: "label == %@", "sibling.md")).firstMatch
        XCTAssertTrue(added.waitForExistence(timeout: 20))
        added.tap()
        inspectRetainedSides(base: "This source is absent.")
        XCTAssertTrue(sibling.waitForExistence(timeout: 20))
        sibling.tap()
        XCTAssertTrue(app.staticTexts["merge-selected-path"].label.contains("sibling.md"))
        app.buttons["merge-edit"].tap()
        let refusal = app.staticTexts["merge-error"]
        XCTAssertTrue(refusal.waitForExistence(timeout: 20))
        XCTAssertTrue(refusal.label.contains("selected.md"))
        XCTAssertFalse(app.textViews["merge-source"].exists)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        capture("retained-mixed-conflict-protects-abort")
        let abort = app.buttons["merge-abort"]
        XCTAssertTrue(abort.waitForExistence(timeout: 20))
        swipeUntilHittable(abort)
        abort.tap()
        let confirm = app.buttons["merge-abort-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 20))
        swipeUntilHittable(confirm)
        confirm.tap()
        XCTAssertTrue(app.staticTexts["merge-outcome"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.staticTexts["merge-error"].exists)
        capture("retained-merge-abort-preserves-unrelated-work")
    }

    private func verifyInventory() {
        let inventory = app.staticTexts["merge-exact-review"]
        XCTAssertTrue(inventory.waitForExistence(timeout: 20))
        for path in ["selected.md", "main.md", "run.sh", "assets/binary.bin", "100755", "100644", "Omitted contributions: none"] {
            XCTAssertTrue(inventory.label.contains(path), inventory.label)
        }
    }

    func testRetainedSave() {
        openRetainedConflict("HOLI_RETAINED_CHANGE")
        inspectRetainedSides()
        let edit = app.buttons["merge-edit"]
        XCTAssertTrue(edit.waitForExistence(timeout: 20))
        swipeUntilHittable(edit)
        edit.tap()
        let source = app.textViews["merge-source"]
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        XCTAssertTrue((source.value as? String)?.contains("Local text") == true)
        source.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.9)).tap()
        typeNativeKeyboardText("123")
        let save = app.buttons["merge-save"]
        XCTAssertTrue(save.waitForExistence(timeout: 20))
        swipeUntilHittable(save)
        save.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(source.waitForExistence(timeout: 20))
        XCTAssertTrue((source.value as? String)?.contains("Local text123") == true)
        app.terminate()
        app.launch()
        notesHome("fixture/vault")
        showSettings()
        enterInspection()
        app.buttons["merge-edit"].tap()
        XCTAssertTrue(app.textViews["merge-source"].waitForExistence(timeout: 20))
        XCTAssertTrue((app.textViews["merge-source"].value as? String)?.contains("Local text123") == true)
        XCTAssertFalse(app.buttons["merge-acknowledge"].exists)
        let abort = app.buttons["merge-abort"]
        XCTAssertTrue(abort.waitForExistence(timeout: 20))
        swipeUntilHittable(abort)
        abort.tap()
        let confirm = app.buttons["merge-abort-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 20))
        swipeUntilHittable(confirm)
        confirm.tap()
        XCTAssertTrue(app.staticTexts["merge-error"].waitForExistence(timeout: 20))
        let review = app.buttons["merge-review"]
        swipeUntilHittable(review)
        review.tap()
        verifyInventory()
        let acknowledge = app.buttons["merge-acknowledge"]
        XCTAssertTrue(acknowledge.waitForExistence(timeout: 20))
        swipeUntilHittable(acknowledge)
        acknowledge.tap()
        let complete = app.buttons["merge-complete"]
        XCTAssertTrue(complete.waitForExistence(timeout: 20))
        swipeUntilHittable(complete)
        complete.tap()
        XCTAssertTrue(app.staticTexts["merge-error"].waitForExistence(timeout: 30))
        XCTAssertFalse(app.staticTexts["merge-outcome"].exists)
        XCTAssertFalse(app.buttons["merge-complete"].exists)
        capture("retained-merge-changed-result-refusal")
    }

    func testRetainedComplete() {
        app.launchEnvironment["HOLI_RETAINED_DELAY"] = "1"
        openRetainedConflict()
        app.launchEnvironment.removeValue(forKey: "HOLI_RETAINED_DELAY")
        app.buttons["merge-side-theirs"].tap()
        overlayBack()
        overlayBack()
        openRememberedVault("fixture/shell")
        notesHome("fixture/shell")
        openRememberedVault("fixture/vault")
        notesHome("fixture/vault")
        showSettings()
        enterInspection()
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label == %@", "Incoming text")).firstMatch.exists)
        app.buttons["merge-side-result"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == %@", "Local text123")).firstMatch.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["merge-complete"].exists)
        overlayBack()
        enterInspection()
        let review = app.buttons["merge-review"]
        XCTAssertTrue(review.waitForExistence(timeout: 20))
        swipeUntilHittable(review)
        review.tap()
        XCTAssertTrue(app.staticTexts["merge-source-display"].waitForExistence(timeout: 20))
        verifyInventory()
        let acknowledge = app.buttons["merge-acknowledge"]
        XCTAssertTrue(acknowledge.waitForExistence(timeout: 20))
        swipeUntilHittable(acknowledge)
        acknowledge.tap()
        let complete = app.buttons["merge-complete"]
        XCTAssertTrue(complete.waitForExistence(timeout: 20))
        app.terminate()
        app.launch()
        notesHome("fixture/vault")
        showSettings()
        enterInspection()
        XCTAssertFalse(complete.exists)
        XCTAssertFalse(acknowledge.exists)
        swipeUntilHittable(review)
        review.tap()
        verifyInventory()
        swipeUntilHittable(acknowledge)
        acknowledge.tap()
        XCTAssertTrue(complete.waitForExistence(timeout: 20))
        swipeUntilHittable(complete)
        complete.tap()
        XCTAssertTrue(app.staticTexts["merge-outcome"].waitForExistence(timeout: 30))
        capture("retained-merge-explicit-completion")
        app.terminate()
        app.launch()
        notesHome("fixture/vault")
        showSettings()
        XCTAssertFalse(app.buttons["vault-conflict-open"].exists)
    }

    func testOfflineVaultStatusRemainsVisible() {
        app.launchEnvironment["HOLI_MOBILE_SHELL_FIXTURE_RESPONSE"] = "offline"
        app.launch()
        XCTAssertTrue(app.otherElements["shell-root"].waitForExistence(timeout: 30))
        notesHome("fixture/shell")
        verifyRememberedStatus("fixture/shell", "main")
        capture("offline-saved-checkout-reopened")
    }
}
