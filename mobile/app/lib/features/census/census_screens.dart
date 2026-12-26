import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../core/problem.dart';
import '../../domain/capture.dart' show EquipmentType;
import '../../domain/census.dart';
import '../../domain/models.dart' show LinkTarget;
import '../../i18n/i18n.dart';
import '../../widgets/common.dart';
import 'rack_drawing.dart';
import '../../widgets/pick_photo.dart';

/// The guided survey of a rack from the phone (docs/rack-census.md):
/// photograph the rack, confirm which rack it is and where; photograph each unit (and its label); take, correct or
/// type what was read; link each to a record or make a new one; review the whole rack; save. Every step is kept on
/// the server, so a survey left half-way is resumed from this list.
class CensusListScreen extends ConsumerWidget {
  const CensusListScreen({super.key});

  Future<void> _start(BuildContext context, WidgetRef ref, {String? rackUid}) async {
    try {
      final c = await ref.read(censusRepositoryProvider).start(rackUid: rackUid);
      ref.invalidate(openCensusesProvider);
      if (context.mounted) context.push('/census/${c.uid}');
    } on Problem catch (p) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final open = ref.watch(openCensusesProvider);
    return Scaffold(
      appBar: AppBar(title: Text(tr('Rack survey'))),
      body: ListView(children: [
        ListTile(
          title: Text(tr('Photograph a rack and its units')),
          subtitle: Text(tr('What is read on the photos is proposed, never filled in for you. Nothing changes in ARGUS '
              'until you review the whole rack and save it; you can stop and come back.')),
        ),
        ListTile(
          key: const Key('census-existing'),
          leading: const Icon(Icons.dns_outlined),
          title: Text(tr('A rack already in ARGUS')),
          subtitle: Text(tr('Find it by name or key')),
          onTap: () async {
            final rack = await pickRecord(context, ref, title: tr('Which rack?'), types: {tr('Rack')});
            if (rack != null && context.mounted) await _start(context, ref, rackUid: rack.uid);
          },
        ),
        ListTile(
          key: const Key('census-new'),
          leading: const Icon(Icons.add_box_outlined),
          title: Text(tr('A rack not recorded yet')),
          subtitle: Text(tr('Start from a photo of its front: the units seen on it are proposed, the rack too')),
          onTap: () => _start(context, ref),
        ),
        SectionHeader(tr('Left half-way')),
        ...open.when(
          data: (list) => list.isEmpty
              ? [ListTile(title: Text(tr('None.')))]
              : [
                  for (final c in list)
                    ListTile(
                      key: Key('census-resume-${c.uid}'),
                      leading: const Icon(Icons.play_circle_outline),
                      title: Text(c.rack ?? tr('A rack not identified yet')),
                      subtitle: Text(trn(c.items, '{n} unit so far', '{n} units so far')),
                      onTap: () => context.push('/census/${c.uid}'),
                    ),
                ],
          loading: () => [const LinearProgressIndicator()],
          error: (e, _) => [ProblemView(e, onRetry: () => ref.invalidate(openCensusesProvider))],
        ),
      ]),
    );
  }
}

/// Find a record by what it is called; with [types], only those.
Future<LinkTarget?> pickRecord(BuildContext context, WidgetRef ref, {required String title, Set<String>? types}) =>
    showModalBottomSheet<LinkTarget>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _RecordPicker(title: title, types: types),
    );

class _RecordPicker extends ConsumerStatefulWidget {
  const _RecordPicker({required this.title, this.types});
  final String title;
  final Set<String>? types;

  @override
  ConsumerState<_RecordPicker> createState() => _RecordPickerState();
}

class _RecordPickerState extends ConsumerState<_RecordPicker> {
  List<LinkTarget> _found = const [];
  bool _busy = false;

