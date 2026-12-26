import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/sync/sync_driver.dart';
import 'package:go_router/go_router.dart';

import '../features/notifications/phone_notifications.dart';
import '../i18n/i18n.dart';
import 'providers.dart';
import 'router.dart';

/// Field use: large targets, high contrast, a theme that follows the system (bright sun, dark
/// halls).
class ArgusFieldApp extends ConsumerWidget {
  const ArgusFieldApp({super.key});

  static ThemeData _theme(Brightness b) {
    // The ARGUS icon's blue.
    final scheme = ColorScheme.fromSeed(seedColor: const Color(0xFF0B55B5), brightness: b);
    return ThemeData(
      colorScheme: scheme,
      useMaterial3: true,
      visualDensity: VisualDensity.standard,
      materialTapTargetSize: MaterialTapTargetSize.padded,
      listTileTheme: const ListTileThemeData(minVerticalPadding: 10),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final router = ref.watch(routerProvider);
    // A notification tapped opens what it is about: now, or once the app has started from it.
    onNotificationTapped = router.push;
    final launched = launchedFromNotification;
    if (launched != null) {
      launchedFromNotification = null;
      WidgetsBinding.instance.addPostFrameCallback((_) => router.push(launched));
    }
    ref.listen(languageProvider, (old, now) {
      if (old?.shown != now.shown) rewriteAll(context);
    });
    return _app(ref, router);
  }

  Widget _app(WidgetRef ref, GoRouter router) => MaterialApp.router(
        title: 'ARGUS Field',
        debugShowCheckedModeBanner: false,
        theme: _theme(Brightness.light),
        darkTheme: _theme(Brightness.dark),
        themeMode: ref.watch(themeModeProvider),
        routerConfig: router,
        // Dates, the calendar and the clock in the app's language; English as the phone writes it.
        locale: _locale(ref.watch(languageProvider).shown),
        supportedLocales: const [Locale('en'), Locale('en', 'GB'), Locale('it')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        builder: (context, child) => _PhoneLanguage(child: SyncDriver(child: OfflineBanner(child: child ?? const SizedBox.shrink()))),
      );

  static Locale _locale(String shown) {
    final phone = WidgetsBinding.instance.platformDispatcher.locale;
    return phone.languageCode == shown ? phone : Locale(shown);
  }
}

/// The phone's language changed while the app is open: the app follows it, unless the person chose one.
class _PhoneLanguage extends ConsumerStatefulWidget {
  const _PhoneLanguage({required this.child});

  final Widget child;

  @override
  ConsumerState<_PhoneLanguage> createState() => _PhoneLanguageState();
}

class _PhoneLanguageState extends ConsumerState<_PhoneLanguage> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeLocales(List<Locale>? locales) => ref.read(languageProvider.notifier).phoneChanged();

  @override
  Widget build(BuildContext context) => widget.child;
}
