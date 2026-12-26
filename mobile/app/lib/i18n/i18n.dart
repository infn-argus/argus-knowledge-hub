/// The app's languages, in the web's way (docs/languages.md): the English text stays where it is used and is the key
/// of its translation in assets/i18n/<language>.json.
///
///   tr('Open tickets')                              a text
///   tr('{n} of {total} done', {'n': n, …})          with values in it, wherever the language puts them
///   trn(n, '{n} ticket', '{n} tickets')             one or several ({n} is the number, written as here)
///   msg('Asset')                                    marks a text kept in a constant map or list made before the
///                                                   language is known; tr(THAT) shows it
///   word('in_progress')                             a word of a fixed vocabulary: a state, a priority
///   builtIn('Ion Pump')                             a type, a field, a relation that ARGUS ships (names.it.json, the
///                                                   same file as the web's)
///
/// A text a language does not have is shown in English. What people write is never translated.
library;

import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:intl/intl.dart';

/// The languages the app has, by their own name.
const languages = {'en': 'English', 'it': 'Italiano'};

/// Where the person's choice is kept on the device.
const languageKey = 'argus.pref.language';

String _current = 'en';
Map<String, Object?> _texts = const {};
Map<String, Object?> _names = const {};

String get language => _current;

/// What the app is shown in when the person chose [chosen] (null: as the phone).
String languageFor(String? chosen) {
  if (languages.containsKey(chosen)) return chosen!;
  final phone = WidgetsBinding.instance.platformDispatcher.locale.languageCode;
  return languages.containsKey(phone) ? phone : 'en';
}

/// Loads a language's texts. Without them the app still opens, in English.
Future<void> loadLanguage(String code) async {
  if (code == _current) return;
  if (code == 'en' || !languages.containsKey(code)) {
    _texts = const {};
    _names = const {};
    _current = 'en';
  } else {
    try {
      final texts = await rootBundle.loadString('assets/i18n/$code.json');
      final names = await rootBundle.loadString('assets/i18n/names.$code.json');
      _texts = jsonDecode(texts) as Map<String, Object?>;
      _names = jsonDecode(names) as Map<String, Object?>;
      _current = code;
    } catch (_) {
      return; // stays in the language it was in
    }
  }
  await initializeDateFormatting(_current);
}

String _fill(String text, Map<String, Object?>? values) => values == null
    ? text
    : text.replaceAllMapped(RegExp(r'\{(\w+)\}'), (m) => values.containsKey(m[1]) ? '${values[m[1]] ?? ''}' : m[0]!);

String msg(String text) => text;

String tr(String text, [Map<String, Object?>? values]) {
  final t = _texts[text];
  return _fill(t is String ? t : text, values);
}

String trn(int n, String one, String other, [Map<String, Object?>? values]) {
  final t = _texts[other];
  final text = switch (t) {
    final String s => s,
    {'one': final String a, 'other': final String b} => n == 1 ? a : b,
    _ => n == 1 ? one : other,
  };
  return _fill(text, {'n': n, ...?values});
}

/// A word of a fixed vocabulary as the records hold it ("in_progress", "Closed"). A workspace's own stays as written.
String word(String value) {
  final said = value.replaceAll('_', ' ');
  final same = tr(said);
  if (same != said || said.isEmpty) return same;
  final low = said.toLowerCase(), t = tr(low);
  return t == low ? said : (said[0] == low[0] ? t : upperFirst(t));
}

/// A name ARGUS's own packages give, also with a unit or a note in brackets: "Pumping speed (l/s)".
String builtIn(String name) {
  String? has(String k) => _names[k] is String ? _names[k]! as String : null;
  final whole = has(name.trim());
  if (whole != null) return whole;
  final m = RegExp(r'^(.+?)( \(.+\))$').firstMatch(name);
  if (m != null && has(m[1]!) != null) return '${has(m[1]!)}${m[2]}';
  return has(name.replaceAll('-', ' ')) ?? name;
}

/// What stands under a record's name: its type, or its state, whichever ARGUS gave.
String builtInOrWord(String value) {
  final name = builtIn(value);
  return name == value ? word(value) : name;
}

/// A relation or a field by its stored name ("powered_by"): as ARGUS's packages call it, or its words.
String builtInKey(String key) {
  final said = key.replaceAll('_', ' ');
  for (final k in [key, said, upperFirst(said)]) {
    final t = builtIn(k);
    if (t != k) return k == said || k == key ? t : lowerFirst(t);
  }
  return word(said);
}

String upperFirst(String s) => s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);
String lowerFirst(String s) => s.isEmpty ? s : s[0].toLowerCase() + s.substring(1);

/// A day: 2026-12-14 in English, "14 dic 2026" in Italian.
String shownDay(DateTime d) => _current == 'en'
    ? '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}'
    : DateFormat.yMMMd(_current).format(d);

/// A month: 2026-12 in English, "dicembre 2026" in Italian.
String shownMonth(DateTime d) =>
    _current == 'en' ? '${d.year}-${d.month.toString().padLeft(2, '0')}' : DateFormat.yMMMM(_current).format(d);

String shownTime(DateTime d) => '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';

/// Everything on screen is written again after the language changed, keeping where the person was.
void rewriteAll(BuildContext context) {
  void again(Element e) {
    e.markNeedsBuild();
    e.visitChildren(again);
  }

  (context as Element).visitChildren(again);
}
