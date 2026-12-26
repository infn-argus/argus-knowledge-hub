import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../domain/models.dart';
import '../../data/browse_repository.dart';
import '../../i18n/i18n.dart';
import '../../widgets/common.dart';
import '../../widgets/sort_menu.dart';
import '../../widgets/type_tree.dart';
import '../shell/app_shell.dart';
import '../shell/section_header.dart';
import 'start_report.dart';

enum _Show { open, mine, all }

/// The workspace's tickets: the open ones, the ones assigned to me, or all — searchable by title. A new
/// ticket is reported on the equipment it is about, so "New ticket" first asks for its label.
class TicketListScreen extends ConsumerStatefulWidget {
  const TicketListScreen({super.key});

  @override
  ConsumerState<TicketListScreen> createState() => _TicketListScreenState();
}

class _TicketListScreenState extends ConsumerState<TicketListScreen> {
  _Show _show = _Show.open;
  String _q = '';
  String? _type;
  ListOrder _order = ListOrder.byUpdate;

  @override
  Widget build(BuildContext context) {
    final r = ref.watch(ticketListProvider(_show == _Show.mine));
    final tree = ref.watch(typeTreeProvider('tickets')).value;
    final all = r.value ?? const <TicketListItem>[];
    final counts = <String, int>{};
    for (final t in all) {
      if (t.schemaUid != null) counts[t.schemaUid!] = (counts[t.schemaUid!] ?? 0) + 1;
    }
    final inType = _type == null || tree == null ? null : tree.subtree(_type!);
    return Scaffold(
      appBar: fieldSectionAppBar(
        context,
        leading: const ShellMenuButton(),
        title: Text(tr('Tickets')),
        actions: [SortMenu(order: _order, onChanged: (o) => setState(() => _order = o))],
      ),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('tickets-new'),
        heroTag: 'tickets-new', // the tabs stay mounted together: each its own hero
        onPressed: () => startReport(context, ref),
        icon: const Icon(Icons.add),
        label: Text(tr('New ticket')),
      ),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          child: SegmentedButton<_Show>(
            key: const Key('tickets-show'),
            segments: [
              ButtonSegment(value: _Show.open, label: Text(tr('Still open'))),
              ButtonSegment(value: _Show.mine, label: Text(tr('Mine'))),
              ButtonSegment(value: _Show.all, label: Text(tr('All'))),
            ],
            selected: {_show},
            onSelectionChanged: (s) => setState(() => _show = s.first),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: TextField(
            key: const Key('tickets-search'),
            decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: tr('Search by title')),
            onChanged: (v) => setState(() => _q = v.trim().toLowerCase()),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Align(
            alignment: Alignment.centerLeft,
            child: TypeFilterButton(
              tree: tree,
              selected: _type,
              counts: counts,
              label: tr('All kinds'),
              onSelected: (t) => setState(() => _type = t),
            ),
          ),
        ),
        Expanded(
          child: r.when(
            loading: () => const Center(child: CircularProgressIndicator()),
            error: (e, _) => ProblemView(e, onRetry: () => ref.invalidate(ticketListProvider(_show == _Show.mine))),
            data: (all) {
              final shown = all
                  .where((t) => _show == _Show.all || !t.closed)
                  .where((t) => _q.isEmpty || t.title.toLowerCase().contains(_q))
                  .where((t) => inType == null || inType.contains(t.schemaUid))
                  .toList()
                ..sort((a, b) => _order.compare(a, b,
                    name: (t) => t.title, created: (t) => t.createdAt, updated: (t) => t.updatedAt));
              if (shown.isEmpty) {
                return Center(
                  child: Text(_show == _Show.mine ? tr('No open tickets are assigned to you.') : tr('No tickets match.')),
                );
              }
              return RefreshIndicator(
                onRefresh: () async => ref.invalidate(ticketListProvider(_show == _Show.mine)),
                child: ListView.separated(
                  key: const Key('tickets-list'),
                  padding: const EdgeInsets.only(bottom: 88),
                  itemCount: shown.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (context, i) => _TicketTile(shown[i]),
                ),
              );
            },
          ),
        ),
      ]),
    );
  }
}

class _TicketTile extends StatelessWidget {
  const _TicketTile(this.t);

  final TicketListItem t;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListTile(
      key: Key('ticket-${t.uid}'),
      leading: Icon(t.closed ? Icons.check_circle_outline : Icons.confirmation_number_outlined,
          color: t.closed ? theme.colorScheme.outline : theme.colorScheme.primary),
      title: Text(t.title, maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text([
        word(t.state),
        if (t.priority != null) word(t.priority!),
        if (t.assignee != null) t.assignee!,
        if (t.updatedAt != null) tr('updated {date}', {'date': formatWhenDate(t.updatedAt)}),
      ].join(' · ')),
      onTap: () => context.push('/ticket/${t.uid}'),
    );
  }
}
