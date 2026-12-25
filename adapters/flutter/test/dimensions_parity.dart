import 'dart:convert';
import 'package:app_mixer_flutter/app_mixer_flutter.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'dimensions_fixture.dart';
import 'parity_scenario.dart';

/// Lays out every case of the shared layout reference and compares the place and size of each component with those that
/// the web renderer gave it in a browser, to one pixel. Returns how many components it compared.
/// Used by the VM and Chrome tests and by the Android and iOS device tests.
Future<int> expectDimensionParity(WidgetTester tester) async {
  final fixture = jsonDecode(dimensionsFixtureJson) as Map<String, dynamic>, width = (fixture['width'] as num).toDouble();
  final loader = FontLoader('Box');
  for (final font in (fixture['fonts'] as Map).values) {loader.addFont(Future.value(ByteData.sublistView(base64Decode(font as String))));}
  await tester.runAsync(loader.load);
  final differences = <String>[];
  var components = 0;
  for (final raw in fixture['cases'] as List) {
    final item = raw as Map<String, dynamic>, errors = <Object>[];
    late void Function(Object?) receive;
    VoidCallback? subscribe(void Function(Object?) callback) {receive = callback; return null;}
    await tester.pumpWidget(MaterialApp(
      key: UniqueKey(),
      theme: ThemeData(textTheme: const TextTheme(bodyMedium: TextStyle(fontFamily: 'Box', height: 1.5, letterSpacing: 0))),
      // The host is as wide as in the browser on every screen, and a larger system font does not change the reference.
      home: Scaffold(body: MediaQuery.withNoTextScaling(child: OverflowBox(alignment: Alignment.topLeft, minWidth: width, maxWidth: width, minHeight: 0, maxHeight: double.infinity,
        child: Directionality(textDirection: item['direction'] == 'rtl' ? TextDirection.rtl : TextDirection.ltr, child: AppMixerA2UI(subscribe: subscribe, onError: errors.add))))),
    ));
    receive({'version': 'v0.9.1', 'createSurface': {'surfaceId': 'main', 'catalogId': appMixerCatalog}});
    receive({'version': 'v0.9.1', 'updateComponents': {'surfaceId': 'main', 'components': item['components']}});
    await tester.pump();
    final error = tester.takeException();
    if (errors.isNotEmpty || error != null) {differences.add('${item['name']}: ${[...errors, error]}'); continue;}
    final host = tester.getTopLeft(find.byType(AppMixerA2UI));
    (item['rects'] as Map<String, dynamic>).forEach((id, value) {
      components++;
      final rect = tester.getRect(componentBox(id)).shift(-host), actual = [rect.left, rect.top, rect.width, rect.height], expected = (value as List).cast<num>();
      if ([for (var i = 0; i < 4; i++) (actual[i] - expected[i]).abs()].any((difference) => difference > 1)) {
        differences.add('${item['name']}: $id is at ${actual.map((value) => value.toStringAsFixed(1)).toList()}, in the browser at $expected');
      }
    });
  }
  expect(differences, isEmpty, reason: '${differences.length} differences:\n${differences.join('\n')}');
  return components;
}
