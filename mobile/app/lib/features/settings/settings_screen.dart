import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/providers.dart';
import '../../data/caching_client.dart';
import '../../core/problem.dart';
import '../../domain/capture.dart';
import '../../i18n/i18n.dart';
import '../../widgets/common.dart';
import 'server_dialog.dart';

/// What the person can set about the app itself, as opposed to the records: how it looks, and what it
/// keeps on the device.
class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mode = ref.watch(themeModeProvider);
    final config = ref.watch(configProvider);
    return Scaffold(
      appBar: AppBar(title: Text(tr('Settings'))),
      body: ListView(children: [
        SectionHeader(tr('Language')),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
          child: SegmentedButton<String>(
            key: const Key('settings-language'),
            showSelectedIcon: false,
            segments: [
              ButtonSegment(value: '', icon: const Icon(Icons.phone_android), label: Text(tr('As the phone'))),
              for (final MapEntry(key: code, value: name) in languages.entries)
                ButtonSegment(value: code, label: Text(name)),
            ],
            selected: {ref.watch(languageProvider).chosen ?? ''},
            onSelectionChanged: (s) => ref.read(languageProvider.notifier).set(s.first.isEmpty ? null : s.first),
          ),
        ),
        SectionHeader(tr('Appearance')),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
          child: SegmentedButton<ThemeMode>(
            key: const Key('settings-theme'),
            segments: [
              ButtonSegment(value: ThemeMode.system, icon: const Icon(Icons.brightness_auto), label: Text(tr('System'))),
              ButtonSegment(value: ThemeMode.light, icon: const Icon(Icons.light_mode), label: Text(tr('Light'))),
              ButtonSegment(value: ThemeMode.dark, icon: const Icon(Icons.dark_mode), label: Text(tr('Dark'))),
            ],
            selected: {mode},
            onSelectionChanged: (s) => ref.read(themeModeProvider.notifier).set(s.first),
          ),
        ),
        SwitchListTile(
          key: const Key('settings-show-keys'),
          title: Text(tr('Show keys')),
          subtitle: Text(tr('Equipment and documents with their key (SPARC-IP-01, PROC-0042); '
              'off: by name and title only')),
          value: ref.watch(showKeysProvider),
          onChanged: (v) => ref.read(showKeysProvider.notifier).set(v),
        ),
        SwitchListTile(
          key: const Key('settings-native-3d'),
          title: Text(tr('New 3D view (trial)')),
          subtitle: Text(tr("Plans in 3D drawn by the app itself: smoother. It does not have everything yet: tours, "
              'walking through and moving things are only in the other one.')),
          value: ref.watch(native3dProvider),
          onChanged: (v) => ref.read(native3dProvider.notifier).set(v),
        ),
        SectionHeader(tr('Server')),
        const _Server(),
        const _Notifications(),
        SectionHeader(tr('On this device')),
        ListTile(
          leading: const Icon(Icons.offline_pin_outlined),
          title: Text(tr('Saved copies for offline use')),
          subtitle: Text(tr('Records, floor plans and their 3D that you open are kept, encrypted, for {offlineRetentionDays} days, and shown '
              'when ARGUS cannot be reached. What you just saw is shown again for {inSeconds} '
              'seconds without asking ARGUS; pull down on a list to refresh it.', {'offlineRetentionDays': config.offlineRetentionDays, 'inSeconds': freshCopies.inSeconds})),
          isThreeLine: true,
        ),
        ListTile(
          key: const Key('settings-clear-cache'),
          leading: const Icon(Icons.delete_sweep_outlined),
          title: Text(tr('Remove saved copies')),
          subtitle: Text(tr('Unsent changes are kept.')),
          onTap: () async {
            await ref.read(cacheStoreProvider).clear(CachingClient.prefix);
            if (context.mounted) {
              ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('Saved copies removed.'))));
            }
          },
        ),
        SectionHeader(tr('About this app')),
        ListTile(
          key: const Key('settings-about'),
          leading: const Icon(Icons.info_outline),
          title: Text(tr('About and diagnostics')),
          subtitle: Text(tr('Version {appVersion}', {'appVersion': config.appVersion})),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => context.push('/diagnostics'),
        ),
        ListTile(
          key: const Key('settings-privacy'),
          leading: const Icon(Icons.privacy_tip_outlined),
          title: Text(tr('Privacy policy')),
          trailing: const Icon(Icons.open_in_new),
          onTap: () => launchUrl(config.privacyPolicy, mode: LaunchMode.externalApplication),
        ),
      ]),
    );
  }
}


