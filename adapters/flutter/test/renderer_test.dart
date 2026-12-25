import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:app_mixer_flutter/app_mixer_flutter.dart';
import 'signed_plan_fixture.dart';
import 'parity_scenario.dart';
import 'accessibility_fixture.dart';
import 'accessibility_parity.dart';
import 'dimensions_fixture.dart';
import 'dimensions_parity.dart';

Map<String, Object?> message(String kind, Object payload) => {'version':'v0.9.1',kind:payload};
void main() {
  test('literal text limit counts Unicode code points', verifyUnicodeTextLimit);
  test('identifier limit counts Unicode code points', verifyUnicodeIdentifierLimit);
  test('text and action context support root bindings', verifyRootValueBindings);
  test('field paths may contain line breaks', verifyLineBreakFieldPath);
  testWidgets('surface lifecycle preserves multiline editing', verifySurfaceParity);
  testWidgets('field labels do not include adjacent text in layouts', verifyAdjacentFieldSemantics);
  testWidgets('narrow row remains usable', verifyNarrowRowParity);
  testWidgets('row spacing modes place children consistently', verifyRowSpacing);
  testWidgets('unresolved row references reserve flex slots until later updates resolve them', verifyIncrementalMissingChildSpacing);
  testWidgets('unresolved column references reserve vertical flex slots until resolved', verifyIncrementalMissingColumnSpacing);
  testWidgets('row cross-axis alignment places children consistently', verifyRowAlignment);
  testWidgets('column cross-axis alignment places children consistently', verifyColumnAlignment);
  testWidgets('narrow nested row remains usable', verifyNarrowNestedRowParity);
  testWidgets('card does not add layout margins or decoration', verifyCardLayoutParity);
  testWidgets('progress bars follow bound values and reject invalid definitions', verifyProgressBarParity);
  test('verifies signed plans and rejects tampering, wrong targets and expiry', () async {
    final widget=FlutterExtensionComponent((context,props)=>const Text('Chart'),(component)=>true), components={'chart':widget};
    final installed=[FlutterInstalledExtension(id:'example.chart',version:'1.0.0',scope:'application',components:components)];
    final keys={'test-key':base64Url.decode(base64Url.normalize(signedPlanPublicKey))};
    Future<FlutterComponentRegistry> verify(Object? input, {String tenant='tenant',String environment='production',String application='demo',int revision=0,int now=200,Map<String,List<int>>? trusted}) => FlutterComponentRegistry.fromSignedPlan(input,installed,tenantId:tenant,environment:environment,applicationId:application,revision:revision,trustedKeys:trusted??keys,clock:()=>now);
    final pending=verify(signedPlanFixture);components.clear();final registry=await pending;final store=FlutterSurfaceStore(registry);
    store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'chart'}]}));expect(store.snapshot().single?.kind,'chart');components['chart']=widget;
    final signature=signedPlanFixture['signature'] as String, badSignature=(signature.startsWith('A')?'B':'A')+signature.substring(1);
    for(final bad in [<String,dynamic>{...signedPlanFixture,'signature':badSignature},<String,dynamic>{...signedPlanFixture,'payload':'A'},<String,dynamic>{...signedPlanFixture,'keyId':'unknown'},<String,dynamic>{...signedPlanFixture,'extra':true}]) {await expectLater(verify(bad),throwsFormatException);}
    await expectLater(verify(signedPlanFixture,tenant:'other'),throwsFormatException);await expectLater(verify(signedPlanFixture,environment:'staging'),throwsFormatException);await expectLater(verify(signedPlanFixture,application:'other'),throwsFormatException);await expectLater(verify(signedPlanFixture,revision:1),throwsFormatException);await expectLater(verify(signedPlanFixture,now:10000),throwsFormatException);await expectLater(verify(signedPlanFixture,now:99),throwsFormatException);await expectLater(verify(signedPlanFixture,trusted:{'test-key':List.filled(32,0)}),throwsFormatException);
  });
  test('verifies a plan created from a publisher-verified registry', () async {
    final fixture=jsonDecode(File('test/fixtures/signed-registry-extension-plan.json').readAsStringSync()) as Map<String,dynamic>;
    final widget=FlutterExtensionComponent((context,props)=>const Text('Chart'),(component)=>true);
    final installed=[FlutterInstalledExtension(id:'example.chart',version:'1.0.0',scope:'application',components:{'chart':widget})];
    final trusted={'registry-test-key':base64Url.decode(base64Url.normalize(fixture['publicKey'] as String))};
    Future<FlutterComponentRegistry> verify(String tenant) => FlutterComponentRegistry.fromSignedPlan(fixture['envelope'],installed,tenantId:tenant,environment:'production',applicationId:'demo',revision:0,trustedKeys:trusted,clock:()=>200);
    final registry=await verify('tenant'),store=FlutterSurfaceStore(registry);
    store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'chart'}]}));
    expect(store.snapshot().single?.kind,'chart');
    await expectLater(verify('other'),throwsFormatException);
  });
  test('resolves a control-plane plan only against exact installed owners', () {
    final plan=jsonDecode(File('test/fixtures/extension-plan.json').readAsStringSync()) as Map<String,dynamic>;
    final widget=FlutterExtensionComponent((context,props)=>const Text('Chart'),(component)=>true);
    final installed=FlutterInstalledExtension(id:'example.chart',version:'1.0.0',scope:'application',components:{'chart':widget,'extra':widget});
    FlutterComponentRegistry create(Object? value, List<FlutterInstalledExtension> entries) => FlutterComponentRegistry.fromPlan(value,entries,applicationId:'demo',revision:0);
    final store=FlutterSurfaceStore(create(plan,[installed]));
    store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'chart'}]}));
    expect(store.snapshot().single?.kind,'chart');
    expect(()=>store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'extra'}]})),throwsFormatException);
    expect(()=>create(plan,[]),throwsFormatException);
    expect(()=>create(plan,[installed,installed]),throwsFormatException);
    expect(()=>create({...plan,'revision':1},[installed]),throwsFormatException);
    expect(()=>create({...plan,'components':[{'id':'example.chart','version':'2.0.0','scope':'application','name':'chart'}]},[installed]),throwsFormatException);
    expect(()=>create({...plan,'components':[...plan['components'] as List,...plan['components'] as List]},[installed]),throwsFormatException);
  });
  testWidgets('renders isolated trusted extensions and preserves the surface on invalid updates', (tester) async {
    final registry=FlutterComponentRegistry();
    registry.register('chart', (context, props) => Text((props['options'] as Map)['label'] as String),
      (component) => component['options'] is Map && (component['options'] as Map)['label'] is String);
    expect(() => registry.register('chart', (context, props) => const SizedBox(), (component) => true), throwsArgumentError);
    expect(() => registry.register('Text', (context, props) => const SizedBox(), (component) => true), throwsArgumentError);
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback) {receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: AppMixerA2UI(subscribe:subscribe,onError:errors.add,extensions:registry))));
    receive(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
    final options={'label':'Chart'};
    receive(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'chart','options':options,'text':{'unexpected':'value'}}]}));
    options['label']='Changed outside';
    await tester.pump();expect(find.text('Chart'),findsOneWidget);
    receive(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'chart','options':{'label':42}}]}));
    await tester.pump();expect(errors,hasLength(1));expect(find.text('Chart'),findsOneWidget);
    receive(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'chart','children':[],'options':{'label':'No'}}]}));
    await tester.pump();expect(errors,hasLength(2));expect(find.text('Chart'),findsOneWidget);
  });
  testWidgets('replaces the subscription when the host replaces its registry', (tester) async {
    final first=FlutterComponentRegistry(), second=FlutterComponentRegistry();
    first.register('chart', (context, props) => const Text('First'), (component) => true);
    second.register('chart', (context, props) => const Text('Second'), (component) => true);
    var stops=0;
    final receivers=<void Function(Object?)>[];
    VoidCallback? subscribe(void Function(Object?) callback) {
      receivers.add(callback);
      callback(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
      callback(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'chart'}]}));
      return () {stops++;};
    }
    final errors=<Object>[];
    Widget screen(FlutterComponentRegistry registry) => MaterialApp(home: Scaffold(body: AppMixerA2UI(subscribe:subscribe,onError:errors.add,extensions:registry)));
    await tester.pumpWidget(screen(first));await tester.pump();expect(find.text('First'),findsOneWidget);
    await tester.pumpWidget(screen(second));await tester.pump();expect(stops,1);expect(find.text('Second'),findsOneWidget);
    receivers.first({'version':'invalid'});expect(errors,isEmpty);
  });
  test('extension registries are captured and validators cannot mutate stored values', () {
    final registry=FlutterComponentRegistry();
    registry.register('chart', (context, props) => const SizedBox(), (component) {
      (component['options'] as Map)['label']='validator mutation';return true;
    });
    final store=FlutterSurfaceStore(registry);
    registry.register('later', (context, props) => const SizedBox(), (component) => true);
    store.apply(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'chart','options':{'label':'original'}}]}));
    final props=store.snapshot().single!.extensionProps!;
    expect((props['options'] as Map)['label'],'original');
    (props['options'] as Map)['label']='caller mutation';
    expect((store.snapshot().single!.extensionProps!['options'] as Map)['label'],'original');
    expect(() => store.apply(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'later'}]})),throwsFormatException);
    expect((store.snapshot().single!.extensionProps!['options'] as Map)['label'],'original');
  });
  testWidgets('renders updates atomically and ignores messages after cleanup', (tester) async {
    late void Function(Object?) receive;
    var unsubscribed = 0;
    final errors = <Object>[];
    VoidCallback? subscribe(void Function(Object?) callback) {receive = callback; return () {unsubscribed++;};}
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: AppMixerA2UI(subscribe:subscribe, onError:errors.add))));
    receive(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents', {'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['title','card']},
      {'id':'title','component':'Text','text':'Hello'},
      {'id':'card','component':'Card','child':'item'},
      {'id':'item','component':'Text','text':'World'}
    ]}));
    await tester.pump();
    expect(find.text('Hello'), findsOneWidget);expect(find.text('World'), findsOneWidget);
    receive(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'Column','children':['root']}]}));
    await tester.pump();expect(errors, hasLength(1));expect(find.text('Hello'), findsOneWidget);
    receive(message('updateComponents', {'surfaceId':'main','components':[{'id':'title','component':'Text','text':'Updated'}]}));
    await tester.pump();expect(find.text('Updated'), findsOneWidget);
    final lateReceive = receive;
    await tester.pumpWidget(const SizedBox.shrink());expect(unsubscribed, 1);
    lateReceive({'version':'bad'});expect(errors, hasLength(1));
  });
  test('rejects unsupported data without mutating the previous surface', () {
    final store=FlutterSurfaceStore();
    store.apply(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'Text','text':'Safe'}]}));
    expect(() => store.apply(message('updateDataModel', {'surfaceId':'main','path':'/__proto__/x','value':'bad'})), throwsFormatException);
    expect(store.snapshot().single?.text, 'Safe');
  });
  testWidgets('updates bound text after nested model changes', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback) {receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: AppMixerA2UI(subscribe:subscribe,onError:errors.add))));
    receive(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'Text','text':{'path':'/person/name'}}]}));
    receive(message('updateDataModel', {'surfaceId':'main','path':'/person/name','value':'Ada'}));
    await tester.pump();expect(find.text('Ada'), findsOneWidget);
    receive(message('updateDataModel', {'surfaceId':'main','path':'/person/name','value':'Grace'}));
    await tester.pump();expect(find.text('Grace'), findsOneWidget);
    receive(message('updateDataModel', {'surfaceId':'main','path':'/person/name'}));
    await tester.pump();expect(find.text('Grace'), findsNothing);expect(errors, isEmpty);
  });

  test('shared binding fixture matches expected output', () {
    final steps=jsonDecode(File('test/fixtures/bindings.json').readAsStringSync()) as List;
    final store=FlutterSurfaceStore();
    for(final step in steps){store.apply(step['message']);expect(store.snapshot().single?.text, step['text']);}
  });

  testWidgets('field changes update button context and external updates refresh the field', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback) {receive=callback;return null;}
    final errors=<Object>[],actions=<Map<String,dynamic>>[];
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: AppMixerA2UI(subscribe:subscribe,onError:errors.add,onAction:actions.add))));
    receive(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateDataModel', {'surfaceId':'main','value':{'form':{'name':'Ada','secret':'private'}}}));
    receive(message('updateComponents', {'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['field','button']},
      {'id':'field','component':'TextField','label':'Name','value':{'path':'/form/name'}},
      {'id':'button','component':'Button','child':'label','action':{'event':{'name':'save','context':{'name':{'path':'/form/name'}}}}},
      {'id':'label','component':'Text','text':'Save'}
    ]}));
    await tester.pump();await tester.enterText(find.byType(TextField),'Grace');await tester.pump();
    await tester.tap(find.byType(TextButton));await tester.pump();
    expect((actions.single['action'] as Map)['context'], {'name':'Grace'});expect(errors,isEmpty);
    receive(message('updateDataModel', {'surfaceId':'main','path':'/form/name','value':'Lin'}));await tester.pump();
    expect(tester.widget<TextField>(find.byType(TextField)).controller?.text,'Lin');
  });
  test('rejects stale field and button events', () {
    final store=FlutterSurfaceStore();store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['field','button']},
      {'id':'field','component':'TextField','label':'Name','value':{'path':'/name'}},
      {'id':'button','component':'Button','child':'label','action':{'event':{'name':'save'}}},
      {'id':'label','component':'Text','text':'Save'}
    ]}));
    final revision=store.views().single.revision;store.writeField('main','field',revision,'Ada');
    expect((store.action('main','button',revision)['action'] as Map)['name'],'save');
    store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'label','component':'Text','text':'Changed'}]}));
    expect(()=>store.writeField('main','field',revision,'stale'),throwsFormatException);
    expect(()=>store.action('main','button',revision),throwsFormatException);
  });

  test('shared action fixture resolves explicit context', () {
    final fixture=jsonDecode(File('test/fixtures/actions.json').readAsStringSync()) as Map;
    final store=FlutterSurfaceStore();
    for(final message in fixture['messages'] as List){store.apply(message);}
    final action=Map<String,dynamic>.from(store.action('main','root',store.views().single.revision)['action'] as Map)..remove('timestamp');
    expect(action,fixture['action']);
  });

  test('shared layout fixture matches expected component hierarchy', () {
    const styles={'start':'flex-start','center':'center','end':'flex-end','stretch':'stretch','spaceBetween':'space-between','spaceAround':'space-around','spaceEvenly':'space-evenly'};
    Map<String,dynamic> tree(NativeNode node) => {
      'kind':node.kind,
      if(node.kind=='Text') 'text':node.text,
      if(node.kind=='Progress') ...{'label':node.label,'value':node.progress,'max':node.max ?? 100.0},
      if(node.kind=='Row'||node.kind=='Column') ...{'justify':styles[node.justify],'align':styles[node.align]},
      'children':node.children.map(tree).toList()
    };
    final steps=jsonDecode(File('test/fixtures/layout.json').readAsStringSync()) as List;
    final store=FlutterSurfaceStore();
    for(final step in steps){store.apply(step['message']);final root=store.snapshot().single;expect(root==null?null:tree(root),step['tree']);}
  });

  test('shared variants fixture matches the expected variant of every component', () {
    const styles={'start':'flex-start','center':'center','end':'flex-end','stretch':'stretch','spaceBetween':'space-between','spaceAround':'space-around','spaceEvenly':'space-evenly'};
    // The same shape parity.test.mjs reads from the React Native store: the variant a Text, TextField or Button kept, or its default.
    Map<String,dynamic> tree(NativeNode node) => {
      'kind':node.kind,
      if(node.kind=='Text') ...{'variant':node.variant ?? 'body','text':node.text},
      if(node.kind=='TextField') ...{'variant':node.variant ?? 'shortText','label':node.label},
      if(node.kind=='Row'||node.kind=='Column') ...{'justify':styles[node.justify],'align':styles[node.align]},
      'children':node.kind=='TextField' ? const [] : node.children.map(tree).toList()
    };
    final steps=jsonDecode(File('test/fixtures/variants.json').readAsStringSync()) as List;
    final store=FlutterSurfaceStore();
    for(final step in steps){store.apply(step['message']);final root=store.snapshot().single;expect(root==null?null:tree(root),step['tree']);}
    // Button variants are accepted and kept by the store; no adapter draws them differently.
    expect(store.snapshot().single!.children.where((node)=>node.kind=='Button').map((node)=>node.variant).toList(),['default','primary','borderless',null]);
  });

  test('shared text field fixture matches the expected field and bound text after updates and typing', () {
    final steps=jsonDecode(File('test/fixtures/text-field.json').readAsStringSync()) as List;
    final store=FlutterSurfaceStore();
    for(final step in steps){
      if(step.containsKey('message')){store.apply(step['message']);}else{store.writeField('main','field',store.views().single.revision,step['input'] as String);}
      final root=store.snapshot().single, field=root?.children[0];
      expect({'field':root==null?null:{'label':field!.label,'value':field.value,'variant':field.variant},'text':root?.children[1].text},{'field':step['field'],'text':step['text']});
    }
  });

  test('bounds and isolates data model updates', () {
    final store=FlutterSurfaceStore();
    store.apply(message('createSurface', {'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents', {'surfaceId':'main','components':[{'id':'root','component':'Text','text':{'path':'/name'}}]}));
    store.apply(message('updateDataModel', {'surfaceId':'main','value':{'name':'Safe'}}));
    expect(() => store.apply(message('updateDataModel', {'surfaceId':'main','path':'/extra','value':List.filled(10001, 1)})), throwsFormatException);
    expect(() => store.apply(message('updateDataModel', {'surfaceId':'main','path':'/extra','value':{'__proto__':{'x':1}}})), throwsFormatException);
    final cyclic=<dynamic>[];cyclic.add(cyclic);
    expect(() => store.apply(message('updateDataModel', {'surfaceId':'main','path':'/extra','value':cyclic})), throwsFormatException);
    expect(store.snapshot().single?.text,'Safe');
  });

  test('invalid intermediate array indices reject updates and deletions atomically', () {
    final store=FlutterSurfaceStore();store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateDataModel',{'surfaceId':'main','value':{'items':[{'name':'Safe'}]}}));store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Text','text':{'path':'/items/0/name'}}]}));
    for(final path in ['/items/01/name','/items/-1/name','/items/1/name','/items/length/name']) {for(final remove in [false,true]) {expect(()=>store.apply(message('updateDataModel',{'surfaceId':'main','path':path,if(!remove)'value':'Changed'})),throwsFormatException);expect(store.snapshot().single?.text,'Safe');}}
    store.apply(message('updateDataModel',{'surfaceId':'main','path':'/items/0/missing/leaf'}));store.apply(message('updateDataModel',{'surfaceId':'main','path':'/items/0/name','value':'Updated'}));expect(store.snapshot().single?.text,'Updated');
  });

  test('array bindings expose only canonical element indices', () {
    final store=FlutterSurfaceStore();store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateDataModel',{'surfaceId':'main','value':{'items':['first','second']}}));
    for(final path in ['/items/length','/items/01','/items/-1','/items/2','/items/1']) {
      store.apply(message('updateComponents',{'surfaceId':'main','components':[
        {'id':'root','component':'Button','child':'label','action':{'event':{'name':'save','context':{'value':{'path':path}}}}},
        {'id':'label','component':'Text','text':{'path':path}}
      ]}));
      final revision=store.views().single.revision;
      expect(store.snapshot().single?.children.single.text,path=='/items/1'?'second':'');
      if(path=='/items/1') {
        expect(((store.action('main','root',revision)['action'] as Map)['context'] as Map)['value'],'second');
      } else {
        expect(()=>store.action('main','root',revision),throwsFormatException);
      }
    }
  });

  test('deleted array elements differ from null in action context', () {
    final store=FlutterSurfaceStore();store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateDataModel',{'surfaceId':'main','value':{'items':[null,'gone']}}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Button','child':'label','action':{'event':{'name':'save','context':{'value':{'path':'/items/0'}}}}},
      {'id':'label','component':'Text','text':'Save'}
    ]}));
    expect(((store.action('main','root',store.views().single.revision)['action'] as Map)['context'] as Map)['value'], isNull);
    store.apply(message('updateDataModel',{'surfaceId':'main','path':'/items/1'}));
    store.apply(message('updateDataModel',{'surfaceId':'main','path':'/other','value':'updated'}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Button','child':'label','action':{'event':{'name':'save','context':{'value':{'path':'/items/1'}}}}}
    ]}));
    expect(()=>store.action('main','root',store.views().single.revision),throwsFormatException);
    store.apply(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Button','child':'label','action':{'event':{'name':'save','context':{'value':{'path':'/items'}}}}}
    ]}));
    final event=store.action('main','root',store.views().single.revision);
    expect(((event['action'] as Map)['context'] as Map)['value'],[null,null]);
    expect(()=>jsonEncode(event),returnsNormally);
  });

  test('rejects explicit null for optional paths and component properties atomically', () {
    final store=FlutterSurfaceStore();store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Text','text':'Safe'}]}));
    expect(()=>store.apply(message('updateDataModel',{'surfaceId':'main','path':null,'value':{'x':'bad'}})),throwsFormatException);
    for(final c in [
      {'id':'root','component':'Text','text':'bad','variant':null},
      {'id':'root','component':'Column','children':[],'align':null},
      {'id':'root','component':'Row','children':[],'justify':null},
      {'id':'root','component':'TextField','label':'Name','value':{'path':'/x'},'variant':null},
      {'id':'root','component':'Button','child':'x','action':{'event':{'name':'save'}},'variant':null}
    ]){expect(()=>store.apply(message('updateComponents',{'surfaceId':'main','components':[c]})),throwsFormatException);}
    expect(store.snapshot().single?.text,'Safe');
  });

  testWidgets('replacing a source clears the surface and ignores its late messages', (tester) async {
    late void Function(Object?) first,second;
    var firstStops=0,secondStops=0;
    final errors=<Object>[];
    VoidCallback? firstSource(void Function(Object?) receive) {first=receive;return (){firstStops++;throw StateError('cleanup failed');};}
    VoidCallback? secondSource(void Function(Object?) receive) {second=receive;return (){secondStops++;};}
    Widget app(A2UISubscribe source)=>MaterialApp(home:Scaffold(body:AppMixerA2UI(subscribe:source,onError:errors.add)));
    await tester.pumpWidget(app(firstSource));
    first(message('createSurface',{'surfaceId':'old','catalogId':appMixerCatalog}));
    first(message('updateComponents',{'surfaceId':'old','components':[{'id':'root','component':'Text','text':'Old'}]}));
    await tester.pump();expect(find.text('Old'),findsOneWidget);
    await tester.pumpWidget(app(secondSource));expect(firstStops,1);expect(find.text('Old'),findsNothing);
    first({'version':'invalid'});expect(errors,hasLength(1));expect(errors.single,isA<StateError>());
    second(message('createSurface',{'surfaceId':'new','catalogId':appMixerCatalog}));
    second(message('updateComponents',{'surfaceId':'new','components':[{'id':'root','component':'Text','text':'New'}]}));
    await tester.pump();expect(find.text('New'),findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());expect(secondStops,1);second({'version':'invalid'});expect(errors,hasLength(1));
  });
  testWidgets('disables buttons without an action handler', (tester) async {
    final semantics=tester.ensureSemantics();
    try {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback) {receive=callback;return null;}
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AppMixerA2UI(subscribe:subscribe,onError:(_){ }))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Button','child':'label','action':{'event':{'name':'save'}}},
      {'id':'label','component':'Text','text':'Save'}
    ]}));
    await tester.pump();expect(tester.widget<TextButton>(find.byType(TextButton)).onPressed,isNull);
    final flags=tester.getSemantics(find.byType(TextButton)).getSemanticsData().flagsCollection.toStrings();
    expect(flags,contains('hasEnabledState'));expect(flags,isNot(contains('isEnabled')));
    } finally {semantics.dispose();}
  });

  test('shared invalid messages leave Flutter surface unchanged', () {
    final fixture=jsonDecode(File('test/fixtures/rejections.json').readAsStringSync()) as List;
    final store=FlutterSurfaceStore();store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Text','text':'Safe'}]}));
    for(final invalid in fixture){expect(()=>store.apply(invalid),throwsFormatException);expect(store.snapshot().single?.text,'Safe');}
  });

  test('late children cannot insert an interactive control inside a button', () {
    final store=FlutterSurfaceStore();store.apply(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    store.apply(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['button','field']},
      {'id':'button','component':'Button','child':'late','action':{'event':{'name':'go'}}},
      {'id':'field','component':'TextField','label':'Name','value':{'path':'/name'}}
    ]}));
    expect(()=>store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'late','component':'Row','children':['field']}]})),throwsFormatException);
    expect(store.snapshot().single!.children.first.children,isEmpty);
    store.apply(message('updateComponents',{'surfaceId':'main','components':[{'id':'late','component':'Text','text':'Continue'}]}));
    expect(store.snapshot().single!.children.first.children.single.text,'Continue');
  });

  testWidgets('text fields in rows receive bounded width and remain editable', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback) {receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Row','children':['first','nested']},
      {'id':'first','component':'TextField','label':'First','value':{'path':'/first'}},
      {'id':'nested','component':'Column','children':['second']},
      {'id':'second','component':'TextField','label':'Second','value':{'path':'/second'}}
    ]}));
    await tester.pump();expect(tester.takeException(),isNull);expect(find.byType(TextField),findsNWidgets(2));
    await tester.enterText(find.byType(TextField).first,'Ada');await tester.pump();
    expect(tester.widget<TextField>(find.byType(TextField).first).controller?.text,'Ada');expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });

  test('the device copy of the accessibility reference matches the shared fixture', () {
    expect(jsonDecode(accessibilityFixtureJson),jsonDecode(File('test/fixtures/accessibility.json').readAsStringSync()));
  });
  testWidgets('matches the shared accessibility and typography reference', (tester) async {
    final summary=await expectAccessibilityParity(tester);
    expect(summary.length,11);
  });
  testWidgets('text variants use the host theme and heading semantics', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AppMixerA2UI(subscribe:subscribe,onError:errors.add))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['heading','h2','h3','h4','h5','body','explicitBody','caption']},
      {'id':'heading','component':'Text','text':'Heading','variant':'h1'},
      {'id':'h2','component':'Text','text':'Heading 2','variant':'h2'},
      {'id':'h3','component':'Text','text':'Heading 3','variant':'h3'},
      {'id':'h4','component':'Text','text':'Heading 4','variant':'h4'},
      {'id':'h5','component':'Text','text':'Heading 5','variant':'h5'},
      {'id':'body','component':'Text','text':'Body'},
      {'id':'explicitBody','component':'Text','text':'Explicit body','variant':'body'},
      {'id':'caption','component':'Text','text':'Caption','variant':'caption'}
    ]}));
    await tester.pump();
    final theme=Theme.of(tester.element(find.text('Heading'))).textTheme;
    expect(tester.widget<Text>(find.text('Heading')).style,theme.bodyMedium!.copyWith(fontSize:32,fontWeight:FontWeight.bold));
    expect(tester.widget<Text>(find.text('Body')).style,theme.bodyMedium!.copyWith(fontSize:16));
    expect(tester.widget<Text>(find.text('Explicit body')).style,theme.bodyMedium!.copyWith(fontSize:16));
    expect(tester.widget<Text>(find.text('Caption')).style,theme.bodyMedium!.copyWith(fontSize:13.33));
    for(final entry in {'Heading 2':24.0,'Heading 3':18.72,'Heading 4':16.0,'Heading 5':13.28}.entries){final style=tester.widget<Text>(find.text(entry.key)).style;expect(style?.fontSize,entry.value);expect(style?.fontWeight,FontWeight.bold);}
    final headingSemantics=tester.widget<Semantics>(find.ancestor(of:find.text('Heading'),matching:find.byType(Semantics)).first);
    expect(headingSemantics.properties.header,isTrue);
    expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });

  testWidgets('heading-styled button labels do not expose a heading', (tester) async {
    final semantics=tester.ensureSemantics();
    try {
      late void Function(Object?) receive;final errors=<Object>[],actions=<Map<String,dynamic>>[];
      VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
      await tester.pumpWidget(MaterialApp(home:Scaffold(body:AppMixerA2UI(subscribe:subscribe,onError:errors.add,onAction:actions.add))));
      receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
      receive(message('updateComponents',{'surfaceId':'main','components':[
        {'id':'root','component':'Button','child':'nested','action':{'event':{'name':'go'}}},
        {'id':'nested','component':'Column','children':['heading']},
        {'id':'heading','component':'Text','text':'Continue','variant':'h2'}
      ]}));
      await tester.pump();final label=find.text('Continue');
      final widget=tester.widget<Text>(label);expect(widget.style?.fontSize,24);expect(widget.style?.fontWeight,FontWeight.bold);
      final labelSemantics=tester.widget<Semantics>(find.ancestor(of:label,matching:find.byType(Semantics)).first);
      expect(labelSemantics.properties.header,isFalse);expect(labelSemantics.properties.headingLevel,isNull);
      final button=tester.getSemantics(find.byType(TextButton)).getSemanticsData();expect(button.flagsCollection.isButton,isTrue);expect(button.flagsCollection.isHeader,isFalse);expect(button.label,'Continue');
      receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'nested','component':'Row','children':['heading']}]}));await tester.pump();
      final rowButton=tester.getSemantics(find.byType(TextButton)).getSemanticsData();expect(rowButton.flagsCollection.isButton,isTrue);expect(rowButton.flagsCollection.isHeader,isFalse);expect(rowButton.label,'Continue');
      await tester.tap(find.byType(TextButton));await tester.pump();expect((actions.single['action'] as Map)['name'],'go');expect(errors,isEmpty);
    } finally {semantics.dispose();}
  });

  testWidgets('text retains host font and color and respects text scaling', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(theme:ThemeData(textTheme:const TextTheme(bodyMedium:TextStyle(fontFamily:'serif',color:Colors.purple))),home:MediaQuery(data:const MediaQueryData(textScaler:TextScaler.linear(1.5)),child:Scaffold(body:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Text','text':'Accessible','variant':'h2'}]}));
    await tester.pump();final text=tester.widget<Text>(find.text('Accessible'));expect(text.style?.fontFamily,'serif');expect(text.style?.color,Colors.purple);expect(text.style?.fontSize,24);expect(MediaQuery.textScalerOf(tester.element(find.text('Accessible'))).scale(24),36);expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });

  testWidgets('stretch layouts render text and input in bounded and nested axes', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','align':'stretch','children':['heading','row']},
      {'id':'heading','component':'Text','text':'Heading'},
      {'id':'row','component':'Row','align':'stretch','children':['field','label']},
      {'id':'field','component':'TextField','label':'Name','value':{'path':'/name'}},
      {'id':'label','component':'Text','text':'Label'}
    ]}));
    await tester.pump();expect(tester.takeException(),isNull);expect(find.text('Heading'),findsOneWidget);
    await tester.enterText(find.byType(TextField),'Ada');await tester.pump();expect(tester.takeException(),isNull);expect(errors,isEmpty);
  });
  testWidgets('long text in a row wraps within bounded width', (tester) async {
    late void Function(Object?) receive;VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[],text='A long label that needs to wrap so the row remains within the available width';
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Align(alignment:Alignment.topLeft,child:SizedBox(width:180,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add))))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Row','children':['label','field']},{'id':'label','component':'Text','text':text},{'id':'field','component':'TextField','label':'Name','value':{'path':'/name'}}]}));
    await tester.pump();expect(tester.takeException(),isNull);expect(tester.getSize(find.text(text)).width,lessThanOrEqualTo(180));expect(tester.getSize(find.text(text)).height,greaterThan(20));await tester.enterText(find.byType(TextField),'Ada');await tester.pump();expect(tester.takeException(),isNull);expect(errors,isEmpty);
  });
  testWidgets('long row buttons remain within bounds and dispatch actions', (tester) async {
    late void Function(Object?) receive;VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[],actions=<Map<String,dynamic>>[],label='A long button label that wraps in a narrow row';
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Align(alignment:Alignment.topLeft,child:SizedBox(width:240,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add,onAction:actions.add))))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Row','children':['field','button']},{'id':'field','component':'TextField','label':'Name','value':{'path':'/name'}},{'id':'button','component':'Button','child':'label','action':{'event':{'name':'save','context':{'name':{'path':'/name'}}}}},{'id':'label','component':'Text','text':label}]}));
    await tester.pump();expect(tester.takeException(),isNull);await tester.enterText(find.byType(TextField),'Ada');await tester.pump();await tester.tap(find.byType(TextButton));await tester.pump();expect(tester.takeException(),isNull);expect(actions.length,1);expect((actions.single['action'] as Map)['context'],{'name':'Ada'});expect(errors,isEmpty);
  });
  testWidgets('default cross-axis alignment stretches column and row children', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['wide','short','row']},
      {'id':'wide','component':'Text','text':'A much wider label'},
      {'id':'short','component':'Text','text':'Short'},
      {'id':'row','component':'Row','children':['tall','small']},
      {'id':'tall','component':'Text','text':'Tall','variant':'h1'},
      {'id':'small','component':'Text','text':'Small'}
    ]}));
    await tester.pump();
    expect(tester.getSize(find.text('Short')).width,tester.getSize(find.text('A much wider label')).width);
    expect(tester.getSize(find.text('Small')).height,tester.getSize(find.text('Tall')).height);
    expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('root layouts fill bounded width and apply horizontal alignment', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Center(child:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add))))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Row','align':'start','justify':'spaceBetween','children':['left','right']},
      {'id':'left','component':'Text','text':'Left'},
      {'id':'right','component':'Text','text':'Right'}
    ]}));
    await tester.pump();
    final rowRect=tester.getRect(componentBox('root')),leftRect=tester.getRect(find.text('Left')),rightRect=tester.getRect(find.text('Right'));
    expect(rowRect.width,300);expect(leftRect.left,rowRect.left);expect(rightRect.right,rowRect.right);
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['left','right']}
    ]}));
    await tester.pump();expect(tester.getSize(find.text('Left')).width,300);expect(tester.getSize(find.text('Right')).width,300);
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','align':'start','children':['left','right']}
    ]}));
    await tester.pump();expect(tester.getSize(find.text('Left')).width,lessThan(300));expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('external field updates preserve and bound the selected range', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateDataModel',{'surfaceId':'main','value':{'name':'Grace'}}));
    receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'TextField','label':'Name','value':{'path':'/name'}}]}));
    await tester.pump();await tester.showKeyboard(find.byType(TextField));
    final state=tester.state<EditableTextState>(find.byType(EditableText));
    state.widget.controller.selection=const TextSelection(baseOffset:4,extentOffset:1,isDirectional:true);
    receive(message('updateDataModel',{'surfaceId':'main','path':'/name','value':'Grace Hopper'}));await tester.pump();
    expect(state.widget.controller.text,'Grace Hopper');
    expect(state.widget.controller.selection,const TextSelection(baseOffset:4,extentOffset:1,isDirectional:true));
    expect(state.widget.focusNode.hasFocus,isTrue);
    receive(message('updateDataModel',{'surfaceId':'main','path':'/name','value':'Hi'}));await tester.pump();
    expect(state.widget.controller.text,'Hi');
    expect(state.widget.controller.selection,const TextSelection(baseOffset:2,extentOffset:1,isDirectional:true));
    expect(state.widget.focusNode.hasFocus,isTrue);expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('external updates do not interrupt input composition', verifyInputComposition);
  testWidgets('rebinding a field does not carry composition into another model path', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateDataModel',{'surfaceId':'main','value':{'old':'Original','new':'Target'}}));
    receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Column','children':['field','old','new']},{'id':'field','component':'TextField','label':'Name','value':{'path':'/old'}},{'id':'old','component':'Text','text':{'path':'/old'}},{'id':'new','component':'Text','text':{'path':'/new'}}]}));
    await tester.pump();await tester.showKeyboard(find.byType(TextField));final previous=tester.state<EditableTextState>(find.byType(EditableText));
    previous.updateEditingValue(const TextEditingValue(text:'Draft',selection:TextSelection.collapsed(offset:5),composing:TextRange(start:0,end:5)));await tester.pump();
    receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'field','component':'TextField','label':'Name','value':{'path':'/new'}}]}));await tester.pump();
    final current=tester.state<EditableTextState>(find.byType(EditableText));expect(current,isNot(same(previous)));expect(previous.mounted,isFalse);expect(current.textEditingValue.text,'Target');expect(find.text('Original'),findsOneWidget);expect(find.text('Target'),findsNWidgets(2));
    await tester.enterText(find.byType(TextField),'Updated');await tester.pump();expect(find.text('Original'),findsOneWidget);expect(find.text('Updated'),findsNWidgets(2));expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('incremental sibling insertion and reordering preserve field editing state', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateDataModel',{'surfaceId':'main','value':{'name':'Grace'}}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['later','group']},
      {'id':'group','component':'Column','children':['field']},
      {'id':'field','component':'TextField','label':'Name','value':{'path':'/name'}}
    ]}));
    await tester.pump();await tester.showKeyboard(find.byType(TextField));
    final state=tester.state<EditableTextState>(find.byType(EditableText));
    state.updateEditingValue(const TextEditingValue(text:'Grace',selection:TextSelection.collapsed(offset:2)));
    await tester.pump();expect(state.widget.focusNode.hasFocus,isTrue);
    receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'later','component':'Text','text':'Loaded'}]}));
    await tester.pump();
    expect(find.text('Loaded'),findsOneWidget);expect(tester.state<EditableTextState>(find.byType(EditableText)),same(state));
    expect(state.widget.focusNode.hasFocus,isTrue);expect(state.textEditingValue.selection.baseOffset,2);
    receive(message('updateComponents',{'surfaceId':'main','components':[{'id':'root','component':'Column','children':['group','later']}]}));
    await tester.pump();
    expect(tester.state<EditableTextState>(find.byType(EditableText)),same(state));
    expect(state.widget.focusNode.hasFocus,isTrue);expect(state.textEditingValue.selection.baseOffset,2);
    expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('surface removal and recreation preserve editing isolation', verifySurfaceEditingIdentity);
  testWidgets('repeated component references keep distinct widget keys', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['field','field']},
      {'id':'field','component':'TextField','label':'Name','value':{'path':'/name'}}
    ]}));
    await tester.pump();expect(find.byType(TextField),findsNWidgets(2));
    await tester.enterText(find.byType(TextField).first,'Ada');await tester.pump();
    expect(tester.widgetList<EditableText>(find.byType(EditableText)).map((field)=>field.controller.text),['Ada','Ada']);
    expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('deep same-axis stretch layouts render and preserve loose sizing', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    for(final kind in ['Column','Row']) {
      final components=<Map<String,dynamic>>[];
      for(var i=0;i<12;i++){components.add({'id':i==0?'root':'n$i','component':kind,'children':[i==11?'leaf':'n${i+1}']});}
      components.add({'id':'leaf','component':'Text','text':'Deep $kind'});
      receive(message('updateComponents',{'surfaceId':'main','components':components}));
      await tester.pump();
      expect(find.text('Deep $kind'),findsOneWidget);
      expect(tester.takeException(),isNull);
    }
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','align':'center','children':['inner']},
      {'id':'inner','component':'Column','children':['wide','short']},
      {'id':'wide','component':'Text','text':'A wider label'},
      {'id':'short','component':'Text','text':'Short'}
    ]}));
    await tester.pump();
    expect(tester.getSize(find.text('Short')).width,tester.getSize(find.text('A wider label')).width);
    expect(tester.getSize(find.text('Short')).width,lessThan(300));
    expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('shows deeply nested rows and columns, and lays them out quickly', verifyDeepNesting, timeout:const Timeout(Duration(seconds:60)));
  testWidgets('fields and progress bars keep a usable width in every layout', verifyControlWidths);
  test('the device copy of the layout reference matches the shared fixture', () {
    expect(jsonDecode(dimensionsFixtureJson),jsonDecode(File('test/fixtures/dimensions.json').readAsStringSync()));
  });
  testWidgets('places every component of the shared layout reference as the browser does', (tester) async {
    expect(await expectDimensionParity(tester),greaterThan(200));
  });
  testWidgets('a text or button at the root starts at the edge of its host', (tester) async {
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    for(final direction in TextDirection.values) {for(final kind in ['Text','Button']) {
      await tester.pumpWidget(MaterialApp(key:UniqueKey(),home:Scaffold(body:Center(child:SizedBox(width:300,child:Directionality(textDirection:direction,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add)))))));
      receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
      receive(message('updateComponents',{'surfaceId':'main','components':[
        if(kind=='Button') {'id':'root','component':'Button','child':'label','action':{'event':{'name':'save'}}},
        {'id':kind=='Button'?'label':'root','component':'Text','text':'Hello'}
      ]}));
      await tester.pump();
      final host=tester.getRect(find.byType(AppMixerA2UI)),root=tester.getRect(kind=='Button'?find.byType(TextButton):find.text('Hello'));
      expect(host.width,300);expect(root.width,lessThan(200));
      expect(direction==TextDirection.ltr?root.left:root.right,direction==TextDirection.ltr?host.left:host.right,reason:'$kind $direction');
    }}
    expect(errors,isEmpty);expect(tester.takeException(),isNull);
  });
  testWidgets('an empty text takes no room and is no heading', (tester) async {
    final semantics=tester.ensureSemantics();
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:AppMixerA2UI(subscribe:subscribe,onError:errors.add))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Column','children':['title','next']},
      {'id':'title','component':'Text','variant':'h1','text':{'path':'/title'}},
      {'id':'next','component':'Text','text':'Next'}
    ]}));
    await tester.pump();
    expect(tester.getSize(componentBox('title')).height,0);
    expect(find.byWidgetPredicate((widget)=>widget is Semantics && widget.properties.header==true),findsNothing);
    receive(message('updateDataModel',{'surfaceId':'main','path':'/title','value':'Loaded'}));await tester.pump();
    expect(tester.getSize(componentBox('title')).height,greaterThan(20));
    expect(tester.getSemantics(find.text('Loaded')).getSemanticsData().flagsCollection.isHeader,isTrue);
    expect(errors,isEmpty);expect(tester.takeException(),isNull);semantics.dispose();
  });
  testWidgets('a row lets an extension that measures itself during layout take the width it needs', (tester) async {
    final registry=FlutterComponentRegistry()..register('self-measuring',(context,props)=>LayoutBuilder(builder:(context,constraints)=>const SizedBox(width:70,height:40)),(component)=>true);
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback){receive=callback;return null;}
    final errors=<Object>[];
    await tester.pumpWidget(MaterialApp(home:Scaffold(body:Align(alignment:Alignment.topLeft,child:SizedBox(width:300,child:AppMixerA2UI(subscribe:subscribe,onError:errors.add,extensions:registry))))));
    receive(message('createSurface',{'surfaceId':'main','catalogId':appMixerCatalog}));
    receive(message('updateComponents',{'surfaceId':'main','components':[
      {'id':'root','component':'Row','children':['chart','text']},
      {'id':'chart','component':'self-measuring'},
      {'id':'text','component':'Text','text':'A text that has to give up some of its width beside the chart'}
    ]}));
    await tester.pump();
    expect(tester.takeException(),isNull);expect(errors,isEmpty);
    expect(tester.getSize(componentBox('chart')).width,70);
    expect(tester.getRect(componentBox('text')).left,70);expect(tester.getRect(componentBox('text')).right,closeTo(300,0.01));
  });

}
