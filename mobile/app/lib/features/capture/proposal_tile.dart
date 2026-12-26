import 'package:flutter/material.dart';

import '../../domain/capture.dart';
import '../../i18n/i18n.dart';

/// One value the assistant proposed: what it is, how sure, and where it was read (revision §23.11,
/// §24.6). Nothing is used until the person takes it.
class ProposalTile extends StatelessWidget {
  const ProposalTile(this.proposal, {super.key, required this.onTake});

  final Proposal proposal;
  final VoidCallback onTake;

  static String fieldName(String field) => switch (field) {
        'title' => tr('Title'),
        'description' => tr('Details'),
        'schema_uid' => tr('Kind'),
        'name' => tr('Name'),
        'key' => tr('Key'),
        'attributes.occurred_from' => tr('When it happened'),
        _ => field.startsWith('attributes.')
            ? upperFirst(builtInKey(field.substring(11).replaceAll('argus_', '')))
            : field,
      };

  @override
  Widget build(BuildContext context) {
    final p = proposal;
    final scheme = Theme.of(context).colorScheme;
    final how = [
      if (p.confidence != null) tr('{round}% sure', {'round': (p.confidence! * 100).round()}),
      if (p.evidence != null) tr('read in “{evidence}”', {'evidence': p.evidence}) else if (p.method == 'draft') tr('drafted from your words'),
      if (!p.grounded) tr('not found in what you gave: check it'),
    ].join(' · ');
    return ListTile(
      key: Key('proposal-${p.field}'),
      leading: Icon(p.weak ? Icons.help_outline : Icons.auto_awesome, color: p.weak ? scheme.tertiary : scheme.primary),
      title: Text('${fieldName(p.field)}: ${const {'title', 'description', 'name', 'key'}.contains(p.field) ? p.display : builtIn(p.display)}', maxLines: 3, overflow: TextOverflow.ellipsis),
      subtitle: Text(how),
      trailing: TextButton(key: Key('take-${p.field}'), onPressed: onTake, child: Text(tr('Use'))),
    );
  }
}
