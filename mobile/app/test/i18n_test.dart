import 'dart:convert';
import 'dart:io';

import 'package:argus_field/i18n/i18n.dart';
import 'package:flutter_test/flutter_test.dart';

/// The texts of the app and their Italian: every text has one, none is left over, and a text put on the screen
/// without tr() is found here. See docs/languages.md.
Map<String, dynamic> _json(String path) => (jsonDecode(File(path).readAsStringSync()) as Map).cast<String, dynamic>();

final _literal = RegExp(r'''\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")''');

/// The text at [at], its adjacent parts joined, and where it ends; null when what is there is not a plain text.
(String?, int) _text(String src, int at) {
  final out = StringBuffer();
  var found = false;
  for (;;) {
    final m = _literal.matchAsPrefix(src, at);
    if (m == null) return (found ? out.toString() : null, at);
    out.write((m[1] ?? m[2]!).replaceAllMapped(RegExp(r'\\(.)'), (e) => e[1] == 'n' ? '\n' : e[1]!));
    found = true;
    at = m.end;
  }
}

Iterable<(String, String)> _sources() => Directory('lib')
    .listSync(recursive: true)
    .whereType<File>()
    .where((f) => f.path.endsWith('.dart') && !f.path.endsWith('i18n/i18n.dart'))
    .map((f) => (f.path, f.readAsStringSync()));

(Set<String>, Set<String>) _used() {
  final one = <String>{}, many = <String>{};
  for (final (path, src) in _sources()) {
    for (final m in RegExp(r'\b(?:tr|msg)\(').allMatches(src)) {
      final (t, _) = _text(src, m.end);
      if (t != null) one.add(t);
    }
    for (final m in RegExp(r'\btrn\(').allMatches(src)) {
      var depth = 0, i = m.end;
      while (depth > 0 || src[i] != ',') {
        if ('([{'.contains(src[i])) depth++;
        if (')]}'.contains(src[i])) depth--;
        i++;
      }
      final (a, end) = _text(src, i + 1);
      final (b, _) = _text(src, end + 1);
      if (a == null || b == null) throw StateError('$path: trn() takes its two texts as they are');
      many.add(b);
    }
  }
  return (one, many);
}

Set<String> _values(String t) => {for (final m in RegExp(r'\{(\w+)\}').allMatches(t)) m[1]!};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(() => loadLanguage('en'));

  final it = _json('assets/i18n/it.json');
  final (one, many) = _used();

  test('every text has its Italian, and none is left over', () {
    expect(({...one, ...many}).difference(it.keys.toSet()), isEmpty, reason: 'texts without Italian');
    expect(it.keys.toSet().difference({...one, ...many}), isEmpty, reason: 'Italian of texts no longer in the app');
  });

  test('the Italian keeps the values, and has both forms where a number asks for them', () {
    for (final e in it.entries) {
      expect(e.value is Map, many.contains(e.key), reason: e.key);
      final forms = e.value is Map ? (e.value as Map).values.cast<String>() : [e.value as String];
      for (final f in forms) {
        expect(f.trim(), isNotEmpty, reason: e.key);
        expect(_values(f), _values(e.key), reason: e.key);
      }
    }
  });

  test('no text goes on the screen without its translation', () {
    // The same in every language, and the destinations, which app_shell.dart shows with tr().
    const same = {'ARGUS Field', 'https://argus.example.org', 'Home', 'Explore', 'Work', 'Documents', 'Ask'};
    final plain = RegExp(r'''\b(?:Text|SectionHeader|Tooltip|EmptyState)\(\s*(?:const\s+)?(?=['"])'''
        r'''|\b(?:label|labelText|hintText|helperText|tooltip|title|subtitle|sub|message|semanticLabel):\s*(?=['"])''');
    final found = <String>[];
    for (final (path, src) in _sources()) {
      for (final m in plain.allMatches(src)) {
        final (t, _) = _text(src, m.end);
        // Without the values in it; from a value with quotes of its own on, the text is not followed.
        final said = (t ?? '').replaceAll(RegExp(r'\$\{[^}]*\}|\$\w+'), '').replaceAll(RegExp(r'\$\{.*', dotAll: true), '');
        if (RegExp(r'[A-Za-z]{3,}').hasMatch(said) && !same.contains(t)) found.add('$path: $t');
      }
    }
    expect(found, isEmpty);
  });

  test("the names of ARGUS's own types and fields are the web's", () {
    expect(File('assets/i18n/names.it.json').readAsStringSync(),
        File('../../webapp/src/i18n/names.it.json').readAsStringSync());
  });

  test('the language is the one chosen, else the phone\'s, else English', () {
    expect(languageFor('it'), 'it');
    expect(languageFor('xx'), 'en');
    expect(languageFor(null), 'en');
  });

  test('numbers, dates and words in Italian', () async {
    await loadLanguage('it');
    expect(language, 'it');
    expect(shownDay(DateTime(2026, 12, 14)), '14 dic 2026');
    expect(shownMonth(DateTime(2026, 12)), 'dicembre 2026');
    expect(trn(1, '{n} open ticket.', '{n} open tickets.'), '1 segnalazione aperta.');
    expect(trn(3, '{n} open ticket.', '{n} open tickets.'), '3 segnalazioni aperte.');
    expect(word('in_review'), 'in revisione');
    expect(word('Spare parts shelf'), 'Spare parts shelf', reason: 'a workspace\'s own word stays');
    expect(builtIn('Vacuum Pump'), isNot('Vacuum Pump'));
    await loadLanguage('en');
    expect(shownDay(DateTime(2026, 12, 14)), '2026-12-14');
    expect(tr('Sign out'), 'Sign out');
  });
}
