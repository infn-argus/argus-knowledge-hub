import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/providers.dart';
import '../../app/queue.dart';
import '../../domain/models.dart';
import '../../widgets/common.dart';
import '../../data/activity_repository.dart' show ActivityItem;
import '../../i18n/i18n.dart';
import '../../widgets/field_action_grid.dart';
import '../activities/activities_screen.dart';
import '../shell/section_header.dart' show goToMode;
import '../tickets/start_report.dart';
import 'workspace_overview_screen.dart' show CockpitTile, EmptyLine;
import '../shell/app_shell.dart';

/// Home: the person's own work first — find a record by scanning its label or by typing (flutter-app-design
/// §5.1), their tickets, today's activities, and the quick ways to capture. How the workspace as a whole is doing
/// is on the Workspace overview, one tap away.
class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({super.key});

  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends ConsumerState<HomeScreen> {
  final _query = TextEditingController();
  Timer? _debounce;
  String _q = '';

  @override
  void dispose() {
    _debounce?.cancel();
    _query.dispose();
    super.dispose();
  }

  void _changed(String v) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () => setState(() => _q = v.trim()));
  }

  void _submit(String v) {
    final text = v.trim();
    if (text.isEmpty) return;
    // Enter on a label value (a key, an inventory number, a Jira key) goes straight to lookup.
    context.push('/lookup/${Uri.encodeComponent(text)}');
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(sessionProvider).value;
    return Scaffold(
      appBar: AppBar(
        leading: const ShellMenuButton(),
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('ARGUS Field'),
          if (session?.workspaceName != null)
            Text(session!.workspaceName!, style: Theme.of(context).textTheme.labelMedium),
        ]),
        actions: const [
          _Unsent(),
          _InboxBell(),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('home-scan'),
        heroTag: 'home-scan', // the tabs stay mounted together: each its own hero
        onPressed: () => context.push('/scan'),
        icon: const Icon(Icons.qr_code_scanner),
        label: Text(tr('Scan label')),
      ),
      body: Column(children: [
        const _UpdateBanner(),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
          child: TextField(
            key: const Key('home-search'),
            controller: _query,
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              prefixIcon: const Icon(Icons.search),
              hintText: tr('Key, name, serial, ticket or document'),
              border: const OutlineInputBorder(),
              suffixIcon: _query.text.isEmpty
                  ? IconButton(
                      key: const Key('home-advanced-search'),
                      tooltip: tr('Advanced query'),
                      icon: const Icon(Icons.manage_search),
                      onPressed: () => context.push('/query'))
                  : IconButton(
                      icon: const Icon(Icons.clear),
                      onPressed: () {
                        _query.clear();
                        setState(() => _q = '');
                      }),
            ),
            onChanged: _changed,
            onSubmitted: _submit,
          ),
        ),
        Expanded(child: _q.length < 2 ? const _Personal() : _Results(q: _q)),
      ]),
    );
  }
}

/// Signing out wipes the device (§5.6). Unsent changes would be lost: the person sees them first.
Future<void> signOut(BuildContext context, WidgetRef ref) async {
  final unsent = ref.read(queueProvider.notifier).unsent;
  if (unsent.isNotEmpty) {
    final ok = await showDialog<bool>(
      context: context,
      builder: (_) => AlertDialog(
        title: Text(tr('Sign out and lose unsent changes?')),
        content: Text('${tr('These are on this device only and would be removed:')}\n'
            '${unsent.map((c) => '• ${c.label}').join('\n')}'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(tr('Stay signed in'))),
          FilledButton(
              key: const Key('signout-anyway'),
              onPressed: () => Navigator.pop(context, true),
              child: Text(tr('Sign out anyway'))),
        ],
      ),
    );
    if (ok != true) return;
  }
  await ref.read(sessionProvider.notifier).signOut();
}

class _Unsent extends ConsumerWidget {
  const _Unsent();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final all = ref.watch(queueProvider).value ?? const [];
    final n = all.where((c) => c.open || c.needsPerson).length;
    if (n == 0) return const SizedBox.shrink();
    return IconButton(
      key: const Key('home-outbox'),
      tooltip: tr('Unsent'),
      onPressed: () => context.push('/outbox'),
      icon: Badge(label: Text('$n'), child: const Icon(Icons.cloud_upload_outlined)),
    );
  }
}

class _InboxBell extends ConsumerWidget {
  const _InboxBell();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unread = (ref.watch(notificationsProvider).value ?? const []).where((n) => !n.read).length;
    return IconButton(
      key: const Key('home-inbox'),
      tooltip: tr('Notifications'),
      onPressed: () => context.push('/inbox'),
      icon: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.notifications_none)),
    );
  }
}

