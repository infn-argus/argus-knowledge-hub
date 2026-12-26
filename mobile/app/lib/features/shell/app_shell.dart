import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../app/providers.dart';
import '../../app/queue.dart';
import '../../i18n/i18n.dart';
import '../home/home_screen.dart' show signOut;
import 'section_header.dart' show HiddenWhenInactive;

/// The app's frame: five destinations — Home, Explore, Work, Knowledge, Ask — each keeping its place while another
/// is open, along the bottom on a phone and in a rail at the side on a window at least 840 × 480; and a drawer for
/// the person and the app — workspace, what waits for them, settings, help. A record opened from any of them covers
/// the frame, as a page of its own.
class AppShell extends ConsumerWidget {
  const AppShell({super.key, required this.shell});

  final StatefulNavigationShell shell;

  static const destinations = [
    (key: 'nav-home', icon: Icons.home_outlined, selected: Icons.home, label: 'Home'),
    (key: 'nav-explore', icon: Icons.explore_outlined, selected: Icons.explore, label: 'Explore'),
    (key: 'nav-work', icon: Icons.handyman_outlined, selected: Icons.handyman, label: 'Work'),
    (key: 'nav-knowledge', icon: Icons.menu_book_outlined, selected: Icons.menu_book, label: 'Documents'),
    (key: 'nav-ask', icon: Icons.smart_toy_outlined, selected: Icons.smart_toy, label: 'Ask'),
  ];

  /// A rail at the side from this window size up (Material's expanded width, and room for its destinations) —
  /// and on any low, wide window (a phone turned on its side), where a bar along the bottom would take the height
  /// the content needs.
  static bool wide(Size size) =>
      (size.width >= 840 && size.height >= 480) || (short(size) && size.width >= 600 && size.width > size.height);

  /// Too low for a toolbar, a row of modes and a bar along the bottom: the toolbar is made compact.
  static bool short(Size size) => size.height < 480;

  void _go(int i) => shell.goBranch(i, initialLocation: i == shell.currentIndex);

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final body = _NewsWhileOpen(child: shell);
    if (wide(MediaQuery.sizeOf(context))) {
      return Scaffold(
        key: shellScaffoldKey,
        drawer: const AppDrawer(),
        body: Row(children: [
          SafeArea(
            right: false,
            child: SingleChildScrollView(
              child: IntrinsicHeight(
                child: NavigationRail(
                  key: const Key('nav-rail'),
                  selectedIndex: shell.currentIndex,
                  labelType: NavigationRailLabelType.all,
                  onDestinationSelected: _go,
                  destinations: [
                    for (final d in destinations)
                      NavigationRailDestination(
                          icon: Icon(d.icon, key: Key(d.key)), selectedIcon: Icon(d.selected), label: Text(tr(d.label))),
                  ],
                ),
              ),
            ),
          ),
          const VerticalDivider(width: 1),
          Expanded(child: body),
        ]),
      );
    }
    return Scaffold(
      key: shellScaffoldKey,
      drawer: const AppDrawer(),
      body: body,
      // Enlarged text grows the labels up to where five still fit side by side; the pages themselves follow it
      // all the way.
      bottomNavigationBar: MediaQuery.withClampedTextScaling(
        maxScaleFactor: 1.4,
        child: NavigationBar(
          key: const Key('nav-bar'),
          selectedIndex: shell.currentIndex,
          labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
          onDestinationSelected: _go,
          destinations: [
            for (final d in destinations)
              NavigationDestination(
                  key: Key(d.key), icon: Icon(d.icon), selectedIcon: Icon(d.selected), label: tr(d.label)),
          ],
        ),
      ),
    );
  }
}

/// The destinations' navigators, one shown: those hidden kept as they were, without focus, tickers or Heroes
/// (StatefulShellRoute's navigatorContainerBuilder).
Widget shellBranches(BuildContext context, StatefulNavigationShell shell, List<Widget> children) => IndexedStack(
      index: shell.currentIndex,
      children: [
        for (final (i, child) in children.indexed)
          Offstage(
            offstage: i != shell.currentIndex,
            child: HiddenWhenInactive(active: i == shell.currentIndex, child: child),
          ),
      ],
    );

/// The frame's scaffold, so a destination's own app bar can open the drawer that belongs to the frame.
final shellScaffoldKey = GlobalKey<ScaffoldState>();

/// The menu button a destination's app bar leads with.
class ShellMenuButton extends StatelessWidget {
  const ShellMenuButton({super.key});

