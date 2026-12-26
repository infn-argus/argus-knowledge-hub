import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../i18n/i18n.dart';
import '../activities/activities_screen.dart';
import '../tickets/ticket_list_screen.dart';
import '../shell/section_header.dart';

/// Work: activities and tickets, each with its own filters; capturing and reviewing open their own full-screen
/// flows from the tools. [mode] (activities, tickets) comes from a link (/activities, /tickets, /work?mode=…).
class WorkScreen extends ConsumerWidget {
  const WorkScreen({super.key, this.mode, this.link});

  final String? mode;
  final String? link;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return FieldSessionBoundary(
      child: FieldSectionView(
        title: tr('Work'),
        selected: mode == null ? null : 'work-$mode',
        link: link,
        tabs: [
          FieldSectionTab(id: 'work-activities', label: tr('Activities'), child: const ActivitiesScreen()),
          FieldSectionTab(id: 'work-tickets', label: tr('Tickets'), child: const TicketListScreen()),
        ],
        tools: [
          PopupMenuButton<String>(
            key: const Key('work-tools'),
            tooltip: tr('Capture and review'),
            icon: const Icon(Icons.playlist_add_check),
            onSelected: (path) => context.push(path),
            itemBuilder: (_) => [
              PopupMenuItem(value: '/acquire', key: const Key('work-acquire'), child: Text(tr('Add something new'))),
              PopupMenuItem(value: '/capture', key: const Key('work-capture'), child: Text(tr('Capture work by voice'))),
              PopupMenuItem(value: '/reviews', key: const Key('work-reviews'), child: Text(tr('To check'))),
            ],
          ),
        ],
      ),
    );
  }
}