  Future<void> _search(String q) async {
    if (q.trim().length < 2) return;
    setState(() => _busy = true);
    try {
      final r = await ref.read(lookupRepositoryProvider).search(q.trim());
      final t = widget.types;
      setState(() => _found = r.assets.where((a) => t == null || t.contains(a.subtitle)).toList());
    } on Problem catch (p) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
        child: SizedBox(
          height: MediaQuery.of(context).size.height * 0.7,
          child: Column(children: [
            ListTile(title: Text(widget.title, style: Theme.of(context).textTheme.titleMedium)),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: TextField(
                key: const Key('record-picker-q'),
                autofocus: true,
                decoration: InputDecoration(hintText: tr('Name, key or serial'), prefixIcon: const Icon(Icons.search)),
                onSubmitted: _search,
                onChanged: (v) => v.length >= 3 ? _search(v) : null,
              ),
            ),
            if (_busy) const LinearProgressIndicator(),
            Expanded(
              child: ListView(children: [
                for (final a in _found)
                  ListTile(
                    title: Text(a.title ?? a.key ?? a.uid),
                    subtitle: Text([a.key, if (a.subtitle != null) builtIn(a.subtitle!)].whereType<String>().join(' · ')),
                    onTap: () => Navigator.of(context).pop(a),
                  ),
              ]),
            ),
          ]),
        ),
      );
}

String _percent(double? c) => c == null ? '' : tr(' · {round}% sure', {'round': (c * 100).round()});

/// One proposal: what was read, how sure, where — and "Use" to take it.
class CensusProposalTile extends StatelessWidget {
  const CensusProposalTile(this.p, {super.key, required this.onUse, this.taken = false});
  final CensusProposal p;
  final VoidCallback onUse;
  final bool taken;

  static String name(String f) => switch (f) {
        'start_u' => tr('Lowest unit (U)'),
        'height_u' => tr('Height (U)'),
        'product_model' => tr('Product model'),
        'type' => tr('Type'),
        _ => f[0].toUpperCase() + f.substring(1),
      };

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ListTile(
      key: Key('census-proposal-${p.field}'),
      dense: true,
      leading: Icon(p.weak ? Icons.help_outline : Icons.auto_awesome, color: p.weak ? scheme.tertiary : scheme.primary),
      title: Text('${name(p.field)}: ${p.display}'),
      subtitle: Text([
        p.source == 'catalogue' ? tr('from the catalogue') : tr('read on the {source}', {'source': word(p.source)}),
        if (p.evidence != null) '“${p.evidence}”',
        if (!p.grounded) tr('not seen in the photo: check it'),
      ].join(' · ') + _percent(p.confidence)),
      trailing: taken
          ? const Icon(Icons.check, key: Key('census-proposal-taken'))
          : TextButton(key: Key('census-use-${p.field}'), onPressed: onUse, child: Text(tr('Use'))),
    );
  }
}

/// A survey: the rack, its units, and the review before saving.
class CensusScreen extends ConsumerStatefulWidget {
  const CensusScreen({super.key, required this.uid});
  final String uid;

  @override
  ConsumerState<CensusScreen> createState() => _CensusScreenState();
}

class _CensusScreenState extends ConsumerState<CensusScreen> {
  bool _busy = false;

  Future<T?> _do<T>(Future<T> Function() f) async {
    setState(() => _busy = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final r = await f();
      ref.invalidate(censusProvider(widget.uid));
      ref.invalidate(censusReviewProvider(widget.uid));
      return r;
    } on Problem catch (p) {
      messenger.showSnackBar(SnackBar(content: Text(p.message)));
      return null;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _rackPhoto(String role) async {
    final photo = await pickPhoto(context, ref, title: tr('Photo of the rack'));
    if (photo == null) return;
    final out = await _do(() => ref.read(censusRepositoryProvider).photo(widget.uid, role, photo));
    if (out?.note != null && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(out!.note!)));
    }
  }

  Future<void> _unitPhoto() async {
    final photo = await pickPhoto(context, ref, title: tr('Photo of the rack'));
    if (photo == null) return;
    final out = await _do(() => ref.read(censusRepositoryProvider).photo(widget.uid, 'device', photo));
    if (out?.item != null && mounted) context.push('/census/${widget.uid}/unit/${out!.item}');
  }

  Future<void> _newRack(Census c) async {
    final values = await showModalBottomSheet<Map<String, Object?>>(
        context: context, isScrollControlled: true, builder: (_) => _NewRackSheet(rack: c.rack));
    if (values != null) await _do(() => ref.read(censusRepositoryProvider).setRack(widget.uid, values: values));
  }