/// What Home shows before a search: quick actions, the person's tickets and today's activities. Without the
/// overview (offline, or not yet loaded) the scanning hint still shows.
class _Personal extends ConsumerWidget {
  const _Personal();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final r = ref.watch(cockpitProvider);
    final c = r.value;
    return RefreshIndicator(
      onRefresh: () async {
        ref.invalidate(cockpitProvider);
        ref.invalidate(activityListProvider('today'));
        ref.invalidate(myWorkProvider);
        ref.invalidate(notificationsProvider);
      },
      child: ListView(key: const Key('home-personal'), padding: const EdgeInsets.only(bottom: 88), children: [
        if (r.isLoading && c == null) const LinearProgressIndicator(),
        if (c == null && !r.isLoading) const _Hint(),
        const _PhoneNewsOffer(),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: FilledButton.icon(
            key: const Key('home-report'),
            onPressed: () => startReport(context, ref),
            style: FilledButton.styleFrom(
              minimumSize: const Size.fromHeight(56),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
            ),
            icon: const Icon(Icons.report_problem_outlined),
            label: Text(tr('Report a problem')),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
          child: FieldActionGrid(children: [
            FieldAction(key: const Key('home-capture'), icon: Icons.mic, label: tr('Dictate'),
                onPressed: () => context.push('/capture')),
            FieldAction(key: const Key('home-acquire'), icon: Icons.add_a_photo_outlined, label: tr('Add something new'),
                onPressed: () => context.push('/acquire')),
            FieldAction(key: const Key('home-activities'), icon: Icons.event_note_outlined, label: tr('Activities'),
                onPressed: () => goToMode(context, '/activities')),
            FieldAction(key: const Key('home-overview'), icon: Icons.insights_outlined, label: tr('Workspace overview'),
                onPressed: () => context.push('/overview')),
          ]),
        ),
        _MyWork(fallback: c?.mine ?? const []),
        const _Today(),
        const _KeptPlans(),
      ]),
    );
  }
}

/// The floor plans opened on this phone: they open again without a network, when a search does not work.
class _KeptPlans extends ConsumerWidget {
  const _KeptPlans();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final plans = ref.watch(keptPlanListProvider).value ?? const [];
    if (plans.isEmpty) return const SizedBox.shrink();
    return Column(key: const Key('home-plans'), crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionHeader(tr('Plans on this phone')),
      for (final p in plans.take(5))
        ListTile(
          key: Key('home-plan-${p.uid}'),
          dense: true,
          leading: Icon(p.in3d ? Icons.view_in_ar_outlined : Icons.map_outlined),
          title: Text(p.name),
          subtitle: Text(tr('Opens without a network too')),
          onTap: () => context.push(p.in3d ? '/plan/${p.uid}/3d' : '/plan/${p.uid}'),
        ),
    ]);
  }
}

/// The person's activities for today — the same list as Work's Today, loaded once for both.
class _Today extends ConsumerWidget {
  const _Today();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final r = ref.watch(activityListProvider('today'));
    final page = r.value;
    return Column(key: const Key('home-today'), crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionHeader(tr('Today'), trailing: page == null ? null : '${page.total}'),
      if (r.isLoading && page == null) const Padding(padding: EdgeInsets.all(16), child: LinearProgressIndicator()),
      if (page != null && page.items.isEmpty) EmptyLine(tr('Nothing planned for you today.')),
      for (final a in page?.items.take(8) ?? const <ActivityItem>[])
        ActivityTile(activity: a, onChanged: () => ref.invalidate(activityListProvider('today'))),
      if (page != null && page.total > 8)
        TextButton(onPressed: () => goToMode(context, '/activities'), child: Text(tr('{total} more in Work', {'total': page.total - 8}))),
    ]);
  }
}

/// The person's open tickets in every workspace — assigned to them, reported by them, watched — whichever
/// workspace the app is in; one from another workspace opens there. Until it loads (or offline), this
/// workspace's own "assigned to me".
class _MyWork extends ConsumerWidget {
  const _MyWork({required this.fallback});

  final List<CockpitItem> fallback;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final items = ref.watch(myWorkProvider).value ?? fallback;
    if (items.isEmpty) return const SizedBox.shrink();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionHeader(tr('Your tickets'), trailing: '${items.length}'),
      for (final t in items.take(12)) CockpitTile(t),
      if (items.length > 12)
        ListTile(
          dense: true,
          title: Text(tr('{n} more in the Tickets tab of each workspace', {'n': items.length - 12})),
        ),
    ]);
  }
}

/// News on this phone is off until the person turns it on; until then the cockpit offers it, once.
class _PhoneNewsOffer extends ConsumerStatefulWidget {
  const _PhoneNewsOffer();

  @override
  ConsumerState<_PhoneNewsOffer> createState() => _PhoneNewsOfferState();
}

