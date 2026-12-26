import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../app/tour_keeping.dart';
import '../../i18n/i18n.dart';
import '../../scene/tour.dart';
import '../ask/voice.dart';

/// The tours of the workspace, to choose one to follow.
class ToursSheet extends ConsumerWidget {
  const ToursSheet({super.key, required this.tours});

  final List<Tour> tours;

  @override
  Widget build(BuildContext context, WidgetRef ref) => SafeArea(
        child: ListView(shrinkWrap: true, children: [
          Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 8), child: Text(tr('Tours'), style: Theme.of(context).textTheme.titleMedium)),
          for (final t in tours)
            ListTile(
              key: Key('plan3d-tour-${t.uid}'),
              enabled: t.stops.isNotEmpty,
              leading: const Icon(Icons.play_circle_outline),
              title: Text(t.name),
              subtitle: Text([
                if (t.description?.trim() case final d? when d.isNotEmpty) d,
                [
                  trn(t.stops.length, '{n} stop', '{n} stops'),
                  if (!t.published) tr('draft'),
                  if (t.leftOut > 0) tr('{leftOut} on plans you may not see', {'leftOut': t.leftOut}),
                  if (t.stops.isNotEmpty && ref.watch(plansOnPhoneProvider(plansOf(t).join(' '))).value == true) tr('on this phone'),
                ].join(' · '),
              ].join('\n')),
              onTap: () => Navigator.of(context).pop(t),
            ),
        ]),
      );
}

/// The stop one is at: its words, read aloud when asked, and the way on. By itself, it goes on when its time is over,
/// or when its words have been read.
class TourPanel extends ConsumerStatefulWidget {
  const TourPanel({super.key, required this.tour, required this.at, required this.playing, required this.aloud, required this.seen,
      required this.away, required this.goTo, required this.play, required this.readAloud, required this.comeBack, required this.leave});

  final Tour tour;
  final int at;
  final bool playing, aloud;

  /// Not covered by another page: a tour nobody sees neither talks nor goes on.
  final bool seen;

  /// The view has left the stop.
  final bool away;
  final ValueChanged<int> goTo;
  final ValueChanged<bool> play, readAloud;
  final VoidCallback comeBack, leave;

  @override
  ConsumerState<TourPanel> createState() => _TourPanelState();
}

class _TourPanelState extends ConsumerState<TourPanel> {
  late final Voice _voice = ref.read(voiceProvider);
  late final AppLifecycleListener _life;
  Timer? _next;
  int _turn = 0;
  bool _talking = false, _shown = true;

  @override
  void initState() {
    super.initState();
    _life = AppLifecycleListener(onHide: () => _show(false), onShow: () => _show(true));
    _begin();
  }

  void _show(bool shown) {
    if (_shown == shown) return;
    _shown = shown;
    _begin();
  }

  @override
  void didUpdateWidget(TourPanel old) {
    super.didUpdateWidget(old);
    if ((old.tour.uid, old.at, old.playing, old.aloud, old.seen) != (widget.tour.uid, widget.at, widget.playing, widget.aloud, widget.seen)) _begin();
  }

  @override
  void dispose() {
    _life.dispose();
    _stop();
    super.dispose();
  }

  void _stop() {
    _turn++;
    _next?.cancel();
    if (_talking) unawaited(_voice.quiet().catchError((_) {}));
    _talking = false;
  }

  void _begin() {
    _stop();
    if (!widget.seen || !_shown) return;
    final turn = _turn, stop = widget.tour.stops[widget.at];
    if (widget.aloud) {
      unawaited(_read('${stop.title}. ${stop.text}').then((said) {
        // A voice that fails leaves the stop its own time.
        if (mounted && turn == _turn) _goOnAfter(said ? const Duration(milliseconds: 1200) : stop.dwell);
      }));
    } else {
      _goOnAfter(stop.dwell);
    }
  }

  void _goOnAfter(Duration time) {
    _talking = false;
    if (!widget.playing) return;
    final last = widget.at == widget.tour.stops.length - 1;
    _next = Timer(last ? Duration.zero : time, () => last ? widget.play(false) : widget.goTo(widget.at + 1));
  }