  Future<void> _save() async {
    final out = await _do(() => ref.read(censusRepositoryProvider).apply(widget.uid));
    if (out == null || !mounted) return;
    ref.invalidate(openCensusesProvider);
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(trn(out.changes.length, '{name} saved: {n} unit.', '{name} saved: {n} units.', {'name': out.name}))));
    context.go('/asset/${out.uid}');
  }

  @override
  Widget build(BuildContext context) {
    final survey = ref.watch(censusProvider(widget.uid));
    return Scaffold(
      appBar: AppBar(title: Text(tr('Rack survey')), actions: [
        IconButton(
          tooltip: tr('Leave it for later'),
          icon: const Icon(Icons.pause_circle_outline),
          onPressed: () => context.pop(),
        ),
      ]),
      body: survey.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ProblemView(e, onRetry: () => ref.invalidate(censusProvider(widget.uid))),
        data: (c) => ListView(key: const Key('census-body'), children: [
          if (_busy) const LinearProgressIndicator(),
          if (c.state != 'open') NoticeBar(icon: Icons.info_outline, text: tr('This survey is {state}.', {'state': c.state})),
          SectionHeader(tr('1 · The rack')),
          ListTile(
            title: Text(c.rack.name),
            subtitle: Text(c.rack.isNew
                ? [
                    tr('Not recorded yet'),
                    if (c.rack.values['place_uid'] != null) tr('room chosen'),
                    if (c.rack.values['position_confirmed'] == true) tr('point on the plan confirmed'),
                  ].join(' · ')
                : tr('In ARGUS · {height} U', {'height': c.rack.height})),
            trailing: c.rack.isNew
                ? TextButton(key: const Key('census-rack-edit'), onPressed: () => _newRack(c), child: Text(tr('Identify')))
                : null,
          ),
          Wrap(spacing: 8, children: [
            OutlinedButton.icon(key: const Key('census-rack-front'), onPressed: _busy ? null : () => _rackPhoto('rack_front'),
                icon: const Icon(Icons.photo_camera_outlined),
                label: Text('${tr('Front')}${c.rack.photos.any((p) => p.role == 'rack_front') ? ' ✓' : ''}')),
            OutlinedButton.icon(key: const Key('census-rack-rear'), onPressed: _busy ? null : () => _rackPhoto('rack_rear'),
                icon: const Icon(Icons.photo_camera_back_outlined),
                label: Text('${tr('Rear')}${c.rack.photos.any((p) => p.role == 'rack_rear') ? ' ✓' : ''}')),
          ]),
          if (c.rack.isNew)
            for (final p in c.rack.proposals.values.where((p) => const {'name', 'key', 'units'}.contains(p.field)))
              CensusProposalTile(p, onUse: () => _do(() =>
                  ref.read(censusRepositoryProvider).setRack(widget.uid, values: {p.field: p.value}))),
          if (c.rack.seen != null && (c.rack.seen!.units.isNotEmpty || c.rack.seen!.note != null))
            _SeenUnits(key: ValueKey('seen-${c.rack.seen!.photo}-${c.rack.seen!.taken.length}'), census: c,
                enabled: !_busy && c.state == 'open',
                onTake: (units, topU, use, rack) => _do(() => ref.read(censusRepositoryProvider)
                    .takeSeen(widget.uid, units: units, topU: topU, use: use, rack: rack))),
          if (c.rack.isNew && c.rack.candidates.isNotEmpty) ...[
            ListTile(dense: true, title: Text(tr('It may be one already recorded:'))),
            for (final r in c.rack.candidates)
              ListTile(
                key: Key('census-rack-candidate-${r.uid}'),
                dense: true,
                title: Text(r.name),
                subtitle: Text([r.key, r.why].whereType<String>().join(' · ')),
                trailing: TextButton(
                    onPressed: () => _do(() => ref.read(censusRepositoryProvider).setRack(widget.uid, existing: r.uid)),
                    child: Text(tr('It is this one'))),
              ),
          ],
          SectionHeader(tr('2 · Its units')),
          RackDrawing(units: c.rack.height, items: c.items,
              onTap: (item) => context.push('/census/${widget.uid}/unit/${item.id}')),
          for (final i in c.items)
            ListTile(
              key: Key('census-unit-${i.id}'),
              leading: Icon(i.decision == 'skip'
                  ? Icons.remove_circle_outline
                  : i.span == null || i.decision == null
                      ? Icons.pending_outlined
                      : Icons.check_circle_outline),
              title: Text(i.title),
              subtitle: Text([
                if (i.span != null) 'U${i.span!.from}${i.span!.to > i.span!.from ? '–U${i.span!.to}' : ''}',
                switch (i.decision) { 'link' => tr('existing record'), 'create' => tr('new record'), 'skip' => tr('left out'), _ => tr('to decide') },
                if (i.duplicates.any((d) => d.strength != 'weak') && !i.duplicateChecked && i.decision != 'link')
                  tr('possible duplicate'),
              ].join(' · ')),
              onTap: () => context.push('/census/${widget.uid}/unit/${i.id}'),
            ),
          Padding(
            padding: const EdgeInsets.all(12),
            child: FilledButton.icon(key: const Key('census-unit-photo'), onPressed: _busy ? null : _unitPhoto,
                icon: const Icon(Icons.add_a_photo_outlined), label: Text(tr('Photograph a unit'))),
          ),
          SectionHeader(tr('3 · Review and save')),
          _Review(uid: widget.uid, onSave: _busy ? null : _save,
              onOpen: (item) => context.push('/census/${widget.uid}/unit/$item')),
          const SizedBox(height: 24),
        ]),
      ),
    );
  }
}