class _PhoneNewsOfferState extends ConsumerState<_PhoneNewsOffer> {
  static const _dismissedKey = 'argus.notify.offer-dismissed';
  bool _show = false;

  @override
  void initState() {
    super.initState();
    _decide();
  }

  Future<void> _decide() async {
    final notifier = ref.read(phoneNotifierProvider);
    if (!notifier.supported || await notifier.enabled) return;
    final dismissed = await ref.read(localStoreProvider).read(_dismissedKey);
    if (mounted && dismissed != '1') setState(() => _show = true);
  }

  Future<void> _dismiss() async {
    await ref.read(localStoreProvider).write(_dismissedKey, '1');
    if (mounted) setState(() => _show = false);
  }

  @override
  Widget build(BuildContext context) {
    if (!_show) return const SizedBox.shrink();
    return Card(
      key: const Key('home-news-offer'),
      margin: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 4),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(tr('Be told on this phone when a ticket is assigned to you, or something you follow changes — '
              'also while the app is closed.')),
          // A Wrap: with enlarged text the two buttons go one under the other rather than off the card.
          Wrap(alignment: WrapAlignment.end, spacing: 8, children: [
            TextButton(onPressed: _dismiss, child: Text(tr('Not now'))),
            FilledButton.tonal(
              key: const Key('home-news-on'),
              onPressed: () async {
                final on = await ref.read(phoneNotifierProvider).enable(ref.read(configProvider));
                if (on) await _dismiss();
                if (!on && context.mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
                      content: Text(tr('Notifications are not allowed for ARGUS Field in the phone\'s settings.'))));
                }
              },
              child: Text(tr('Turn on')),
            ),
          ]),
        ]),
      ),
    );
  }
}

/// A newer release is out: offer to download it (an APK installs over this one as an update). Dismissed for
/// this run only — it comes back on the next start until the app is updated.
class _UpdateBanner extends ConsumerStatefulWidget {
  const _UpdateBanner();

  @override
  ConsumerState<_UpdateBanner> createState() => _UpdateBannerState();
}

class _UpdateBannerState extends ConsumerState<_UpdateBanner> {
  bool _dismissed = false;

  @override
  Widget build(BuildContext context) {
    final update = ref.watch(updateCheckProvider).value;
    if (update == null || _dismissed) return const SizedBox.shrink();
    return MaterialBanner(
      key: const Key('home-update'),
      leading: const Icon(Icons.system_update),
      content: Text(tr('Version {version} is available.', {'version': update.version})),
      actions: [
        TextButton(onPressed: () => setState(() => _dismissed = true), child: Text(tr('Later'))),
        FilledButton(
          key: const Key('home-update-download'),
          onPressed: () => launchUrl(Uri.parse(update.url), mode: LaunchMode.externalApplication),
          child: Text(tr('Download')),
        ),
      ],
    );
  }
}

class _Hint extends StatelessWidget {
  const _Hint();

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Text(
            tr('Scan the label on the equipment or its position, or type at least two characters.\n'
            'Press Enter to look up an exact label value, such as an old Jira key.'),
            textAlign: TextAlign.center,
            style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
        ),
      );
}

class _Results extends ConsumerWidget {
  const _Results({required this.q});

  final String q;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final r = ref.watch(searchProvider(q));
    return r.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => ProblemView(e, onRetry: () => ref.invalidate(searchProvider(q))),
      data: (res) => res.isEmpty
          ? Center(child: Text(tr('Nothing matches "{q}".', {'q': q})))
          : ListView(padding: const EdgeInsets.only(bottom: 96), children: [
              if (res.assets.isNotEmpty) ...[
                SectionHeader(tr('Assets'), trailing: '${res.assets.length}'),
                for (final t in res.assets) _hit(context, t, Icons.memory),
              ],
              if (res.tickets.isNotEmpty) ...[
                SectionHeader(tr('Tickets'), trailing: '${res.tickets.length}'),
                for (final t in res.tickets) _hit(context, t, Icons.confirmation_number_outlined),
              ],
              if (res.documents.isNotEmpty) ...[
                SectionHeader(tr('Documents'), trailing: '${res.documents.length}'),
                for (final t in res.documents) _hit(context, t, Icons.description_outlined),
              ],
            ]),
    );
  }

  Widget _hit(BuildContext context, LinkTarget t, IconData icon) => Consumer(
        builder: (context, ref, _) {
          final sub = keyed(ref.watch(showKeysProvider), t.key, [if (t.subtitle != null) builtInOrWord(t.subtitle!)]);
          return ListTile(
            leading: Icon(icon),
            title: Text(t.title ?? t.uid, maxLines: 2, overflow: TextOverflow.ellipsis),
            subtitle: sub.isEmpty ? null : Text(sub),
            onTap: () => context.push(t.route),
          );
        },
      );
}