  Future<bool> _read(String text) async {
    _talking = true;
    try {
      await _voice.quiet();
      final said = spoken(text);
      if (_voice case final SpeaksLanguages v) {
        await v.speakIn(languageOf(said), said);
      } else {
        await _voice.speak(said);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), t = widget.tour, s = t.stops[widget.at], last = widget.at == t.stops.length - 1;
    return Material(
      key: const Key('plan3d-tour'),
      elevation: 4,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 4, 4),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Row(children: [
              Expanded(
                child: Text([
                  t.name,
                  tr('{n} of {total}', {'n': widget.at + 1, 'total': t.stops.length}),
                  if (!t.published) tr('draft'),
                ].join(' · '),
                    style: theme.textTheme.bodySmall, maxLines: 1, overflow: TextOverflow.ellipsis),
              ),
              if (ref.watch(tourKeeperProvider)[t.uid] case final kept?) _Kept(kept),
              IconButton(key: const Key('plan3d-tour-leave'), tooltip: tr('Leave the tour'), icon: const Icon(Icons.close), onPressed: widget.leave),
            ]),
            Semantics(
              liveRegion: !widget.aloud,
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(s.title, style: theme.textTheme.titleMedium),
                if (s.text.trim().isNotEmpty)
                  ConstrainedBox(
                    constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.16),
                    child: Scrollbar(
                      child: SingleChildScrollView(
                        key: ValueKey('plan3d-tour-text-${s.id}'),
                        primary: true,
                        padding: const EdgeInsets.only(top: 4, right: 12),
                        child: Text(s.text),
                      ),
                    ),
                  ),
              ]),
            ),
            if (s.unread)
              Text(tr('Written by Ask ARGUS, not read by anyone yet.'), style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error)),
            Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
              IconButton(key: const Key('plan3d-tour-back'), tooltip: tr('The stop before'), icon: const Icon(Icons.skip_previous),
                  onPressed: widget.at == 0 ? null : () => widget.goTo(widget.at - 1)),
              IconButton(key: const Key('plan3d-tour-play'), tooltip: widget.playing ? tr('Pause') : tr('Go on by itself'),
                  icon: Icon(widget.playing ? Icons.pause : Icons.play_arrow), onPressed: last && !widget.playing ? null : () => widget.play(!widget.playing)),
              IconButton(key: const Key('plan3d-tour-next'), tooltip: tr('The next stop'), icon: const Icon(Icons.skip_next),
                  onPressed: last ? null : () => widget.goTo(widget.at + 1)),
              IconButton(key: const Key('plan3d-tour-aloud'), tooltip: widget.aloud ? tr('Stop reading') : tr('Read aloud'), isSelected: widget.aloud,
                  icon: const Icon(Icons.volume_up_outlined), selectedIcon: const Icon(Icons.volume_up), onPressed: () => widget.readAloud(!widget.aloud)),
              // Always there: a row that came and went would move the stick under the thumb.
              IconButton(key: const Key('plan3d-tour-return'), tooltip: tr('Return to this stop'), icon: const Icon(Icons.replay),
                  onPressed: widget.away ? widget.comeBack : null),
              if (s.recordUid case final uid?)
                TextButton(key: const Key('plan3d-tour-open'), onPressed: () => context.push('/asset/$uid'), child: Text(tr('Open'))),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// Whether the tour can be followed without a network; touched, it says so in words.
class _Kept extends StatelessWidget {
  const _Kept(this.kept);

  final TourKept kept;