/// The units seen on the photo of the whole rack, top down: chosen, counted down from the top unit said, taken into
/// the survey at once — and the rack itself made a new record with them, when it is not in ARGUS.
class _SeenUnits extends StatefulWidget {
  const _SeenUnits({super.key, required this.census, required this.enabled, required this.onTake});
  final Census census;
  final bool enabled;
  final Future<Object?> Function(List<int> units, int? topU, bool use, bool rack) onTake;

  @override
  State<_SeenUnits> createState() => _SeenUnitsState();
}

class _SeenUnitsState extends State<_SeenUnits> {
  late final CensusSeen seen = widget.census.rack.seen!;
  late final Set<int> _chosen = {for (var i = 0; i < seen.units.length; i++) if (!seen.taken.contains(i)) i};
  final _top = TextEditingController();
  bool _use = true;
  bool _rack = true;

  @override
  void dispose() {
    _top.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isNew = widget.census.rack.isNew;
    final free = [for (var i = 0; i < seen.units.length; i++) if (!seen.taken.contains(i)) i];
    final n = _chosen.where(free.contains).length;
    final muted = Theme.of(context).textTheme.bodySmall;
    return Column(key: const Key('census-seen'), crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionHeader(tr('Seen on the photo of the {face}', {'face': word(seen.face)}), trailing: '${seen.units.length}'),
      if (seen.note != null) ListTile(dense: true, title: Text(seen.note!)),
      for (var i = 0; i < seen.units.length; i++)
        CheckboxListTile(
          key: Key('census-seen-$i'),
          dense: true,
          value: seen.taken.contains(i) || _chosen.contains(i),
          onChanged: !widget.enabled || seen.taken.contains(i)
              ? null
              : (v) => setState(() => v == true ? _chosen.add(i) : _chosen.remove(i)),
          title: Text('${i + 1}. ${seen.units[i].title}'),
          subtitle: Text([
            seen.units[i].type != null ? builtIn(seen.units[i].type!) : (seen.units[i].kind == null ? tr('type not read') : tr('{kind} (not a type here)', {'kind': seen.units[i].kind})),
            '${seen.units[i].heightU ?? '?'} U',
            if (seen.units[i].gapAboveU > 0) tr('{gapAboveU} U empty above', {'gapAboveU': seen.units[i].gapAboveU}),
            if (seen.units[i].startU != null) tr('at U{startU}', {'startU': seen.units[i].startU}),
            if (seen.units[i].confidence != null) '${(seen.units[i].confidence! * 100).round()}%',
            if (seen.taken.contains(i)) tr('in the survey'),
          ].join(' · '), style: muted),
        ),
      if (free.isNotEmpty && widget.enabled)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            TextField(
              key: const Key('census-seen-top'),
              controller: _top,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                  labelText: tr('Top unit of the first one (U), to count the others down'),
                  hintText: '${widget.census.rack.recordUid != null ? widget.census.rack.height : widget.census.rack.values['units'] ?? ''}'),
            ),
            SwitchListTile(
              key: const Key('census-seen-use'),
              contentPadding: EdgeInsets.zero,
              value: _use,
              onChanged: (v) => setState(() => _use = v),
              title: Text(tr('Use what was read as the values')),
              subtitle: Text(tr('Each still to check; a name not written on a unit is made up and says so')),
            ),
            if (isNew)
              SwitchListTile(
                key: const Key('census-seen-rack'),
                contentPadding: EdgeInsets.zero,
                value: _rack,
                onChanged: (v) => setState(() => _rack = v),
                title: Text(tr('Record the rack itself too, as a new record')),
              ),
            FilledButton.icon(
              key: const Key('census-seen-take'),
              onPressed: n == 0
                  ? null
                  : () => widget.onTake(_chosen.where(free.contains).toList()..sort(), int.tryParse(_top.text.trim()),
                      _use, isNew && _rack),
              icon: const Icon(Icons.playlist_add),
              label: Text(trn(n, 'Add {n} unit to the survey', 'Add {n} units to the survey')),
            ),
          ]),
        ),
    ]);
  }
}

