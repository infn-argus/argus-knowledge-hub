import 'dart:convert';
import 'dart:io';

import 'package:argus_field/scene/ways.dart';
import 'package:flutter_test/flutter_test.dart';

/// What `GET /v1/plans/{uid}/ways/kept` gave, and what `GET /v1/routes` answered there and then
/// (backend/tests/test_ways.py writes both).
final _file = (jsonDecode(File('../../docs/scene/fixtures/routes.kept.json').readAsStringSync()) as Map).cast<String, Object?>();
Map<String, Object?> _kept() => (jsonDecode(jsonEncode(_file['kept'])) as Map).cast<String, Object?>();

/// Equal, numbers to 5 cm; only what the app shows of a way is compared.
void _same(Object? got, Object? want, String where) {
  if (want is Map) {
    for (final k in want.keys) {
      if (where.contains('.by[') && (k == 'at' || k == 'key')) continue;
      _same((got as Map?)?[k], want[k], '$where.$k');
    }
  } else if (want is List) {
    expect((got as List?)?.length, want.length, reason: '$where: $got instead of $want');
    for (var i = 0; i < want.length; i++) {
      _same(got![i], want[i], '$where[$i]');
    }
  } else if (want is num) {
    expect(got, closeTo(want, 0.051), reason: where);
  } else {
    expect(got, want, reason: where);
  }
}

void main() {
  final answers = (_file['answers']! as List).cast<Map>();

  test('a device finds the ways the server finds, and says the same of them', () {
    final ways = KeptWays(_kept());
    expect(answers.length, 24);
    for (final a in answers) {
      final got = ways.answer(from: a['from'] as String, to: a['to'] as String, stepFree: a['step_free'] as bool, today: '2026-06-01');
      _same(got, a['answer'], '${a['from']} to ${a['to']}${a['step_free'] == true ? ' without steps' : ''}');
    }
  });

  test('a way closed until a day opens the day after, with no network', () {
    final m = _kept();
    final ground = (m['plans']! as List).first as Map;
    for (final e in (ground['edges'] as List).cast<Map>()) {
      e['closed'] = true;
      e['closed_until'] = '2026-06-10';
    }
    final ways = KeptWays(m);
    bool found(String today) => ways.route(from: 'Gun R', to: 'Pump R', stepFree: false, today: today).found;
    expect((found('2026-06-10'), found('2026-06-11')), (false, true));
  });

  test('what is not kept is said', () {
    final r = KeptWays(_kept()).route(from: 'Gun R', to: 'nobody', stepFree: false, today: '2026-06-01');
    expect(r.found, isFalse);
    expect(r.reason, contains('not on the floor plans kept on this device'));
    expect(KeptWays(const {}).isEmpty, isTrue);
  });
}
