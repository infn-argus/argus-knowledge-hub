import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/providers.dart';
import '../../core/problem.dart';
import '../../i18n/i18n.dart';
import '../../scene/document.dart';
import '../../scene/find.dart';
import '../../scene/route.dart';
import '../../scene/shapes.dart' show rgbOf;

/// Choosing a record by typing: those on the plan at once, and with [everywhere] what ARGUS
/// finds otherwise too.
/// Answers with its uid.
class FindRecordSheet extends ConsumerStatefulWidget {
  const FindRecordSheet({super.key, required this.title, required this.document, this.everywhere = false});

  final String title;
  final SceneDocument document;
  final bool everywhere;

  static Future<String?> show(BuildContext context, {required String title, required SceneDocument document, bool everywhere = false}) =>
      showModalBottomSheet<String>(
        context: context,
        isScrollControlled: true,
        showDragHandle: true,
        useSafeArea: true,
        builder: (_) => FindRecordSheet(title: title, document: document, everywhere: everywhere),
      );

  @override
  ConsumerState<FindRecordSheet> createState() => _FindRecordSheetState();
}

class _FindRecordSheetState extends ConsumerState<FindRecordSheet> {
  String _text = '';
  List<SceneRecord> _elsewhere = const [];
  Object? _problem;
  Timer? _wait;

  @override
  void dispose() {
    _wait?.cancel();
    super.dispose();
  }

  void _typed(String text) {
    setState(() {
      _text = text;
      _elsewhere = const [];
      _problem = null;
    });
    _wait?.cancel();
    if (!widget.everywhere || text.trim().length < 2) return;
    _wait = Timer(const Duration(milliseconds: 350), () async {
      try {
        final r = await ref.read(lookupRepositoryProvider).search(text.trim());
        if (!mounted || _text != text) return;
        setState(() => _elsewhere = [for (final a in r.assets) SceneRecord(uid: a.uid, key: a.key, name: a.title, type: a.subtitle)]);
      } catch (e) {
        if (mounted && _text == text) setState(() => _problem = e);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final here = findIn(widget.document.selectable, _text).take(40).toList(), known = {for (final r in here) r.uid};
    final away = [for (final r in _elsewhere) if (!known.contains(r.uid)) r];
    Widget row(SceneRecord r) => ListTile(
          key: Key('plan3d-found-${r.uid}'),
          dense: true,
          title: Text(r.title),
          subtitle: Text([if (r.type != null) builtIn(r.type!), if (r.key != r.title) r.key].whereType<String>().where((t) => t.isNotEmpty).join(' · ')),
          onTap: () => Navigator.of(context).pop(r.uid),
        );
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: TextField(
            key: const Key('plan3d-find-text'),
            autofocus: true,
            decoration: InputDecoration(labelText: widget.title, hintText: tr('Name, key or type'), prefixIcon: const Icon(Icons.search)),
            onChanged: _typed,
          ),
        ),
        Flexible(
          child: ListView(shrinkWrap: true, children: [
            ...here.map(row),
            if (away.isNotEmpty) ...[
              Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 0), child: Text(tr('More from ARGUS'), style: Theme.of(context).textTheme.labelLarge)),
              ...away.map(row),
            ],
            if (_problem case final p?)
              ListTile(dense: true, title: Text(tr('Only this plan was searched: {why}', {'why': p is Problem ? p.message : tr('ARGUS did not answer.')})))
            else if (!widget.everywhere && _text.trim().length > 1 && here.isEmpty)
              ListTile(dense: true, title: Text(tr('Nothing on this plan is called this.'))),
          ]),
        ),
      ]),
    );
  }
}

/// What a record is related to, among what the plan shows. Answers with the uid of the one touched.
class RelationsSheet extends StatefulWidget {
  const RelationsSheet({super.key, required this.document, required this.uid, required this.lines, required this.showLines});

  final SceneDocument document;
  final String uid;
  final bool lines;
  final ValueChanged<bool> showLines;

  @override
  State<RelationsSheet> createState() => _RelationsSheetState();
}

class _RelationsSheetState extends State<RelationsSheet> {
  late bool _lines = widget.lines;

  @override
  Widget build(BuildContext context) => SafeArea(
        child: ListView(shrinkWrap: true, children: [
          SwitchListTile(
            key: const Key('plan3d-relations-lines'),
            title: Text(tr('Show them as lines')),
            value: _lines,
            onChanged: (v) {
              setState(() => _lines = v);
              widget.showLines(v);
            },
          ),
          for (final (k, r) in widget.document.relationsOf(widget.uid).indexed)
            () {
              final out = r.from == widget.uid, other = out ? r.to : r.from, name = widget.document.record(other)?.title ?? other;
              return ListTile(
                key: Key('plan3d-relation-$k'),
                dense: true,
                leading: Icon(Icons.circle, size: 12, color: Color(0xff000000 | rgbOf(r.colour))),
                title: Text(out
                    ? '${builtIn(r.type)} $name'
                    : tr('{name} {relation} it', {'name': name, 'relation': builtIn(r.type)})),
                onTap: () => Navigator.of(context).pop(other),
              );
            }(),
        ]),
      );
}

