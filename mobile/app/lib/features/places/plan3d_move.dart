import 'package:flutter/material.dart';

import '../../i18n/i18n.dart';
import '../../scene/moving.dart';

/// A record being moved: which, where it stood when it was taken up, where it is put now, and how saving went.
class Moving {
  const Moving(this.uid, this.from, this.to, {this.saving = false, this.problem});

  final String uid;
  final Standing from, to;
  final bool saving;
  final String? problem;

  bool get changed => to != from;
  Moving put(Standing to) => Moving(uid, from, to);
}

/// Moving a record: how, how far it has gone, turning it, and saving or leaving it.
class MovePanel extends StatelessWidget {
  const MovePanel({super.key, required this.moving, required this.title, required this.metres, required this.facing, required this.turn,
      required this.save, required this.cancel});

  final Moving moving;
  final String title;
  final double metres;

  /// Degrees clockwise from the plan's up.
  final double facing;
  final ValueChanged<double> turn;
  final VoidCallback save, cancel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context), busy = moving.saving;
    Widget turning(String key, IconData icon, String says, double by, {bool mirrored = false}) => IconButton.outlined(
          key: Key(key),
          tooltip: says,
          onPressed: busy ? null : () => turn(by),
          icon: Transform.flip(flipX: mirrored, child: Icon(icon)),
        );
    return Material(
      key: const Key('plan3d-moving'),
      elevation: 4,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text(tr('Moving {title}', {'title': title}), style: theme.textTheme.titleMedium, maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(tr('Drag it, or touch the floor where it goes. Elsewhere a finger turns the view.'), style: theme.textTheme.bodySmall),
            const SizedBox(height: 4),
            Row(children: [
              Expanded(
                child: Text('${metres < 0.05 ? tr('Where it was') : tr('{metres} m from where it was', {'metres': metres.toStringAsFixed(1)})}\n'
                      '${tr('Facing {degrees}°', {'degrees': facing.round() % 360})}',
                    key: const Key('plan3d-move-says')),
              ),
              turning('plan3d-turn-left', Icons.rotate_right, tr('Turn left 15°'), -15, mirrored: true),
              turning('plan3d-turn-right', Icons.rotate_right, tr('Turn right 15°'), 15),
              turning('plan3d-turn-quarter', Icons.rotate_90_degrees_cw_outlined, tr('A quarter turn'), 90),
            ]),
            if (moving.problem case final p?)
              Text(tr('Not saved: {p}', {'p': p}), key: const Key('plan3d-move-problem'), style: TextStyle(color: theme.colorScheme.error)),
            Row(mainAxisAlignment: MainAxisAlignment.end, children: [
              TextButton(key: const Key('plan3d-move-cancel'), onPressed: busy ? null : cancel, child: Text(tr('Cancel'))),
              const SizedBox(width: 8),
              FilledButton(key: const Key('plan3d-move-save'), onPressed: busy || !moving.changed ? null : save, child: Text(busy ? tr('Saving…') : tr('Save'))),
            ]),
          ]),
        ),
      ),
    );
  }
}
