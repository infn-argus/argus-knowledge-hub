import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../core/problem.dart';
import '../../i18n/i18n.dart';
import '../../domain/models.dart';
import '../../widgets/common.dart';

/// A location observed in the field that disagrees with the approved one (or where there is none): a person
/// accepts it — it becomes the record's location, the old one kept — or rejects it. One of the things to check
/// (features/review/review_screen.dart).
class LocationReviewCard extends ConsumerWidget {
  const LocationReviewCard(this.o, {super.key});

  final LocationObservationItem o;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    Future<void> decide(bool accept) async {
      try {
        await ref.read(locationRepositoryProvider).decide(o.id, accept: accept);
      } on Problem catch (p) {
        if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
      }
      ref.invalidate(locationReviewsProvider);
    }

    return ListView(key: Key('location-review-${o.id}'), padding: const EdgeInsets.all(16), children: [
      Text(tr('Location seen in the field'), style: theme.textTheme.titleLarge),
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.place_outlined),
        title: Text(o.record?.title ?? tr('Record')),
        onTap: o.record == null ? null : () => context.push(o.record!.route),
      ),
                        Text([
                          tr('Seen at {point}', {
                            'point': '${o.latitude.toStringAsFixed(6)}, ${o.longitude.toStringAsFixed(6)}'
                                '${o.accuracy == null ? '' : ' (±${o.accuracy!.round()} m)'}'
                          }),
                          if (o.observedBy != null) tr('by {who}', {'who': o.observedBy}),
                          if (o.at != null) formatWhenDate(o.at),
                        ].join(' · ')),
                        Text(o.approved == null
                            ? tr('It has no location yet.')
                            : tr('{metres} m from its approved location ({point}).', {
                                'metres': o.distance?.round() ?? '?',
                                'point': '${o.approved!.latitude.toStringAsFixed(6)}, ${o.approved!.longitude.toStringAsFixed(6)}'
                              })),
      const SizedBox(height: 20),
      Wrap(spacing: 8, children: [
        FilledButton(key: Key('location-accept-${o.id}'), onPressed: () => decide(true), child: Text(tr('Accept'))),
        OutlinedButton(key: Key('location-reject-${o.id}'), onPressed: () => decide(false), child: Text(tr('Reject'))),
      ]),
    ]);
  }
}
