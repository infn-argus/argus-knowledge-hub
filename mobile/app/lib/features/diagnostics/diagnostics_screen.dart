import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/providers.dart';
import '../../i18n/i18n.dart';

/// Who made the app and under what licence, then what support asks for (flutter-app-design §9):
/// versions, environment, device registration and whether the server answers. No token, no
/// personal data beyond the signed-in label.
class DiagnosticsScreen extends ConsumerWidget {
  const DiagnosticsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final config = ref.watch(activeConfigProvider);
    final session = ref.watch(sessionProvider).value;
    final api = ref.watch(apiServiceProvider);
    final meta = ref.watch(serverMetaProvider);
    Widget row(String k, String? v) => ListTile(dense: true, title: Text(k), subtitle: SelectableText(v ?? '—'));
    return Scaffold(
      appBar: AppBar(title: Text(tr('About and diagnostics'))),
      body: ListView(children: [
        row(tr('App'), tr('ARGUS Field, the field client of the ARGUS Knowledge Hub')),
        row(tr('Author'), 'Andrea Michelotti'),
        row(tr('Email'), 'andrea.michelotti@infn.it'),
        row(tr('Licence'), tr('European Union Public Licence v. 1.2 (EUPL-1.2)')),
        ListTile(
          dense: true,
          title: Text(tr('Privacy policy')),
          subtitle: Text(config.privacyPolicy.toString()),
          trailing: const Icon(Icons.open_in_new),
          onTap: () => launchUrl(config.privacyPolicy, mode: LaunchMode.externalApplication),
        ),
        ListTile(
          dense: true,
          title: Text(tr('Help')),
          subtitle: Text(tr('The guide, with a topic on this app')),
          trailing: const Icon(Icons.open_in_new),
          onTap: () => launchUrl(Uri.https(config.privacyPolicy.host, '/help/mobile-app'),
              mode: LaunchMode.externalApplication),
        ),
        ListTile(
          dense: true,
          title: Text(tr('Licences')),
          subtitle: Text(tr('This app and the open-source packages it is built with')),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => showLicensePage(
            context: context,
            applicationName: 'ARGUS Field',
            applicationVersion: config.appVersion,
            applicationLegalese: 'Andrea Michelotti <andrea.michelotti@infn.it>\n'
                'Licensed under the European Union Public Licence v. 1.2 (EUPL-1.2).',
          ),
        ),
        row(tr('App version'), config.appVersion),
        row(tr('Client header'), 'flutter/${config.appVersion}/${api.platform}'),
        row(tr('Environment'), config.environment),
        row(tr('Server'), config.apiBase),
        row(tr('Signed in as'), session?.userLabel),
        row(tr('Sign-in method'), session?.authType),
        row(tr('Workspace'), session?.workspaceName),
        row(tr('Device registration'), session?.deviceId),
        meta.when(
          loading: () => ListTile(dense: true, title: Text(tr('Server API')), subtitle: Text(tr('checking…'))),
          error: (e, _) => ListTile(dense: true, title: Text(tr('Server API')), subtitle: Text(tr('unreachable: {e}', {'e': e}))),
          data: (m) => row(tr('Server API'), [m['current'] ?? m['version'], if (m['supported'] != null) tr('supported {supported}', {'supported': m['supported']})]
              .whereType<Object>()
              .join(' · ')),
        ),
      ]),
    );
  }
}
