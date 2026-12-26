import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../core/problem.dart';
import '../../domain/capture.dart';
import '../../i18n/i18n.dart';
import '../../widgets/common.dart';
import '../places/location_reviews_screen.dart';

/// What waits for this person's check: the review items routed to them and the locations seen in the field, one at
/// a time, with their evidence (flutter-app-design
/// §4.2 `review`). Only the decisions the server allows from the field are offered; the rest say
/// to decide on the web, where the full record and the graph are.
class ReviewScreen extends ConsumerStatefulWidget {
  const ReviewScreen({super.key});

  @override
  ConsumerState<ReviewScreen> createState() => _ReviewScreenState();
}

class _ReviewScreenState extends ConsumerState<ReviewScreen> {
  final _pages = PageController();
  final _done = <String>{};
  bool _busy = false;

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  Future<String?> _ask(String title, String label, {bool required = true}) => showDialog<String>(
        context: context,
        builder: (_) => _TextDialog(title: title, label: label, required: required),
      );

  Future<void> _decide(ReviewItem item, String decision) async {
    String? reason;
    Object? value;
    if (decision == 'reject' || decision == 'resolve' || decision == 'dismissed') {
      reason = await _ask(decision == 'resolve' ? tr('What was the difference?') : tr('Why?'), tr('Reason'));
      if (reason == null) return;
    }
    if (decision == 'edit') {
      value = await _ask(tr('The correct value'), ProposalLabel.of(item));
      if (value == null) return;
    }
    setState(() => _busy = true);
    try {
      await ref.read(reviewRepositoryProvider).decide(item, decision, reason: reason, value: value);
      setState(() => _done.add(item.key));
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('${item.title}: ${lowerFirst(_label(decision))}.')));
      }
    } on Problem catch (p) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final features = ref.watch(workspaceFeaturesProvider).value;
    // Where locations cannot be asked for, the rest is still to check.
    final places = features == null || features.contains('map')
        ? ref.watch(locationReviewsProvider).value ?? const []
        : const [];
    final r = ref.watch(myReviewItemsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(tr('To check'))),
      body: r.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ProblemView(e, onRetry: () => ref.invalidate(myReviewItemsProvider)),
        data: (all) {
          final items = all.where((i) => !_done.contains(i.key)).toList();
          if (items.isEmpty && places.isEmpty) return Center(child: Text(tr('Nothing is waiting for you.')));
          return Column(children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
              child: Row(children: [
                IconButton(
                  key: const Key('review-previous'),
                  tooltip: tr('Previous'),
                  onPressed: () => _pages.previousPage(duration: const Duration(milliseconds: 200), curve: Curves.easeOut),
                  icon: const Icon(Icons.chevron_left),
                ),
                Expanded(
                  child: Text(tr('{n} waiting', {'n': items.length + places.length}), key: const Key('review-count'), textAlign: TextAlign.center),
                ),
                IconButton(
                  key: const Key('review-next'),
                  tooltip: tr('Next'),
                  onPressed: () => _pages.nextPage(duration: const Duration(milliseconds: 200), curve: Curves.easeOut),
                  icon: const Icon(Icons.chevron_right),
                ),
              ]),
            ),
            Expanded(
              child: PageView(
                controller: _pages,
                children: [for (final i in items) _card(i), for (final o in places) LocationReviewCard(o)],
              ),
            ),
          ]);
        },
      ),
    );
  }

  Widget _card(ReviewItem item) {
    final theme = Theme.of(context);
    final d = item.detail;
    final lines = <(String, String)>[];
    switch (item.kind) {
      case 'replacement_proposal':
        final incoming = BriefRecord.fromJson(d['incoming']);
        final current = d['current'] is Map ? BriefRecord.fromJson((d['current'] as Map)['unit']) : null;
        lines.addAll([
          (tr('Installed now'), current?.label ?? tr('nothing')),
          (tr('To install'), incoming?.label ?? '?'),
          (tr('Why it waits'), ((d['reasons'] as List?) ?? const []).join('; ')),
          (tr('Submitted by'), '${d['submitted_by'] ?? ''}'),
        ]);
      case 'outgoing_discrepancy':
        lines.addAll([
          (tr('Recorded'), BriefRecord.fromJson(d['recorded'])?.label ?? tr('nothing')),
          (tr('Found in place'), BriefRecord.fromJson(d['scanned'])?.label ?? tr('not identified')),
          (tr('Reported by'), '${d['submitted_by'] ?? ''}'),
        ]);
      case 'stale_command':
        lines.addAll([
          (tr('Submitted'), '${(d['command'] as Map?)?['changes'] ?? d['command']}'),
          (tr('Current'), '${d['current']}'),
          (tr('By'), '${d['submitted_by'] ?? ''}'),
        ]);
      case 'ai_proposal':
        lines.addAll([
          (tr('Field'), '${d['predicate']}'.replaceFirst('attr:', '')),
          (tr('Proposed'), '${d['value']}'),
          if (d['confidence'] != null) (tr('Confidence'), '${((d['confidence'] as num) * 100).round()}%'),
          if (d['quote'] != null) (tr('Read in'), '“${d['quote']}”'),
        ]);
    }
    final evidence = d['evidence'];
    return ListView(key: Key('review-${item.key}'), padding: const EdgeInsets.all(16), children: [
      Text(item.title, style: theme.textTheme.titleLarge),
      const SizedBox(height: 4),
      Wrap(spacing: 8, children: [
        StatusChip(word(item.queue)),
        StatusChip(trn(item.age, '{n} working day', '{n} working days'), tone: item.overdue ? theme.colorScheme.error : null),
      ]),
      if (item.record != null)
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.place_outlined),
          title: Text(item.record!.label),
          subtitle: Text(builtIn(item.record!.type ?? '')),
          onTap: item.record!.uid == null ? null : () => context.push('/asset/${item.record!.uid}'),
        ),
      for (final (k, v) in lines)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            SizedBox(width: 120, child: Text(k, style: theme.textTheme.labelLarge)),
            Expanded(child: SelectableText(v)),
          ]),
        ),
      if (evidence is Map && evidence.isNotEmpty) ...[
        const SizedBox(height: 8),
        Text(tr('Evidence'), style: theme.textTheme.labelLarge),
        for (final e in evidence.entries) Text('${e.key}: ${e.value}'),
      ],
      const SizedBox(height: 20),
      if (item.decisions.isEmpty)
        NoticeBar(icon: Icons.computer, text: tr('Decide this on the web, with the full record and the graph.'))
      else
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final dec in item.decisions)
            (dec == 'confirm' || dec == 'applied' || dec == 'resolve' ? FilledButton.new : OutlinedButton.new)(
              key: Key('decide-${item.id}-$dec'),
              onPressed: _busy ? null : () => _decide(item, dec),
              child: Text(_label(dec)),
            ),
        ]),
    ]);
  }

  static String _label(String decision) => switch (decision) {
        'confirm' => tr('Confirm'),
        'reject' => tr('Reject'),
        'edit' => tr('Correct'),
        'resolve' => tr('Resolved'),
        'applied' => tr('I redid it'),
        'dismissed' => tr('Dismiss'),
        _ => decision,
      };
}

class ProposalLabel {
  static String of(ReviewItem i) => '${i.detail['predicate'] ?? tr('Value')}'.replaceFirst('attr:', '');
}

class _TextDialog extends StatefulWidget {
  const _TextDialog({required this.title, required this.label, this.required = true});

  final String title;
  final String label;
  final bool required;

  @override
  State<_TextDialog> createState() => _TextDialogState();
}

class _TextDialogState extends State<_TextDialog> {
  final _c = TextEditingController();

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: Text(widget.title),
        content: TextField(
            key: const Key('review-text'),
            controller: _c,
            autofocus: true,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: widget.label)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: Text(tr('Cancel'))),
          FilledButton(
            key: const Key('review-text-ok'),
            onPressed: widget.required && _c.text.trim().isEmpty ? null : () => Navigator.pop(context, _c.text.trim()),
            child: const Text('OK'),
          ),
        ],
      );
}