/// What the person hears about, per workspace, and whether the phone shows it while the app is closed.
class _Notifications extends ConsumerStatefulWidget {
  const _Notifications();

  @override
  ConsumerState<_Notifications> createState() => _NotificationsState();
}

class _NotificationsState extends ConsumerState<_Notifications> {
  bool? _phone;
  final _saving = <String>{};

  @override
  void initState() {
    super.initState();
    ref.read(phoneNotifierProvider).enabled.then((on) {
      if (mounted) setState(() => _phone = on);
    });
  }

  Future<void> _setPhone(bool on) async {
    final notifier = ref.read(phoneNotifierProvider);
    if (on) {
      final allowed = await notifier.enable(ref.read(configProvider));
      if (!allowed && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
            content: Text(tr('Notifications are not allowed for ARGUS Field. Allow them in the system settings.'))));
      }
      setState(() => _phone = allowed);
    } else {
      await notifier.disable();
      setState(() => _phone = false);
    }
  }

  Future<void> _set(WorkspaceSubscription s) async {
    setState(() => _saving.add(s.workspaceId));
    try {
      await ref.read(notificationRepositoryProvider).subscribe(s);
      ref.invalidate(subscriptionsProvider);
    } on Problem catch (p) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
    } finally {
      if (mounted) setState(() => _saving.remove(s.workspaceId));
    }
  }

  @override
  Widget build(BuildContext context) {
    final notifier = ref.watch(phoneNotifierProvider);
    final subs = ref.watch(subscriptionsProvider);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionHeader(tr('Notifications')),
      if (notifier.supported)
        SwitchListTile(
          key: const Key('settings-phone-notifications'),
          secondary: const Icon(Icons.notifications_active_outlined),
          title: Text(tr('Show news on this phone')),
          subtitle: Text(tr('Checked about every 15 minutes while the app is closed.')),
          value: _phone ?? false,
          onChanged: _phone == null ? null : _setPhone,
        ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
        child: Text(tr('Besides the tickets you report, are assigned or watch, tell me about:')),
      ),
      subs.when(
        loading: () => const Padding(padding: EdgeInsets.all(16), child: LinearProgressIndicator()),
        error: (e, _) => ListTile(title: Text('$e')),
        data: (all) => Column(children: [
          for (final s in all)
            ExpansionTile(
              key: Key('settings-subscription-${s.workspaceId}'),
              leading: const Icon(Icons.workspaces_outline),
              title: Text(s.workspaceName),
              subtitle: Text(_summary(s)),
              children: [
                for (final (key, label, value, change) in [
                  ('tickets', tr('New tickets'), s.tickets, (bool v) => s.copyWith(tickets: v)),
                  ('documents', tr('New and published documents'), s.documents, (bool v) => s.copyWith(documents: v)),
                  ('assets', tr('New equipment'), s.assets, (bool v) => s.copyWith(assets: v)),
                ])
                  SwitchListTile(
                    key: Key('subscribe-${s.workspaceId}-$key'),
                    title: Text(label),
                    value: value,
                    onChanged: _saving.contains(s.workspaceId) ? null : (v) => _set(change(v)),
                  ),
              ],
            ),
        ]),
      ),
    ]);
  }
}

String _summary(WorkspaceSubscription s) {
  final what = [if (s.tickets) tr('tickets'), if (s.documents) tr('documents'), if (s.assets) tr('equipment')];
  return what.isEmpty ? tr('Nothing new') : tr('What is new: {what}', {'what': what.join(', ')});
}


/// The ARGUS server in use, whether it answers, and changing it.
class _Server extends ConsumerWidget {
  const _Server();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final base = ref.watch(activeConfigProvider).apiBase;
    final reachable = ref.watch(reachabilityProvider).reachable;
    final verified = ref.watch(sessionProvider.select((s) => s.value?.verified ?? true));
    return ListTile(
      key: const Key('settings-server'),
      leading: Icon(reachable ? Icons.dns_outlined : Icons.cloud_off),
      title: Text(base),
      subtitle: Text([
        reachable ? tr('Answering') : tr('Not answering: the app shows the copies it kept'),
        if (!verified) tr('sign-in not yet confirmed'),
      ].join(' · ')),
      trailing: const Icon(Icons.edit_outlined),
      onTap: () async {
        if (await showServerDialog(context, ref) && context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('Now using {apiBase}.', {'apiBase': ref.read(activeConfigProvider).apiBase}))));
        }
      },
    );
  }
}
