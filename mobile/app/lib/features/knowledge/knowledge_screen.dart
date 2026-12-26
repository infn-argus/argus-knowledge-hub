import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../i18n/i18n.dart';
import '../documents/document_list_screen.dart';
import '../graph/graph_screen.dart';
import '../shell/section_header.dart';

/// Documents: the documents, the connections between records (the knowledge graph), and advanced queries. [mode] (documents, graph) and
/// a documents [status] come from a link (/documents?status=in_review, /graph, /knowledge?mode=…).
class KnowledgeScreen extends StatelessWidget {
  const KnowledgeScreen({super.key, this.mode, this.status, this.link});

  final String? mode;
  final String? status;
  final String? link;

  @override
  Widget build(BuildContext context) => FieldSessionBoundary(
        child: FieldSectionView(
          title: tr('Documents'),
          selected: mode == null ? null : 'knowledge-$mode',
          link: link,
          tabs: [
            FieldSectionTab(id: 'knowledge-documents', label: tr('Documents'), child: DocumentListScreen(status: status)),
            FieldSectionTab(id: 'knowledge-graph', label: tr('Connections'), child: const GraphScreen()),
          ],
          tools: [
            IconButton(
              key: const Key('knowledge-query'),
              tooltip: tr('Advanced query'),
              icon: const Icon(Icons.manage_search),
              onPressed: () => context.push('/query'),
            ),
          ],
        ),
      );
}
