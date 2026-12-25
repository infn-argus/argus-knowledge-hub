import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/problem.dart';
import '../scene/tour.dart';
import 'providers.dart';

/// How much of a tour is on this phone: of its [plans], how many are [kept] (while [busy], how many were looked at).
typedef TourKept = ({int plans, int kept, bool busy});

/// Keeps the plans of all the stops of a tour that is followed, so that it goes on where there is no network
/// (docs/3d-architecture.md §16, T6). One plan after the other, under the rules of every saved copy (§9.6): encrypted,
/// asked for again only when changed, and gone with the right to them.
class TourKeeper extends Notifier<Map<String, TourKept>> {
  int _turn = 0;

  /// The tours that need not be looked at again: whole, or not to be had better by trying again.
  final _done = <String, (DateTime, String)>{};
  static const _again = Duration(minutes: 30);

  @override
  Map<String, TourKept> build() {
    ref.watch(workspaceIdProvider);
    _turn++;
    _done.clear();
    return const {};
  }

  /// [here]: the plan that is open, which is kept as it is read. A tour being kept, or kept a moment ago, is left alone.
  Future<void> begin(Tour t, {String? here}) async {
    // A browser has no room for them.
    if (kIsWeb || state[t.uid]?.busy == true) return;
    final plans = plansOf(t, first: here), all = plansOf(t).join(' ');
    if (_done[t.uid] case (final at, final which)? when which == all && DateTime.now().difference(at) < _again) return;
    stop();
    final turn = _turn, places = ref.read(locationRepositoryProvider), workspace = ref.read(workspaceIdProvider), models = <String>{};
    bool over() => !ref.mounted || turn != _turn || ref.read(workspaceIdProvider) != workspace;
    var looked = 0, cut = false;
    state = {...state, t.uid: (plans: plans.length, kept: 0, busy: true)};
    // The one that is open last: by then it is here.
    for (final p in [...plans.skip(1), plans.first]) {
      try {
        await places.keepPlan(p, models: models, over: over);
      } on Problem catch (e) {
        cut = e.code == ProblemCode.offline;
      } catch (_) {
        // What cannot be read is told by what is there in the end.
      }
      if (over()) return;
      if (cut) break;
      state = {...state, t.uid: (plans: plans.length, kept: ++looked, busy: true)};
    }
    final kept = await places.plansKept(plans);
    if (over()) return;
    if (!cut) _done[t.uid] = (DateTime.now(), all);
    state = {...state, t.uid: (plans: plans.length, kept: kept, busy: false)};
  }

  /// The tour was left: what is here stays, the rest is not fetched.
  void stop() {
    _turn++;
    state = {for (final e in state.entries) if (!e.value.busy) e.key: e.value};
  }
}

/// The plans of a tour, each once, in its order; [first] before the others, when it is one of them.
List<String> plansOf(Tour t, {String? first}) {
  final all = {for (final s in t.stops) s.planUid};
  return [if (all.contains(first)) first!, for (final p in all) if (p != first) p];
}

final tourKeeperProvider = NotifierProvider<TourKeeper, Map<String, TourKept>>(TourKeeper.new);

/// Whether these plans, one after the other with a space between, are all on this phone.
final plansOnPhoneProvider = FutureProvider.autoDispose.family<bool, String>((ref, plans) async {
  final all = plans.split(' ');
  return await ref.watch(locationRepositoryProvider).plansKept(all) == all.length;
});
