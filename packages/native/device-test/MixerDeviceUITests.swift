import UIKit
import XCTest

final class MixerDeviceUITests: XCTestCase {
  func testBoundFieldAndAction() {
    let app = XCUIApplication()
    start(app)
    let field = app.textFields["Name"]
    XCTAssertTrue(field.waitForExistence(timeout: 30), "Accessible name field should appear")
    XCTAssertEqual(field.value as? String, "Ada")
    XCTAssertTrue(app.staticTexts["Device heading"].exists)
    XCTAssertTrue(app.staticTexts["First item"].exists)
    XCTAssertTrue(app.staticTexts["Second item"].exists)
    let update = app.buttons["Update data"]
    XCTAssertTrue(update.waitForExistence(timeout: 10))
    update.tap()
    let mirror = app.textFields["Name copy"]
    XCTAssertTrue(mirror.waitForExistence(timeout: 10))
    XCTAssertEqual(field.value as? String, "Lin")
    XCTAssertEqual(mirror.value as? String, "Lin")
    XCTAssertTrue(app.staticTexts["Lin"].exists)
    let reject = app.buttons["Reject invalid"]
    XCTAssertTrue(reject.waitForExistence(timeout: 10))
    reject.tap()
    XCTAssertTrue(app.staticTexts["Rejected safely"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.staticTexts["Device heading"].exists)
    XCTAssertFalse(app.staticTexts["Wrong heading"].exists)
    XCTAssertEqual(field.value as? String, "Lin")
    field.tap()
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3) + "Grace")
    XCTAssertEqual(field.value as? String, "Grace")
    XCTAssertEqual(mirror.value as? String, "Grace")
    XCTAssertTrue(app.staticTexts["Grace"].exists)
    mirror.tap()
    mirror.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5) + "Ada")
    XCTAssertEqual(field.value as? String, "Ada")
    XCTAssertTrue(app.staticTexts["Ada"].exists)
    mirror.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3) + "Grace")
    XCTAssertEqual(field.value as? String, "Grace")
    let save = app.buttons["Save"]
    XCTAssertTrue(save.waitForExistence(timeout: 10))
    XCTAssertTrue(save.isEnabled)
    save.tap()
    XCTAssertTrue(app.staticTexts["Saved Grace"].waitForExistence(timeout: 10))
    XCTAssertFalse(save.isEnabled)
    let advance = app.buttons["Advance surface"]
    XCTAssertTrue(advance.waitForExistence(timeout: 10))
    advance.tap()
    XCTAssertTrue(app.staticTexts["Secondary Ada"].waitForExistence(timeout: 10))
    XCTAssertEqual(field.value as? String, "Grace")
    advance.tap()
    XCTAssertTrue(app.staticTexts["Secondary Ada"].waitForNonExistence(timeout: 10))
    XCTAssertEqual(field.value as? String, "Grace")
    advance.tap()
    XCTAssertTrue(app.staticTexts["Secondary Grace"].waitForExistence(timeout: 10))
    XCTAssertFalse(app.staticTexts["Secondary Ada"].exists)
    XCTAssertEqual(field.value as? String, "Grace")
    let layout = app.buttons["Check narrow layout"]
    XCTAssertTrue(layout.waitForExistence(timeout: 10))
    layout.tap()
    let labels = ["A long nested column label needs to wrap", "A long nested card label needs to wrap", "A long nested row label needs to wrap"]
    let elements = labels.map { label -> XCUIElement in
      let matches = app.staticTexts.matching(identifier: label)
      XCTAssertTrue(matches.firstMatch.waitForExistence(timeout: 10))
      // React Native can expose a matching text wrapper as well as its leaf.
      return matches.element(boundBy: max(0, matches.count - 1))
    }
    let left = elements[0].frame.minX
    for element in elements {
      XCTAssertGreaterThan(element.frame.width, 0)
      XCTAssertGreaterThan(element.frame.height, 20)
      XCTAssertGreaterThanOrEqual(element.frame.minX, left - 1)
      XCTAssertLessThanOrEqual(element.frame.maxX, left + 241)
    }
    XCTAssertLessThanOrEqual(elements[0].frame.maxX, elements[1].frame.minX + 1)
    XCTAssertLessThanOrEqual(elements[1].frame.maxX, elements[2].frame.minX + 1)
    let identity = app.buttons["Check surface identity"]
    XCTAssertTrue(identity.waitForExistence(timeout: 10))
    identity.tap()
    XCTAssertTrue(app.staticTexts.matching(identifier: "Mount 1").firstMatch.waitForExistence(timeout: 10))
    let replace = app.buttons["Replace test surface"]
    XCTAssertTrue(replace.waitForExistence(timeout: 10))
    replace.tap()
    XCTAssertTrue(app.staticTexts.matching(identifier: "Mount 2").firstMatch.waitForExistence(timeout: 10))
    XCTAssertFalse(app.staticTexts.matching(identifier: "Mount 1").firstMatch.exists)
    let multiline = app.buttons["Check multiline input"]
    XCTAssertTrue(multiline.waitForExistence(timeout: 10))
    multiline.tap()
    let notes = app.textViews["Notes"]
    XCTAssertTrue(notes.waitForExistence(timeout: 10))
    notes.tap()
    notes.typeText("First\nSecond")
    XCTAssertEqual(notes.value as? String, "First\nSecond")
    let saveNote = app.buttons["Save note"]
    XCTAssertTrue(saveNote.waitForExistence(timeout: 10))
    saveNote.tap()
    XCTAssertTrue(app.staticTexts["Saved multiline note"].waitForExistence(timeout: 10))
    let repeatButton = app.buttons["Check repeated fields"]
    XCTAssertTrue(repeatButton.waitForExistence(timeout: 10))
    repeatButton.tap()
    let repeated = app.textFields.matching(identifier: "Repeated")
    XCTAssertTrue(repeated.element(boundBy: 1).waitForExistence(timeout: 10))
    XCTAssertEqual(repeated.count, 2)
    let firstRepeated = repeated.element(boundBy: 0)
    let secondRepeated = repeated.element(boundBy: 1)
    XCTAssertEqual(firstRepeated.value as? String, "Ada")
    let marker = app.staticTexts.matching(identifier: "Reorder marker").firstMatch
    XCTAssertTrue(marker.waitForExistence(timeout: 10))
    XCTAssertLessThan(firstRepeated.frame.minY, marker.frame.minY)
    XCTAssertLessThan(marker.frame.minY, secondRepeated.frame.minY)
    firstRepeated.tap()
    firstRepeated.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3) + "Grace")
    XCTAssertEqual(secondRepeated.value as? String, "Grace")
    let reorder = app.buttons["Reorder fields"]
    XCTAssertTrue(reorder.waitForExistence(timeout: 10))
    reorder.tap()
    XCTAssertEqual(repeated.count, 2)
    XCTAssertLessThan(marker.frame.minY, firstRepeated.frame.minY)
    XCTAssertLessThan(firstRepeated.frame.minY, secondRepeated.frame.minY)
    XCTAssertEqual(firstRepeated.value as? String, "Grace")
    XCTAssertEqual(secondRepeated.value as? String, "Grace")
    secondRepeated.tap()
    secondRepeated.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5) + "Lin")
    XCTAssertEqual(firstRepeated.value as? String, "Lin")
    let signed = app.buttons["Check signed extension"]
    XCTAssertTrue(signed.waitForExistence(timeout: 10))
    signed.tap()
    XCTAssertTrue(app.staticTexts["Verified signed extension"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.staticTexts["Tampered plan rejected"].waitForExistence(timeout: 10))
    let incremental = app.buttons["Check incremental layout"]
    XCTAssertTrue(incremental.waitForExistence(timeout: 10))
    incremental.tap()
    let textElement: (String) -> XCUIElement = { label in
      let matches = app.staticTexts.matching(NSPredicate(format: "label == %@", label))
      XCTAssertTrue(matches.firstMatch.waitForExistence(timeout: 10), "Missing text: \(label)")
      return matches.element(boundBy: max(0, matches.count - 1))
    }
    for (hostID, prefix) in [("ltr-layout-host", "LTR"), ("rtl-layout-host", "RTL")] {
      let host = app.descendants(matching: .any).matching(identifier: hostID).firstMatch
      let left = textElement("\(prefix) Left")
      let right = textElement("\(prefix) Right")
      XCTAssertTrue(host.waitForExistence(timeout: 10))
      XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label == %@", "\(prefix) Middle")).firstMatch.exists)
      if prefix == "LTR" { XCTAssertLessThan(left.frame.minX, right.frame.minX) }
      else { XCTAssertGreaterThan(left.frame.minX, right.frame.minX) }
      let visible = [("Left", left.frame), ("Right", right.frame)].sorted { $0.1.minX < $1.1.minX }
      let expectedOrder = prefix == "LTR" ? ["Left", "Right"] : ["Right", "Left"]
      XCTAssertEqual(visible.map(\.0), expectedOrder)
      let remaining = host.frame.width - visible.reduce(0) { $0 + $1.1.width }
      let expectedOuter = remaining / 6 // space-around with three slots, including the empty child
      XCTAssertEqual(visible[0].1.minX - host.frame.minX, expectedOuter, accuracy: 3, "\(prefix) unresolved leading slot spacing")
      XCTAssertEqual(host.frame.maxX - visible[1].1.maxX, expectedOuter, accuracy: 3, "\(prefix) unresolved trailing slot spacing")
    }
    let resolveMissing = app.buttons["Resolve missing child"]
    XCTAssertTrue(resolveMissing.waitForExistence(timeout: 10))
    resolveMissing.tap()
    for (hostID, prefix) in [("ltr-layout-host", "LTR"), ("rtl-layout-host", "RTL")] {
      let host = app.descendants(matching: .any).matching(identifier: hostID).firstMatch
      let labels = [textElement("\(prefix) Left"), textElement("\(prefix) Middle"), textElement("\(prefix) Right")]
      let orderedLabels = labels.sorted { $0.frame.minX < $1.frame.minX }
      let expectedOrder = prefix == "LTR" ? ["Left", "Middle", "Right"] : ["Right", "Middle", "Left"]
      XCTAssertEqual(orderedLabels.map(\.label), expectedOrder.map { "\(prefix) \($0)" })
      let ordered = orderedLabels.map(\.frame)
      let remaining = host.frame.width - ordered.reduce(0) { $0 + $1.width }
      XCTAssertEqual(ordered[0].minX - host.frame.minX, remaining / 6, accuracy: 3, "\(prefix) resolved outer spacing")
      XCTAssertEqual(ordered[2].maxX - host.frame.maxX, -remaining / 6, accuracy: 3, "\(prefix) resolved outer spacing")
      XCTAssertEqual(ordered[1].minX - ordered[0].maxX, remaining / 3, accuracy: 3, "\(prefix) resolved first gap")
      XCTAssertEqual(ordered[2].minX - ordered[1].maxX, remaining / 3, accuracy: 3, "\(prefix) resolved second gap")
    }
  }

  /// The screen behind "More checks": the shared layouts, then a form in both orientations, after the background and with a large system font.
  func testSharedLayoutsAndForm() {
    let app = XCUIApplication()
    openChecks(app)
    let portrait = places(app, landscape: false)
    checkForm(portrait)
    let oneLine = portrait["line"]!.height
    XCTAssertGreaterThan(portrait["message"]!.height, 1.5 * oneLine, "The long text should wrap")
    let bar = app.descendants(matching: .any).matching(identifier: "bar").firstMatch
    XCTAssertEqual(bar.label, "Upload")
    XCTAssertEqual(bar.value as? String, "25%", "The progress bar should announce a quarter")
    let typed = "A" + String(repeating: "1234567890", count: 4)
    let code = app.textFields["Code"]
    code.tap()
    code.typeText(typed)
    XCTAssertEqual(code.value as? String, typed)
    let typedPlaces = places(app, landscape: false)
    XCTAssertTrue(same(typedPlaces, portrait), "Typing should not move the layout: \(typedPlaces) instead of \(portrait)")
    app.buttons["Send"].tap()
    let checkState = { (moment: String) in
      XCTAssertTrue(app.staticTexts["Sent \(typed)"].waitForExistence(timeout: 10), "The result of the action is missing \(moment)")
      XCTAssertEqual(code.value as? String, typed, "The typed text is missing \(moment)")
    }
    checkState("after the action")
    XCUIDevice.shared.orientation = .landscapeLeft
    checkForm(places(app, landscape: true))
    checkState("after turning the device")
    XCUIDevice.shared.orientation = .portrait
    let turnedPlaces = places(app, landscape: false)
    XCTAssertTrue(same(turnedPlaces, portrait), "Turning the device back should restore the layout: \(turnedPlaces) instead of \(portrait)")
    report("Form in both orientations passed")
    XCUIDevice.shared.press(.home)
    XCTAssertTrue(app.wait(for: .runningBackground, timeout: 20) || app.state == .runningBackgroundSuspended, "The app should be in the background")
    app.activate()
    checkState("after the background")
    report("Return from the background passed")
    app.terminate()
    app.launchArguments = ["-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityExtraLarge.rawValue]
    openChecks(app)
    let large = places(app, landscape: false)
    checkForm(large)
    XCTAssertGreaterThan(large["line"]!.height, 1.3 * oneLine, "The system font size should have an effect")
    report("Form with a very large system font passed")
  }

  /// A barcode scanner types a whole code at once. React Native writes the text of a field with a `value` again meanwhile, and characters end up in the wrong
  /// place or get lost, so the renderer gives its field one only a second after the last character. The second code arrives around that moment.
  func testTypingAtOnce() {
    let app = XCUIApplication()
    openChecks(app)
    app.buttons["Check typing"].tap()
    let code = "A" + String(repeating: "1234567890", count: 4)
    let field = app.textFields["Code"]
    for round in 1...20 {
      app.buttons["New form"].tap()
      field.tap()
      field.typeText(code)
      XCTAssertEqual(field.value as? String, code, "Round \(round)")
      Thread.sleep(forTimeInterval: Double(round % 5) * 0.2)
      field.typeText(code)
      XCTAssertEqual(field.value as? String, code + code, "Round \(round), second code")
    }
    report("20 rounds of typing at once passed")
  }

  private func report(_ message: String) {
    XCTContext.runActivity(named: message) { _ in }
  }

  /// Starts the app and waits until iOS can say what is on its screen. On a busy simulator this can take longer than the start itself, and a query made
  /// before then fails the test at once ("kAXErrorServerNotFound") instead of waiting. A snapshot reports the same as an error, which can be tried again.
  private func start(_ app: XCUIApplication) {
    app.launch()
    let end = Date(timeIntervalSinceNow: 120)
    var problem = ""
    while Date() < end {
      do {
        _ = try app.snapshot()
        return
      } catch {
        problem = error.localizedDescription
        Thread.sleep(forTimeInterval: 1)
      }
    }
    XCTFail("iOS could not read the screen of the app within two minutes: \(problem)")
  }

  private func openChecks(_ app: XCUIApplication) {
    start(app)
    let more = app.buttons["More checks"]
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    more.tap()
    let parity = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'layout parity: '")).firstMatch
    XCTAssertTrue(parity.waitForExistence(timeout: 30), "The shared layouts should be compared")
    let failures = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'FAIL'")).allElementsBoundByIndex.map(\.label)
    XCTAssertEqual(failures, [], failures.joined(separator: "\n"))
    report(parity.label)
  }

  /// The places of the form's components, once the screen has turned and the places no longer change.
  private func places(_ app: XCUIApplication, landscape: Bool) -> [String: CGRect] {
    let names = ["form-host", "line", "label", "message", "order", "number", "photo", "bar", "code", "send"]
    var last: [String: CGRect] = [:]
    for _ in 0..<40 {
      let frames = Dictionary(uniqueKeysWithValues: names.map { ($0, app.descendants(matching: .any).matching(identifier: $0).firstMatch.frame) })
      if same(frames, last) && (frames["form-host"]!.width > 500) == landscape { return frames }
      last = frames
      Thread.sleep(forTimeInterval: 0.5)
    }
    XCTFail("The form did not settle in \(landscape ? "landscape" : "portrait"): \(last)")
    return last
  }

  /// Whether the components are in the same places. The last digits of a frame vary from one reading to the next.
  private func same(_ frames: [String: CGRect], _ others: [String: CGRect]) -> Bool {
    frames.count == others.count && frames.allSatisfy { name, frame in
      guard let other = others[name] else { return false }
      let distances = [frame.minX - other.minX, frame.minY - other.minY, frame.width - other.width, frame.height - other.height]
      return distances.allSatisfy { abs($0) < 0.1 }
    }
  }

  private func checkForm(_ places: [String: CGRect]) {
    let host = places["form-host"]!
    for (label, beside) in [("label", "message"), ("order", "number"), ("photo", "bar")] {
      XCTAssertEqual(places[label]!.height, places["line"]!.height, accuracy: 1, "\(label) should stay on one line")
      XCTAssertEqual(places[beside]!.minX, places[label]!.maxX, accuracy: 1, "\(beside) should start beside \(label)")
      XCTAssertLessThanOrEqual(places[beside]!.maxX, host.maxX + 1, "\(beside) should not be wider than the screen")
    }
    for control in ["number", "bar"] {
      XCTAssertEqual(places[control]!.maxX, host.maxX, accuracy: 1, "\(control) should take the room that is left")
    }
    XCTAssertEqual(places["code"]!.width, 160, accuracy: 1, "Width of a centered field")
    for name in ["code", "send"] {
      XCTAssertEqual(places[name]!.midX, host.midX, accuracy: 1, "\(name) should be centered")
    }
  }
}