  @override
  Widget build(BuildContext context) => IconButton(
        key: const Key('nav-menu'),
        tooltip: tr('Menu'),
        icon: const Icon(Icons.menu),
        onPressed: () => shellScaffoldKey.currentState?.openDrawer(),
      );
}

class AppDrawer extends ConsumerWidget {
  const AppDrawer({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider).value;
    final config = ref.watch(activeConfigProvider);
    // What waits for the person, seen when the menu opens; nothing is shown for what cannot be asked now.
    final unread = (ref.watch(notificationsProvider).value ?? const []).where((n) => !n.read).length;
    final unsent = (ref.watch(queueProvider).value ?? const []).where((c) => c.open || c.needsPerson).length;
    final toCheck = ref.watch(toCheckProvider);
    final theme = Theme.of(context);
    void open(String path) {
      Navigator.pop(context);
      context.push(path);
    }

    return NavigationDrawer(
      key: const Key('app-drawer'),
      selectedIndex: null,
      children: [
        DrawerHeader(
          decoration: BoxDecoration(color: theme.colorScheme.primaryContainer),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.end, children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: Image.asset('assets/branding/argus_icon.png', width: 48, height: 48),
            ),
            const SizedBox(height: 8),
            Text('ARGUS Field', style: theme.textTheme.titleLarge?.copyWith(color: theme.colorScheme.onPrimaryContainer)),
            if (session?.userLabel != null)
              Text(session!.userLabel!, style: TextStyle(color: theme.colorScheme.onPrimaryContainer)),
            if (session?.workspaceName != null)
              Text(tr('Workspace: {workspaceName}', {'workspaceName': session!.workspaceName}),
                  style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onPrimaryContainer)),
          ]),
        ),
        const SizedBox(height: 8),
        _Item('drawer-workspace', Icons.swap_horiz, tr('Switch workspace'), () => open('/workspace')),
        _Item('drawer-inbox', Icons.notifications_none, tr('Notifications'), () => open('/inbox'), count: unread),
        _Item('drawer-outbox', Icons.cloud_upload_outlined, tr('Unsent'), () => open('/outbox'), count: unsent),
        _Item('drawer-reviews', Icons.rule, tr('To check'), () => open('/reviews'), count: toCheck),
        const Divider(indent: 28, endIndent: 28),
        _Item('drawer-settings', Icons.settings_outlined, tr('Settings'), () => open('/settings')),
        _Item('drawer-help', Icons.help_outline, tr('Help'), () {
          Navigator.pop(context);
          launchUrl(Uri.https(config.linkHost.isEmpty ? Uri.parse(config.apiBase).host : config.linkHost, '/help'),
              mode: LaunchMode.externalApplication);
        }),
        _Item('drawer-signout', Icons.logout, tr('Sign out'), () {
          Navigator.pop(context);
          signOut(context, ref);
        }),
        Padding(
          padding: const EdgeInsets.fromLTRB(28, 16, 28, 16),
          child: Text(tr('Version {appVersion}', {'appVersion': config.appVersion}), style: theme.textTheme.bodySmall),
        ),
      ],
    );
  }
}

class _Item extends StatelessWidget {
  const _Item(this.k, this.icon, this.label, this.onTap, {this.count = 0});
  final String k;
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final int count;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: ListTile(
          key: Key(k),
          leading: Icon(icon),
          title: Text(label),
          trailing: count == 0 ? null : Badge(label: Text('$count')),
          shape: const StadiumBorder(),
          onTap: onTap,
        ),
      );
}


/// While the app is open — when it comes back to the front, and every couple of minutes — it asks for news:
/// the bell, "Your tickets" and, when the person turned it on, a phone notification for what is new. The
/// background check (phone_notifications.dart) covers the app closed.
class _NewsWhileOpen extends ConsumerStatefulWidget {
  const _NewsWhileOpen({required this.child});

  final Widget child;

  @override
  ConsumerState<_NewsWhileOpen> createState() => _NewsWhileOpenState();
}

class _NewsWhileOpenState extends ConsumerState<_NewsWhileOpen> with WidgetsBindingObserver {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final every = ref.read(phoneNotifierProvider).whileOpenEvery;
    if (every != null) _timer = Timer.periodic(every, (_) => _check());
  }

  @override
  void dispose() {
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _check();
  }

  Future<void> _check() async {
    if (!mounted) return;
    await ref.read(phoneNotifierProvider).checkNow(ref.read(activeConfigProvider));
    if (!mounted) return;
    ref.invalidate(notificationsProvider);
    ref.invalidate(myWorkProvider);
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
