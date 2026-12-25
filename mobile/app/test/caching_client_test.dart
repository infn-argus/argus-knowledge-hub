import 'dart:async';
import 'dart:convert';

import 'package:argus_field/core/local_store.dart';
import 'package:argus_field/data/caching_client.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

void main() {
  late MemoryLocalStore store;
  late bool offline;
  late int status;
  late String scope;
  CachingClient client({Duration retention = const Duration(days: 7)}) => CachingClient(
        MockClient((req) async {
          if (offline) throw http.ClientException('down', req.url);
          return http.Response('{"uid":"a1"}', status, headers: {'content-type': 'application/json'});
        }),
        store,
        retention: retention,
        scope: () => scope,
      );

  setUp(() {
    store = MemoryLocalStore();
    offline = false;
    status = 200;
    scope = 'ws1|alice';
  });

  test('a record read once is served offline, labelled as a saved copy', () async {
    final c = client();
    await c.get(Uri.parse('https://a/v1/assets/a1'));
    offline = true;
    final r = await c.get(Uri.parse('https://a/v1/assets/a1'));
    expect(jsonDecode(r.body)['uid'], 'a1');
    expect(r.headers[CachingClient.offlineHeader], isNotNull);
  });

  test('says whether a copy is here that would be served without a network', () async {
    final c = client(), a = Uri.parse('https://a/v1/assets/a1');
    expect(await c.holds(a), isFalse);
    await c.get(a);
    expect(await c.holds(a), isTrue);
    scope = 'ws1|bob';
    expect(await c.holds(a), isFalse, reason: "another person's");
    scope = 'ws1|alice';
    expect(await client(retention: Duration.zero).holds(a), isFalse, reason: 'past the retention');
  });

  test('what arrives after its reader has left is not kept', () async {
    final sent = Completer<void>(), answer = Completer<http.Response>();
    final c = CachingClient(MockClient((_) { sent.complete(); return answer.future; }), store, retention: const Duration(days: 7), scope: () => scope);
    final reading = c.get(Uri.parse('https://a/v1/plans/p1/image'));
    await sent.future;
    scope = 'null|null'; // signed out: what was kept is wiped
    answer.complete(http.Response('a picture', 200));
    expect((await reading).body, 'a picture');
    expect(store.data.keys.where((k) => k.startsWith(CachingClient.prefix)), isEmpty);
  });

  group("a plan's 3D", () {
    final scene = Uri.parse('https://a/v1/plans/p1/scene3d'), other = Uri.parse('https://a/v1/plans/p2/scene3d');
    Uri blob(String c) => Uri.parse('https://a/v1/geometry/blobs/${c * 64}');
    late List<http.Request> asked;
    late String version, may;
    late Set<String> gone;
    CachingClient plans({int maxBytes = 1 << 20}) => CachingClient(
          MockClient((req) async {
            if (offline) throw http.ClientException('down', req.url);
            asked.add(req);
            final headers = {'content-type': 'application/json', 'etag': '"$version"', if (may.isNotEmpty) 'x-argus-scope': may};
            if (gone.contains(req.url.path)) return http.Response('{}', 404);
            if (req.headers['if-none-match'] == '"$version"') return http.Response('', 304, headers: headers);
            return http.Response('{"v":"$version","asset":"sha256:${'b' * 64}"}', 200, headers: headers);
          }),
          store,
          retention: const Duration(days: 7),
          scope: () => scope,
          maxBytes: maxBytes,
        );
    setUp(() {
      asked = [];
      version = 'one';
      may = 'x1';
      gone = {};
    });

    test('is shown offline, and with a network fetched again only when it changed', () async {
      final c = plans();
      await c.get(scene);
      final same = await c.get(scene);
      may = 'x2'; // and dropped with a change of what the person may do, unless the server just said it is theirs
      expect((await c.get(scene)).statusCode, 200);
      expect(asked.last.headers['if-none-match'], '"one"');
      expect((same.statusCode, jsonDecode(same.body)['v'], same.headers[CachingClient.offlineHeader]), (200, 'one', null));
      version = 'two';
      expect(jsonDecode((await c.get(scene)).body)['v'], 'two');
      offline = true;
      final kept = await c.get(scene);
      expect(jsonDecode(kept.body)['v'], 'two');
      expect(kept.headers[CachingClient.offlineHeader], isNotNull);
    });

    test('goes with the models only it was drawn with when it may no longer be seen', () async {
      final c = plans();
      final image = scene.resolve('image');
      for (final u in [scene, image, blob('b'), blob('c')]) {
        await c.get(u);
      }
      gone = {scene.path};
      expect((await c.get(scene)).statusCode, 404);
      offline = true;
      await expectLater(c.get(scene), throwsA(isA<http.ClientException>()));
      await expectLater(c.get(image), throwsA(isA<http.ClientException>()));
      await expectLater(c.get(blob('b')), throwsA(isA<http.ClientException>()));
      expect((await c.get(blob('c'))).statusCode, 200);
    });

    test('a change in what the person may do drops every copy, also after a restart, before anything is shown', () async {
      await plans().get(scene);
      await plans().get(other);
      may = 'x2';
      await plans().get(Uri.parse('https://a/v1/hub/search?q=pump')); // any answer tells it
      offline = true;
      await expectLater(plans().get(scene), throwsA(isA<http.ClientException>()));
      await expectLater(plans().get(other), throwsA(isA<http.ClientException>()));
    });

    test('another workspace, or an answer that does not tell, drops nothing', () async {
      final c = plans();
      await c.get(scene, headers: {'X-Workspace-Id': 'w1'});
      may = 'other';
      await c.get(Uri.parse('https://a/v1/me'));
      may = '';
      await c.get(Uri.parse('https://a/v1/hub/search?q=x'), headers: {'X-Workspace-Id': 'w1'});
      offline = true;
      expect((await c.get(scene)).statusCode, 200);
    });

    test('what is too large is shown but not kept', () async {
      final c = plans(maxBytes: 10);
      expect((await c.get(scene)).statusCode, 200);
      expect(await store.readPrefix(CachingClient.prefix), isEmpty);
    });
  });

  test('searches and lookups are never kept', () async {
    final c = client();
    await c.get(Uri.parse('https://a/v1/hub/search?q=pump'));
    await c.get(Uri.parse('https://a/v1/lookup/SN-1'));
    expect(await store.readPrefix(CachingClient.prefix), isEmpty);
    offline = true;
    await expectLater(c.get(Uri.parse('https://a/v1/hub/search?q=pump')), throwsA(isA<http.ClientException>()));
  });

  test('a record that is gone, or no longer visible, leaves the device', () async {
    final c = client();
    await c.get(Uri.parse('https://a/v1/assets/a1'));
    status = 404;
    await c.get(Uri.parse('https://a/v1/assets/a1'));
    offline = true;
    await expectLater(c.get(Uri.parse('https://a/v1/assets/a1')), throwsA(isA<http.ClientException>()));
  });

  test('a copy older than the retention is not served', () async {
    await client().get(Uri.parse('https://a/v1/assets/a1'));
    offline = true;
    final expired = client(retention: Duration.zero);
    await expectLater(expired.get(Uri.parse('https://a/v1/assets/a1')), throwsA(isA<http.ClientException>()));
    expect(await store.readPrefix(CachingClient.prefix), isEmpty);
  });

  test("another person's or workspace's copies are not served", () async {
    final c = client();
    await c.get(Uri.parse('https://a/v1/assets/a1'));
    scope = 'ws1|bob';
    offline = true;
    await expectLater(c.get(Uri.parse('https://a/v1/assets/a1')), throwsA(isA<http.ClientException>()));
  });

  group('fresh copies', () {
    late int calls;
    CachingClient freshClient() => CachingClient(
          MockClient((req) async {
            calls++;
            return http.Response('{"uid":"a1","n":$calls}', 200, headers: {'content-type': 'application/json'});
          }),
          store,
          retention: const Duration(days: 7),
          scope: () => scope,
          fresh: const Duration(minutes: 1),
        );

    setUp(() => calls = 0);

    test('what was just read is shown again without asking ARGUS', () async {
      final c = freshClient();
      await c.get(Uri.parse('https://a/v1/assets/a1'));
      final again = await c.get(Uri.parse('https://a/v1/assets/a1'));
      expect(calls, 1);
      expect(jsonDecode(again.body)['n'], 1);
      expect(again.headers[CachingClient.offlineHeader], isNull, reason: 'fresh, not an offline copy');
    });

    test('a change sent from here makes every earlier copy stale', () async {
      final c = freshClient();
      await c.get(Uri.parse('https://a/v1/assets/a1'));
      await c.put(Uri.parse('https://a/v1/assets/a1'), body: '{}');
      final after = await c.get(Uri.parse('https://a/v1/assets/a1'));
      expect(calls, 3);
      expect(jsonDecode(after.body)['n'], 3, reason: 'what the person just changed is never hidden');
    });

    test('what is never kept is never served fresh either', () async {
      final c = freshClient();
      await c.get(Uri.parse('https://a/v1/hub/search?q=x'));
      await c.get(Uri.parse('https://a/v1/hub/search?q=x'));
      expect(calls, 2);
    });
  });

  test('the oldest copies go first when there are too many', () async {
    final c = CachingClient(
      MockClient((req) async => http.Response('{}', 200, headers: {'content-type': 'application/json'})),
      store,
      retention: const Duration(days: 7),
      scope: () => scope,
      maxEntries: 2,
    );
    for (final id in ['a1', 'a2', 'a3']) {
      await c.get(Uri.parse('https://a/v1/assets/$id'));
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    expect((await store.stamps(CachingClient.prefix)).length, 2);
  });
}
