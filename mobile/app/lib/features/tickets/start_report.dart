import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/providers.dart';
import '../../core/problem.dart';
import '../../domain/models.dart';

/// Reports a problem from anywhere: first what it is about (its label scanned, or its name typed), then the report.
Future<void> startReport(BuildContext context, WidgetRef ref) async {
  final path = await context.push<String>(
      Uri(path: '/scan', queryParameters: const {'pick': '1', 'title': 'What has the problem?'}).toString());
  if (path == null || !context.mounted) return;
  try {
    final target = await ref.read(lookupRepositoryProvider).resolveLink(path);
    if (!context.mounted) return;
    if (target.kind == RecordKind.ticket || target.kind == RecordKind.document || target.kind == RecordKind.review) {
      ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('That code is not on equipment or a position. Scan the one the ticket is about.')));
      return;
    }
    context.push('/report/${target.recordUid ?? target.uid}');
  } on Problem catch (p) {
    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(p.message)));
  }
}