  @override
  Widget build(BuildContext context) {
    final (:plans, kept: n, :busy) = kept;
    final colours = Theme.of(context).colorScheme;
    return Tooltip(
      key: const Key('plan3d-tour-kept'),
      triggerMode: TooltipTriggerMode.tap,
      message: busy
          ? tr('Keeping its plans on this phone: {n} of {plans}', {'n': n, 'plans': plans})
          : n == plans
              ? tr('On this phone: it can be followed without a network')
              : trn(n, '{n} of its {total} plans is on this phone: the others need a network',
                  '{n} of its {total} plans are on this phone: the others need a network', {'total': plans}),
      child: SizedBox.square(
        dimension: 40,
        child: Center(
          child: busy
              ? SizedBox.square(dimension: 18, child: CircularProgressIndicator(value: n / plans, strokeWidth: 2.5, backgroundColor: colours.surfaceContainerHighest))
              : Icon(n == plans ? Icons.offline_pin_outlined : Icons.cloud_off_outlined, size: 20, color: n == plans ? colours.primary : colours.outline),
        ),
      ),
    );
  }
}

/// A thumb stick: pushed ahead one goes ahead, to a side sideways, faster the farther it is pushed.
class WalkStick extends StatefulWidget {
  const WalkStick({super.key, required this.pushed});

  /// Right and ahead, each from -1 to 1; zero when let go.
  final void Function(double right, double ahead) pushed;

  @override
  State<WalkStick> createState() => _WalkStickState();
}

class _WalkStickState extends State<WalkStick> {
  static const _side = 116.0, _reach = 38.0;
  Offset _at = Offset.zero;

  void _to(Offset where) {
    final from = where - const Offset(_side / 2, _side / 2);
    setState(() => _at = from.distance > _reach ? from * (_reach / from.distance) : from);
    // Nothing for a thumb that only rests on it.
    final k = _at.distance < 6 ? 0.0 : 1 / _reach;
    widget.pushed(_at.dx * k, -_at.dy * k);
  }

  void _let() {
    setState(() => _at = Offset.zero);
    widget.pushed(0, 0);
  }

  @override
  Widget build(BuildContext context) => Semantics(
        label: tr('Go: push it the way you want to go'),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onPanDown: (d) => _to(d.localPosition),
          onPanUpdate: (d) => _to(d.localPosition),
          onPanEnd: (_) => _let(),
          onPanCancel: _let,
          child: SizedBox.square(
            dimension: _side,
            child: CustomPaint(painter: _StickPainter(_at, Theme.of(context).colorScheme.primary)),
          ),
        ),
      );
}

class _StickPainter extends CustomPainter {
  const _StickPainter(this.at, this.colour);

  final Offset at;
  final Color colour;

  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero);
    canvas
      ..drawCircle(c, size.width / 2 - 2, Paint()..color = Colors.white.withValues(alpha: 0.65))
      ..drawCircle(c, size.width / 2 - 2, Paint()..color = colour.withValues(alpha: 0.5)..style = PaintingStyle.stroke..strokeWidth = 1.5);
    for (var k = 0; k < 4; k++) {
      canvas
        ..save()
        ..translate(c.dx, c.dy)
        ..rotate(k * math.pi / 2)
        ..drawPath(Path()..addPolygon(const [Offset(-6, -42), Offset(0, -49), Offset(6, -42)], false),
            Paint()..color = colour..style = PaintingStyle.stroke..strokeWidth = 2.5..strokeCap = StrokeCap.round)
        ..restore();
    }
    canvas.drawCircle(c + at, 20, Paint()..color = colour);
  }

  @override
  bool shouldRepaint(_StickPainter old) => old.at != at || old.colour != colour;
}

/// Held, one goes up or down in flight.
class LiftButton extends StatelessWidget {
  const LiftButton({super.key, required this.up, required this.held});

  final bool up;
  final ValueChanged<bool> held;

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        label: up ? tr('Up') : tr('Down'),
        // The finger itself, not a tap: a tap ends when it is held long.
        child: Listener(
          behavior: HitTestBehavior.opaque,
          onPointerDown: (_) => held(true),
          onPointerUp: (_) => held(false),
          onPointerCancel: (_) => held(false),
          child: Container(
            width: 52,
            height: 52,
            margin: const EdgeInsets.all(3),
            decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.75), shape: BoxShape.circle),
            child: Icon(up ? Icons.arrow_upward : Icons.arrow_downward, color: Theme.of(context).colorScheme.primary),
          ),
        ),
      );
}
