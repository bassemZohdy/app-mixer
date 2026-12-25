import 'dart:convert';
import 'package:app_mixer_flutter/app_mixer_flutter.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import '../test/signed_plan_fixture.dart';
import '../test/signed_registry_plan_fixture.dart';
import '../test/parity_scenario.dart';
import '../test/accessibility_parity.dart';
import '../test/dimensions_parity.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('literal text limit counts Unicode code points on a mobile device', (tester) async {verifyUnicodeTextLimit();});
  testWidgets('identifier limit counts Unicode code points on a mobile device', (tester) async {verifyUnicodeIdentifierLimit();});
  testWidgets('root bindings work on a mobile device', (tester) async {verifyRootValueBindings();});
  testWidgets('card does not add layout margins or decoration on a mobile device', verifyCardLayoutParity);

  testWidgets('preserves isolated surfaces through updates and recreation on a mobile device', (tester) async {
    tester.testTextInput.register();
    try { await verifySurfaceParity(tester); } finally { tester.testTextInput.unregister(); }
  });

  testWidgets('surface removal and recreation preserve editing isolation on a mobile device', (tester) async {
    tester.testTextInput.register();
    try { await verifySurfaceEditingIdentity(tester); } finally { tester.testTextInput.unregister(); }
  });

  testWidgets('external updates do not interrupt input composition on a mobile device', (tester) async {
    tester.testTextInput.register();
    try { await verifyInputComposition(tester); } finally { tester.testTextInput.unregister(); }
  });

  testWidgets('narrow row remains usable on a mobile device', (tester) async {
    tester.testTextInput.register();
    try { await verifyNarrowRowParity(tester); } finally { tester.testTextInput.unregister(); }
  });

  testWidgets('field labels do not include adjacent text on a mobile device', verifyAdjacentFieldSemantics);

  testWidgets('narrow nested row remains usable on a mobile device', verifyNarrowNestedRowParity);
  testWidgets('row spacing modes place children consistently on a mobile device', verifyRowSpacing);
  testWidgets('unresolved row references reserve flex slots until later updates resolve them on a mobile device', verifyIncrementalMissingChildSpacing);
  testWidgets('unresolved column references reserve vertical flex slots until resolved on a mobile device', verifyIncrementalMissingColumnSpacing);
  testWidgets('row cross-axis alignment places children consistently on a mobile device', verifyRowAlignment);
  testWidgets('column cross-axis alignment places children consistently on a mobile device', verifyColumnAlignment);

  testWidgets('fields and progress bars keep a usable width in every layout on a mobile device', verifyControlWidths);
  testWidgets('shows deeply nested rows and columns, and lays them out quickly on a mobile device', verifyDeepNesting);
  testWidgets('places every component of the shared layout reference as the browser does on a mobile device', (tester) async {
    final components=await expectDimensionParity(tester);
    debugPrint('layout parity: $components components');
    expect(components,greaterThan(200));
  });

  testWidgets('matches the shared accessibility and typography reference on a mobile device', (tester) async {
    final summary=await expectAccessibilityParity(tester);
    debugPrint('accessibility parity: ${summary.join(', ')}');
    expect(summary.length,11);
  });

  testWidgets('root row fills bounded width on a mobile device', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Center(child:SizedBox(width:280,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add))))));
    receive({'version':'v0.9.1','createSurface':{'surfaceId':'main','catalogId':appMixerCatalog}});
    receive({'version':'v0.9.1','updateComponents':{'surfaceId':'main','components':[
      {'id':'root','component':'Row','align':'start','justify':'spaceBetween','children':['left','right']},
      {'id':'left','component':'Text','text':'Left'}, {'id':'right','component':'Text','text':'Right'}
    ]}});
    await tester.pumpAndSettle();final row=tester.getRect(componentBox('root'));
    expect(row.width,280);expect(tester.getRect(find.text('Left')).left,closeTo(row.left,0.01));expect(tester.getRect(find.text('Right')).right,closeTo(row.right,0.01));expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });

  testWidgets('verifies a signed extension plan and renders its approved widget on a mobile device', (tester) async {
    final component=FlutterExtensionComponent((context,props)=>const Text('Signed chart'),(value)=>true);
    final installed=[FlutterInstalledExtension(id:'example.chart',version:'1.0.0',scope:'application',components:{'chart':component,'extra':component})];
    final keys={'test-key':base64Url.decode(base64Url.normalize(signedPlanPublicKey)),'registry-test-key':base64Url.decode(base64Url.normalize(signedRegistryPlanPublicKey))};
    Future<FlutterComponentRegistry> verify(Object? value,{String tenant='tenant',int now=200}) => FlutterComponentRegistry.fromSignedPlan(value,installed,tenantId:tenant,environment:'production',applicationId:'demo',revision:0,trustedKeys:keys,clock:()=>now);
    final registry=await tester.runAsync(() async {
      await verify(signedPlanFixture);
      final valid=await verify(signedRegistryPlanFixture);
      final signature=signedRegistryPlanFixture['signature'] as String;
      final bad=(signature.startsWith('A')?'B':'A')+signature.substring(1);
      await expectLater(verify({...signedRegistryPlanFixture,'signature':bad}),throwsFormatException);
      await expectLater(verify(signedRegistryPlanFixture,tenant:'other'),throwsFormatException);
      await expectLater(verify(signedRegistryPlanFixture,now:10000),throwsFormatException);
      return valid;
    });
    expect(registry,isNotNull);
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AppMixerA2UI(subscribe:subscribe,onError:errors.add,extensions:registry))));
    receive({'version':'v0.9.1','createSurface':{'surfaceId':'main','catalogId':appMixerCatalog}});
    receive({'version':'v0.9.1','updateComponents':{'surfaceId':'main','components':[{'id':'root','component':'chart'}]}});
    await tester.pumpAndSettle();
    expect(find.text('Signed chart'),findsOneWidget);
    receive({'version':'v0.9.1','updateComponents':{'surfaceId':'main','components':[{'id':'root','component':'extra'}]}});
    await tester.pumpAndSettle();
    expect(errors,hasLength(1));expect(find.text('Signed chart'),findsOneWidget);
  });

  testWidgets('renders, edits and sends an action on a mobile device', (tester) async {
    final semantics = tester.ensureSemantics();
    // enterText injects editing updates; do not let a real IME race those updates.
    tester.testTextInput.register();
    try {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback) {
      receive = callback;
      return null;
    }

    final actions = <Map<String, dynamic>>[];
    final errors = <Object>[];
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(body: AppMixerA2UI(subscribe: subscribe, onError: errors.add, onAction: actions.add)),
    ));
    receive({'version': 'v0.9.1', 'createSurface': {'surfaceId': 'main', 'catalogId': appMixerCatalog}});
    receive({'version': 'v0.9.1', 'updateDataModel': {'surfaceId': 'main', 'value': {'name': 'Ada', 'secret': 'private'}}});
    receive({'version': 'v0.9.1', 'updateComponents': {'surfaceId': 'main', 'components': [
      {'id': 'root', 'component': 'Column', 'children': ['display', 'field', 'button']},
      {'id': 'display', 'component': 'Text', 'text': {'path': '/name'}, 'variant': 'h1'},
      {'id': 'field', 'component': 'TextField', 'label': 'Name', 'value': {'path': '/name'}},
      {'id': 'button', 'component': 'Button', 'child': 'label', 'action': {'event': {'name': 'save', 'context': {'name': {'path': '/name'}}}}},
      {'id': 'label', 'component': 'Text', 'text': 'Save'}
    ]}});
    await tester.pumpAndSettle();
    expect(find.byWidgetPredicate((widget) => widget is Text && widget.data == 'Ada'), findsOneWidget);
    final heading = tester.getSemantics(find.byWidgetPredicate((widget) => widget is Text && widget.data == 'Ada')).getSemanticsData();
    expect(heading.flagsCollection.isHeader, isTrue);expect(heading.label, 'Ada');
    final field = tester.getSemantics(find.byType(EditableText)).getSemanticsData();
    expect(field.flagsCollection.isTextField, isTrue);expect(field.label, 'Name');expect(field.value, 'Ada');
    final enabled = tester.getSemantics(find.byType(TextButton)).getSemanticsData();
    expect(enabled.flagsCollection.isButton, isTrue);expect(enabled.flagsCollection.toStrings(), containsAll(['hasEnabledState', 'isEnabled']));expect(enabled.label, 'Save');
    await tester.enterText(find.byType(TextField), 'Grace');
    await tester.pumpAndSettle();
    expect(find.byWidgetPredicate((widget) => widget is Text && widget.data == 'Grace'), findsOneWidget);
    expect(tester.widget<EditableText>(find.byType(EditableText)).controller.text, 'Grace');
    expect(tester.getSemantics(find.byType(EditableText)).getSemanticsData().value, 'Grace', reason: 'Edited value must be available to assistive technology before submit');
    await tester.tap(find.byType(TextButton));
    await tester.pumpAndSettle();
    expect((actions.single['action'] as Map)['context'], {'name': 'Grace'});
    expect(tester.widget<EditableText>(find.byType(EditableText)).controller.text, 'Grace', reason: 'Submitted field must retain the edited value');
    expect(tester.getSemantics(find.byType(EditableText)).getSemanticsData().value, 'Grace', reason: 'Edited value must remain accessible after submit');
    receive({'version': 'v0.9.1', 'updateComponents': {'surfaceId': 'main', 'components': [{'id': 'label', 'component': 'Text', 'text': 'Save', 'variant': 'h2'}]}});
    await tester.pumpAndSettle();
    final styled = tester.widget<Semantics>(find.ancestor(of: find.text('Save'), matching: find.byType(Semantics)).first);
    expect(styled.properties.header, isFalse);expect(styled.properties.headingLevel, isNull);
    final styledButton = tester.getSemantics(find.byType(TextButton)).getSemanticsData();
    expect(styledButton.flagsCollection.isButton, isTrue);expect(styledButton.flagsCollection.isHeader, isFalse);expect(styledButton.label, 'Save');
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: AppMixerA2UI(subscribe: subscribe, onError: errors.add))));
    await tester.pumpAndSettle();
    final disabled = tester.getSemantics(find.byType(TextButton)).getSemanticsData();
    expect(disabled.flagsCollection.isButton, isTrue);expect(disabled.flagsCollection.toStrings(), contains('hasEnabledState'));expect(disabled.flagsCollection.toStrings(), isNot(contains('isEnabled')));expect(disabled.label, 'Save');
    expect(errors, isEmpty);
    expect(tester.takeException(), isNull);
    } finally {tester.testTextInput.unregister();semantics.dispose();}
  });
}
