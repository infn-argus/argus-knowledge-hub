import 'package:argus_field/i18n/i18n.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_server.dart';
import 'harness.dart';

/// The app in Italian: chosen in the settings, kept, told to ARGUS, and shown on the screens people use most.
Future<Running> _italian(WidgetTester tester) async {
  await tester.runAsync(() => loadLanguage('it')); // the texts are read from the app's files
  return start(tester, stored: {...signedIn, languageKey: 'it'}, prepare: (s) => s.serveOverview = true);
}

/// The texts are read from the app's files, in real time.
Future<void> _choose(WidgetTester tester, String name) async {
  await tester.tap(find.text(name));
  await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 300)));
  await tester.pumpAndSettle();
}

void main() {
  tearDown(() => loadLanguage('en'));

  testWidgets('the first screen, the menu and the settings are in Italian', (tester) async {
    final r = await _italian(tester);
    for (final t in ['Inizio', 'Esplora', 'Lavoro', 'Documenti', 'Chiedi']) {
      expect(find.text(t), findsWidgets, reason: t);
    }
    expect(find.text('Segnala un problema'), findsOneWidget);
    await r.tap('nav-menu');
    for (final t in ['Cambia area di lavoro', 'Notifiche', 'Da inviare', 'Da controllare', 'Impostazioni', 'Guida', 'Esci']) {
      expect(find.text(t), findsWidgets, reason: t);
    }
    await r.tap('drawer-settings');
    expect(find.text('Come il telefono'), findsWidgets);
    expect(r.server.requests.last.headers['X-ARGUS-Language'], 'it', reason: 'ARGUS answers in Italian too');
  });

  testWidgets('the language chosen in the settings is seen at once, and kept', (tester) async {
    final r = await start(tester);
    await r.tap('nav-menu');
    await r.tap('drawer-settings');
    expect(find.text('Settings'), findsWidgets);
    await _choose(tester, 'Italiano');
    expect(find.text('Impostazioni'), findsWidgets);
    expect(find.text('Settings'), findsNothing);
    expect(Localizations.localeOf(tester.element(find.byKey(const Key('settings-language')))).languageCode, 'it',
        reason: 'the calendar and the clock follow');
    await tester.tap(find.byType(BackButton));
    await tester.pumpAndSettle();
    expect(find.text('Segnala un problema'), findsOneWidget, reason: 'what was already drawn is written again');
    await r.go('/settings');
    await _choose(tester, 'English');
    expect(find.text('Settings'), findsOneWidget);
  });

  testWidgets('the screens open in Italian, nothing cut and no English left', (tester) async {
    final r = await _italian(tester);
    for (final path in ['/', '/assets', '/tickets', '/ticket/$ticketUid', '/asset/$ionPumpUid', '/documents', '/graph',
        '/activities', '/reviews', '/outbox', '/inbox', '/overview', '/report/$ionPumpUid', '/documents/new', '/ticket/$ticketUid/edit', '/capture', '/acquire', '/query', '/ask',
        '/settings', '/workspace']) {
      await r.go(path);
      expect(tester.takeException(), isNull, reason: path);
      final shown = [for (final e in find.byType(Text).evaluate()) (e.widget as Text).data ?? ''];
      final english = shown.where((t) => !t.contains('currentUser()') && !t.contains(' AND ') && RegExp(
              r'\b(the|and|with|your|from|add|choose|search|nothing|save|cancel|edit|not|this|open|page)\b',
              caseSensitive: false).hasMatch(t));
      expect(english, isEmpty, reason: path);
    }
  });
}