String _far(double m) => m < 1000 ? '${m.round()} m' : '${(m / 1000).toStringAsFixed(1)} km';

/// The way to walk to a record: how far, what it goes through, plan by plan.
class RoutePanel extends StatelessWidget {
  const RoutePanel({super.key, required this.answer, required this.planUid, required this.stepFree, required this.setStepFree,
      required this.fromElsewhere, required this.openPlan, this.walkIt, required this.close});

  final AsyncValue<RouteAnswer> answer;
  final String planUid;
  final bool stepFree;
  final ValueChanged<bool> setStepFree;
  final VoidCallback fromElsewhere, close;

  /// Null when none of it is on this plan.
  final VoidCallback? walkIt;
  final void Function(String planUid) openPlan;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), a = answer.value;
    final problem = answer.hasError ? (answer.error is Problem ? (answer.error! as Problem).message : tr('The way could not be found.')) : null;
    return Material(
      key: const Key('plan3d-route'),
      elevation: 4,
      child: SafeArea(
        top: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.4),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Row(children: [
                Expanded(child: Text(a == null ? tr('The way there') : tr('The way to {to}', {'to': a.to}), style: theme.textTheme.titleMedium)),
                IconButton(key: const Key('plan3d-route-close'), tooltip: tr('Close'), icon: const Icon(Icons.close), onPressed: close),
              ]),
              if (answer.isLoading) const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: LinearProgressIndicator()),
              if (!answer.isLoading && problem != null) Text(problem, style: TextStyle(color: theme.colorScheme.error)),
              if (!answer.isLoading && a != null && !a.found) Text(a.reason ?? tr('There is no way there.')),
              if (!answer.isLoading && a != null && a.found) ...[
                Text(a.from == null
                    ? tr('{distance}, about {n} min', {'distance': _far(a.metres), 'n': a.minutes})
                    : tr('{distance}, about {n} min from {place}', {'distance': _far(a.metres), 'n': a.minutes, 'place': a.from}), style: theme.textTheme.bodyLarge),
                if (a.restricted.isNotEmpty)
                  Container(
                    key: const Key('plan3d-route-restricted'),
                    width: double.infinity,
                    margin: const EdgeInsets.symmetric(vertical: 8),
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(color: theme.colorScheme.errorContainer, borderRadius: BorderRadius.circular(6)),
                    child: Text(
                        '${tr('It goes through what is not entered freely:')}\n'
                        '${[for (final r in a.restricted) '• ${r.name}${r.why == null ? '' : ': ${word(r.why!)}'}'].join('\n')}\n'
                        '${tr('ARGUS does not know whether you may enter: ask before you go.')}',
                        style: TextStyle(color: theme.colorScheme.onErrorContainer)),
                  ),
                for (final leg in a.legs) ...[
                  if (leg.planUid == planUid)
                    Text(_leg(leg.planName, _far(leg.metres), leg.by), style: theme.textTheme.titleSmall)
                  else
                    TextButton(
                      key: Key('plan3d-leg-${leg.planUid}'),
                      style: TextButton.styleFrom(padding: EdgeInsets.zero),
                      onPressed: () => openPlan(leg.planUid),
                      child: Text(_leg(leg.planName, _far(leg.metres), leg.by)),
                    ),
                  if (leg.thenPlan != null)
                    Text(switch (leg.thenKind) {
                      'door' || 'exit' => tr('Out to {plan}', {'plan': leg.thenPlan}),
                      'stairs' => tr('Then the stairs to {plan}', {'plan': leg.thenPlan}),
                      'lift' => tr('Then the lift to {plan}', {'plan': leg.thenPlan}),
                      'ramp' => tr('Then the ramp to {plan}', {'plan': leg.thenPlan}),
                      _ => tr('Then on to {plan}', {'plan': leg.thenPlan}),
                    },
                        style: theme.textTheme.bodySmall),
                ],
                for (final u in a.unsure) Text(u, style: theme.textTheme.bodySmall),
              ],
              if (!answer.isLoading && a != null && a.onDevice)
                Text(tr('Worked out on this phone, without the network. What was closed or changed since you last opened this plan online is not known.'),
                    key: const Key('plan3d-route-kept'), style: theme.textTheme.bodySmall),
              Wrap(alignment: WrapAlignment.spaceBetween, crossAxisAlignment: WrapCrossAlignment.center, spacing: 16, children: [
                if (!answer.isLoading && walkIt != null)
                  FilledButton.tonalIcon(key: const Key('plan3d-route-walk'), onPressed: walkIt, icon: const Icon(Icons.directions_walk), label: Text(tr('Walk it'))),
                TextButton(key: const Key('plan3d-route-from'), onPressed: fromElsewhere, child: Text(tr('From somewhere else'))),
                Row(mainAxisSize: MainAxisSize.min, children: [
                  Text(tr('Without steps')),
                  Switch(key: const Key('plan3d-route-steps'), value: stepFree, onChanged: setStepFree),
                ]),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}

/// "Ground floor: 40 m by Corridor A, Hall".
String _leg(String? plan, String far, List<String> by) => by.isEmpty
    ? '$plan: $far'
    : tr('{plan}: {distance} by {places}', {'plan': plan, 'distance': far, 'places': by.join(', ')});