class _Review extends ConsumerWidget {
  const _Review({required this.uid, required this.onSave, required this.onOpen});
  final String uid;
  final VoidCallback? onSave;
  final void Function(String item) onOpen;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final review = ref.watch(censusReviewProvider(uid));
    return review.when(
      loading: () => const LinearProgressIndicator(),
      error: (e, _) => ProblemView(e, onRetry: () => ref.invalidate(censusReviewProvider(uid))),
      data: (r) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        for (final m in r.missing)
          ListTile(
            key: Key('census-missing-${m.item ?? 'rack'}-${m.field}'),
            dense: true,
            leading: const Icon(Icons.edit_note),
            title: Text(m.message),
            onTap: m.item == null ? null : () => onOpen(m.item!),
          ),
        for (final p in r.problems)
          ListTile(dense: true, leading: Icon(Icons.error_outline, color: Theme.of(context).colorScheme.error), title: Text(p)),
        if (r.ok) ...[
          for (final ch in r.changes) ListTile(dense: true, leading: const Icon(Icons.arrow_right), title: Text(ch)),
          if (r.newRecords > 0) ListTile(dense: true, title: Text(trn(r.newRecords, '{n} new record will be made.', '{n} new records will be made.'))),
        ],
        Padding(
          padding: const EdgeInsets.all(12),
          child: FilledButton(
            key: const Key('census-save'),
            onPressed: r.ok ? onSave : null,
            child: Text(r.ok ? tr('Save the rack') : tr('Resolve what is listed first')),
          ),
        ),
      ]),
    );
  }
}

class _NewRackSheet extends ConsumerStatefulWidget {
  const _NewRackSheet({required this.rack});
  final CensusRack rack;

  @override
  ConsumerState<_NewRackSheet> createState() => _NewRackSheetState();
}

class _NewRackSheetState extends ConsumerState<_NewRackSheet> {
  late final _name = TextEditingController(text: (widget.rack.values['name'] ?? '').toString());
  late final _key = TextEditingController(text: (widget.rack.values['key'] ?? '').toString());
  late final _units = TextEditingController(text: '${widget.rack.values['units'] ?? 42}');
  String? _room = '';
  String? _roomName;
  ({String plan, double x, double y})? _point;

  @override
  void initState() {
    super.initState();
    _room = widget.rack.values['place_uid'] as String?;
    final p = widget.rack.values;
    if (p['plan_uid'] != null && p['x'] != null && p['position_confirmed'] == true) {
      _point = (plan: p['plan_uid'] as String, x: (p['x'] as num).toDouble(), y: (p['y'] as num).toDouble());
    }
  }

  Future<void> _pickPoint() async {
    final room = _room;
    if (room == null) return;
    final plans = await ref.read(locationRepositoryProvider).plansFor([room]);
    if (!mounted) return;
    if (plans.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('That room has no floor plan.'))));
      return;
    }
    final plan = plans.first.plan;
    final at = await context.push<Offset>('/plan/${plan.uid}?pick=1');
    if (at != null) setState(() => _point = (plan: plan.uid, x: at.dx, y: at.dy));
  }

  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom, left: 16, right: 16, top: 12),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(tr('The new rack'), style: Theme.of(context).textTheme.titleMedium),
          TextField(key: const Key('census-rack-name'), controller: _name, decoration: InputDecoration(labelText: tr('Name'))),
          TextField(key: const Key('census-rack-key'), controller: _key,
              decoration: InputDecoration(labelText: tr('Identifier on its label (optional)'))),
          TextField(key: const Key('census-rack-units'), controller: _units, keyboardType: TextInputType.number,
              decoration: InputDecoration(labelText: tr('Height in units (U)'))),
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(_roomName ?? (_room == null ? tr('Which room is it in?') : tr('Room chosen'))),
            trailing: TextButton(
              key: const Key('census-rack-room'),
              onPressed: () async {
                final r = await pickRecord(context, ref, title: tr('Which room?'));
                if (r != null) setState(() { _room = r.uid; _roomName = r.title; _point = null; });
              },
              child: Text(tr('Choose')),
            ),
          ),
          ListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(_point == null ? tr('Its point on the floor plan (optional)') : tr('Point on the plan confirmed')),
            trailing: TextButton(key: const Key('census-rack-point'), onPressed: _room == null ? null : _pickPoint,
                child: Text(_point == null ? tr('Choose on the plan') : tr('Change'))),
          ),
          FilledButton(
            key: const Key('census-rack-done'),
            onPressed: () => Navigator.of(context).pop(<String, Object?>{
              'name': _name.text.trim(),
              if (_key.text.trim().isNotEmpty) 'key': _key.text.trim(),
              'units': int.tryParse(_units.text.trim()),
              'place_uid': _room,
              if (_point != null) ...{'plan_uid': _point!.plan, 'x': _point!.x, 'y': _point!.y, 'position_confirmed': true},
            }),
            child: Text(tr('Done')),
          ),
          const SizedBox(height: 16),
        ]),
      );
}

