import 'package:argus_field/core/config.dart';
import 'package:argus_field/core/link_parser.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const host = 'argus.infn.it';
  ScanResult parse(String s) => parseScan(s, linkHost: host);

  test('an https link on the ARGUS host is followed as its path', () {
    final r = parse('https://argus.infn.it/position/b3bc26da-32af-4d88-9551-612592db3359');
    expect(r, isA<ArgusPath>());
    expect((r as ArgusPath).path, '/position/b3bc26da-32af-4d88-9551-612592db3359');
    expect((parse('https://ARGUS.infn.it/ticket/SPARC-123?x=1') as ArgusPath).path, '/ticket/SPARC-123');
  });

  test('a web link elsewhere is a label value to look up, never followed as a path', () {
    for (final s in [
      'https://evil.example/asset/1',
      'https://argus.infn.it.evil.example/asset/1',
      'https://argus@evil.example/asset/1',
      'http://argus.infn.it/asset/1',
      'https://www.pfeiffer-vacuum.com/p/HiPace80?sn=123456',
    ]) {
      expect((parse(s) as LabelValue).value, s, reason: s);
    }
    expect(foreignLinkHost('https://www.pfeiffer-vacuum.com/p?sn=1'), 'www.pfeiffer-vacuum.com');
    expect(foreignLinkHost('SPARC-1234'), isNull);
  });

  test('other schemes and scripts are refused', () {
    for (final s in [
      'https:no-host',
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'data:text/html,<script>1</script>',
      'tel:+390000000',
      'intent://scan/#Intent;scheme=zxing;end',
      'file:///etc/passwd',
    ]) {
      expect(parse(s), isA<Refused>(), reason: s);
    }
  });

  test('a record-less path on the ARGUS host is refused', () {
    expect(parse('https://argus.infn.it/admin'), isA<Refused>());
    expect(parse('https://argus.infn.it/'), isA<Refused>());
  });

  test('plain text is a label value to look up', () {
    expect((parse('  SPARC-1234 ') as LabelValue).value, 'SPARC-1234');
    expect((parse('S7C415E:POS:GUNSIP01') as LabelValue).value, 'S7C415E:POS:GUNSIP01');
    expect((parse('INV 0042') as LabelValue).value, 'INV 0042');
  });

  test('a bare ARGUS path is followed, other paths are labels', () {
    expect((parse('/asset/abc') as ArgusPath).path, '/asset/abc');
    expect(parse('/etc/passwd'), isA<LabelValue>());
  });

  test('empty, oversized and control-character labels are refused', () {
    expect(parse('   '), isA<Refused>());
    expect(parse('A' * 600), isA<Refused>());
    expect(parse('ABC\u0000DEF'), isA<Refused>());
  });

  test('labels printed with the earlier name of the hub still open their records; other hosts still do not', () {
    const old = 'argus-hub.90.147.174.30.myip.cloud.infn.it';
    ScanResult both(String s) => parseScan(s, linkHost: 'hub.argus.infn.it', alsoHosts: const [old]);
    expect((both('https://hub.argus.infn.it/asset/A-1') as ArgusPath).path, '/asset/A-1');
    expect((both('https://$old/asset/A-1') as ArgusPath).path, '/asset/A-1');
    expect(both('https://$old.evil.example/asset/A-1'), isA<LabelValue>());
    expect(both('https://argus.infn.it/asset/A-1'), isA<LabelValue>());
    expect(const AppConfig(environment: 'production', apiBase: 'https://api.argus.infn.it', linkHost: 'hub.argus.infn.it',
            linkHostsAlso: ' $old , ', oidcIssuer: '', oidcClientId: '', oidcRedirect: '', appVersion: '1')
        .linkHosts, ['hub.argus.infn.it', old]);
  });
}