/// One unit: its photos, what was read, the values taken or typed, which record it is, and where in the rack.
class CensusUnitScreen extends ConsumerStatefulWidget {
  const CensusUnitScreen({super.key, required this.uid, required this.item});
  final String uid;
  final String item;

  @override
  ConsumerState<CensusUnitScreen> createState() => _CensusUnitScreenState();
}

class _CensusUnitScreenState extends ConsumerState<CensusUnitScreen> {
  bool _busy = false;

  Future<void> _set({Map<String, Object?>? values, String? decision, String? assetUid, bool? duplicateChecked}) async {
    setState(() => _busy = true);
    try {
      await ref.read(censusRepositoryProvider).setItem(widget.uid, widget.item, values: values, decision: decision,
          assetUid: assetUid, duplicateChecked: duplicateChecked);
      ref.invalidate(censusProvider(widget.uid));
      ref.invalidate(censusReviewProvider(widget.uid));
    } on Problem catch (p) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _photo(String role) async {
    final photo = await pickPhoto(context, ref, title: tr('Photo of the rack'));
    if (photo == null) return;
    setState(() => _busy = true);
    try {
      final out = await ref.read(censusRepositoryProvider).photo(widget.uid, role, photo, item: widget.item);
      ref.invalidate(censusProvider(widget.uid));
      if (out.note != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(out.note!)));
    } on Problem catch (p) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _type(String field, CensusItem item, {bool number = false}) async {
    final c = TextEditingController(text: '${item.value(field) ?? ''}');
    final v = await showDialog<String>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text(CensusProposalTile.name(field)),
        content: TextField(key: Key('census-type-$field'), controller: c, autofocus: true,
            keyboardType: number ? TextInputType.number : TextInputType.text),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d), child: Text(tr('Cancel'))),
          FilledButton(key: const Key('census-type-ok'), onPressed: () => Navigator.pop(d, c.text.trim()), child: const Text('OK')),
        ],
      ),
    );
    if (v == null) return;
    await _set(values: {field: v.isEmpty ? null : (number ? int.tryParse(v) : v)});
  }

  Future<void> _chooseType() async {
    final types = await ref.read(objectTypesProvider.future);
    if (!mounted) return;
    final t = await showModalBottomSheet<EquipmentType>(
      context: context,
      builder: (_) => ListView(children: [for (final t in types) ListTile(title: Text(t.name), onTap: () => Navigator.pop(context, t))]),
    );
    if (t != null) await _set(values: {'type': {'value': t.uid, 'source': 'person'}});
  }

  @override
  Widget build(BuildContext context) {
    final survey = ref.watch(censusProvider(widget.uid));
    return Scaffold(
      appBar: AppBar(title: Text(tr('Unit'))),
      body: survey.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ProblemView(e, onRetry: () => ref.invalidate(censusProvider(widget.uid))),
        data: (c) {
          final i = c.item(widget.item);
          if (i == null) return Center(child: Text(tr('This unit was removed from the survey.')));
          final fields = ['type', 'name', 'manufacturer', 'model', 'serial', 'height_u', 'start_u', 'face'];
          return ListView(key: const Key('census-unit-body'), children: [
            if (_busy) const LinearProgressIndicator(),
            ListTile(title: Text(i.title), subtitle: Text(i.hasLabel
                ? trn(i.photos.length, '{n} photo, label included', '{n} photos, label included')
                : trn(i.photos.length, '{n} photo', '{n} photos'))),
            Wrap(spacing: 8, children: [
              OutlinedButton.icon(onPressed: _busy ? null : () => _photo('device'), icon: const Icon(Icons.photo_camera_outlined),
                  label: Text(tr('Another view'))),
              OutlinedButton.icon(key: const Key('census-label-photo'), onPressed: _busy ? null : () => _photo('label'),
                  icon: const Icon(Icons.qr_code_2), label: Text(tr('Its label'))),
            ]),
            if (i.note != null) NoticeBar(icon: Icons.info_outline, text: i.note!),
            SectionHeader(tr('Read on the photos')),
            if (i.proposals.isEmpty) ListTile(dense: true, title: Text(tr('Nothing was read: type what you see.'))),
            for (final p in i.proposals.values)
              CensusProposalTile(p, taken: i.values[p.field]?.value == p.value && i.values[p.field]?.source == p.source,
                  onUse: () => _set(values: {p.field: p.taken()})),
            SectionHeader(tr('Its values')),
            for (final f in fields)
              ListTile(
                key: Key('census-value-$f'),
                dense: true,
                title: Text(CensusProposalTile.name(f)),
                subtitle: Text(i.value(f) == null
                    ? (f == 'start_u' || f == 'height_u' || f == 'serial' || f == 'model' ? tr('not read — type it') : '—')
                    : '${f == 'type' ? (i.proposals['type']?.label ?? i.value(f)) : i.value(f)}'
                        ' · ${i.values[f]!.source == 'person' ? tr('typed') : tr('from the {source}', {'source': word(i.values[f]!.source)})}'),
                trailing: const Icon(Icons.edit, size: 18),
                onTap: () => f == 'type'
                    ? _chooseType()
                    : f == 'face'
                        ? _set(values: {'face': i.value('face') == 'rear' ? 'front' : 'rear'})
                        : _type(f, i, number: f.endsWith('_u')),
              ),
            SectionHeader(tr('Where in the rack')),
            RackDrawing(
              units: c.rack.height,
              items: c.items,
              current: i.id,
              onPickU: (u) => _set(values: {'start_u': u}),
            ),
            SectionHeader(tr('Which record')),
            if (i.duplicates.isNotEmpty) ...[
              for (final d in i.duplicates)
                ListTile(
                  key: Key('census-duplicate-${d.uid}'),
                  dense: true,
                  leading: Icon(Icons.content_copy, color: d.strength == 'strong' ? Theme.of(context).colorScheme.error : null),
                  title: Text(tr('May be {name}', {'name': d.key ?? d.name})),
                  subtitle: Text('${d.why}${d.mountedIn == null ? '' : tr(' · now in {mountedIn}', {'mountedIn': d.mountedIn})}'),
                  trailing: TextButton(onPressed: () => _set(assetUid: d.uid), child: Text(tr('It is this one'))),
                ),
              if (i.decision == 'create')
                CheckboxListTile(
                  key: const Key('census-not-duplicate'),
                  dense: true,
                  value: i.duplicateChecked,
                  onChanged: (v) => _set(duplicateChecked: v ?? false),
                  title: Text(tr('I checked: it is another unit')),
                ),
            ],
            RadioGroup<String>(
              groupValue: i.decision,
              onChanged: (v) async {
                if (v == 'link') {
                  final r = await pickRecord(context, ref, title: tr('Which record is it?'));
                  if (r != null) await _set(assetUid: r.uid);
                } else if (v != null) {
                  await _set(decision: v);
                }
              },
              child: Column(children: [
                RadioListTile<String>(key: const Key('census-decision-link'), value: 'link', title: Text(tr('A record already in ARGUS'))),
                RadioListTile<String>(key: const Key('census-decision-create'), value: 'create', title: Text(tr('A new record'))),
                RadioListTile<String>(key: const Key('census-decision-skip'), value: 'skip', title: Text(tr('Leave it out'))),
              ]),
            ),
            TextButton(
              onPressed: () async {
                await ref.read(censusRepositoryProvider).removeItem(widget.uid, widget.item);
                ref.invalidate(censusProvider(widget.uid));
                ref.invalidate(censusReviewProvider(widget.uid));
                if (context.mounted) context.pop();
              },
              child: Text(tr('Remove this unit from the survey')),
            ),
          ]);
        },
      ),
    );
  }
}
