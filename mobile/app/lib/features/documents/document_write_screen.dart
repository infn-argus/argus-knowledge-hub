import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:uuid/uuid.dart';

import '../../app/providers.dart';
import '../../core/problem.dart';
import '../../domain/capture.dart';
import '../../i18n/i18n.dart';
import '../../widgets/attach_menu.dart';
import '../../widgets/common.dart';
import '../../widgets/rich_content.dart';
import '../../widgets/photo_text.dart';

/// Writing a document's text in Markdown, previewed as it will read. Without [documentUid] it writes a new
/// document — its first revision, a draft — optionally describing the record [assetUid]. With it, it edits
/// the open draft [revisionUid]: only a draft is edited; a revision in review or approved is decided, not
/// rewritten, and a published one is followed by a new revision instead.
///
/// A new document can start from a [seed]: what was said in a recording, or the text read from a photo. The
/// recording or photo goes with the draft as its source, and the assistant can write the rough text up.
class DocumentWriteScreen extends ConsumerStatefulWidget {
  const DocumentWriteScreen({super.key, this.documentUid, this.revisionUid, this.assetUid, this.seed});

  final String? documentUid;
  final String? revisionUid;
  final String? assetUid;
  final DocumentSeed? seed;

  bool get isNew => documentUid == null;

  @override
  ConsumerState<DocumentWriteScreen> createState() => _DocumentWriteScreenState();
}

class _DocumentWriteScreenState extends ConsumerState<DocumentWriteScreen> {
  final _title = TextEditingController();
  TextEditingController? _body;
  String? _type;
  bool _preview = false;
  bool _saving = false;
  // Photos whose text was read into the body: attached to the draft as its source, unless the person says not.
  final _photos = <PickedPhoto>[];
  bool _keepPhotos = true;
  String? _error;
  late final String _newUid = const Uuid().v4();
  bool _tidying = false;

  @override
  void initState() {
    super.initState();
    _title.text = widget.seed?.title ?? '';
  }

  /// The rough text written up by the assistant; the person's own text stays one tap away.
  Future<void> _tidy() async {
    final before = _body!.text;
    setState(() {
      _tidying = true;
      _error = null;
    });
    try {
      final markdown = await ref.read(askRepositoryProvider).tidy(
          title: _title.text.trim().isEmpty ? tr('Untitled') : _title.text.trim(), notes: before, documentTypeUid: _type);
      if (!mounted || markdown.isEmpty) return;
      setState(() => _body!.text = markdown);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(tr('Written up by the assistant. Check it before you save.')),
        action: SnackBarAction(label: tr('Undo'), onPressed: () => setState(() => _body!.text = before)),
      ));
    } on Problem catch (p) {
      if (mounted) setState(() => _error = p.message);
    } finally {
      if (mounted) setState(() => _tidying = false);
    }
  }

  /// The recording or photo the document was written from, and the photos read into it, with its draft.
  Future<void> _keepOriginal(String uid, {String? revisionUid}) async {
    final originals = [?widget.seed?.original, if (_keepPhotos) ..._photos];
    if (originals.isEmpty) return;
    try {
      final draft = revisionUid ??
          (await ref.read(documentRepositoryProvider).revisions(uid)).where((r) => r.state == 'draft').firstOrNull?.uid;
      if (draft == null) return;
      for (final o in originals) {
        await queueAttachment(ref, AttachTarget.document(uid, draft), o);
      }
    } on Problem {
      // the document is saved; its source can still be attached from its page
    }
  }

  @override
  void dispose() {
    _title.dispose();
    _body?.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final body = _body!.text;
    if (widget.isNew && _title.text.trim().isEmpty) {
      setState(() => _error = tr('Give the document a title.'));
      return;
    }
    setState(() {
      _saving = true;
      _error = null;
    });
    final repo = ref.read(documentRepositoryProvider);
    try {
      if (widget.isNew) {
        final uid = await repo.create(
            uid: _newUid, title: _title.text.trim(), documentTypeUid: _type, body: body, assetUid: widget.assetUid);
        await _keepOriginal(uid);
        ref.invalidate(documentListProvider);
        if (widget.assetUid != null) ref.invalidate(assetDetailProvider(widget.assetUid!));
        if (mounted) context.pushReplacement('/document/$uid');
      } else {
        await repo.updateDraft(widget.documentUid!, widget.revisionUid!, body: body);
        if (_keepPhotos && _photos.isNotEmpty) {
          for (final p in _photos) {
            await queueAttachment(ref, AttachTarget.document(widget.documentUid!, widget.revisionUid!), p);
          }
        }
        ref.invalidate(documentRevisionsProvider(widget.documentUid!));
        if (mounted) context.pop();
      }
    } on Problem catch (p) {
      setState(() => _error = p.message);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.isNew) {
      _body ??= TextEditingController(text: widget.seed?.body ?? '');
      return _scaffold(context, tr('New document'));
    }
    final revs = ref.watch(documentRevisionsProvider(widget.documentUid!));
    return revs.when(
      loading: () => Scaffold(appBar: AppBar(), body: const Center(child: CircularProgressIndicator())),
      error: (e, _) => Scaffold(
          appBar: AppBar(),
          body: ProblemView(e, onRetry: () => ref.invalidate(documentRevisionsProvider(widget.documentUid!)))),
      data: (all) {
        final rev = all.where((r) => r.uid == widget.revisionUid).firstOrNull;
        if (rev == null || rev.state != 'draft') {
          return Scaffold(
            appBar: AppBar(),
            body: NoticeBar(icon: Icons.lock_outline, text: tr('Only a draft revision can be edited.')),
          );
        }
        _body ??= TextEditingController(text: rev.body ?? '');
        return _scaffold(context, tr('Edit draft · rev. {number}', {'number': rev.number}));
      },
    );
  }

  Widget _scaffold(BuildContext context, String title) {
    final types = widget.isNew ? (ref.watch(documentTypesProvider).value ?? const []) : const [];
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: ListView(key: const Key('doc-write-list'), padding: const EdgeInsets.all(16), children: [
        if (widget.seed?.from != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: NoticeBar(
              key: const Key('doc-write-seed'),
              icon: widget.seed!.from == 'recording' ? Icons.mic_none : Icons.document_scanner_outlined,
              text: widget.seed!.from == 'recording'
                  ? tr('Transcribed from your recording, which is kept with the draft. Check the words.')
                  : tr('Read from your photo, which is kept with the draft. Check the text.'),
            ),
          ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: NoticeBar(icon: Icons.error_outline, text: _error!, severe: true),
          ),
        if (widget.isNew) ...[
          TextField(
            key: const Key('doc-write-title'),
            controller: _title,
            decoration: InputDecoration(labelText: tr('Title *')),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            key: const Key('doc-write-type'),
            initialValue: _type,
            decoration: InputDecoration(labelText: tr('Type')),
            items: [
              const DropdownMenuItem(value: null, child: Text('—')),
              for (final t in types) DropdownMenuItem(value: t.uid, child: Text(builtIn(t.name))),
            ],
            onChanged: (v) => setState(() => _type = v),
          ),
          if (widget.assetUid != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(tr('It will describe the record it was written from.')),
            ),
          const SizedBox(height: 12),
        ],
        Align(
          alignment: Alignment.centerLeft,
          child: SegmentedButton<bool>(
            key: const Key('doc-write-mode'),
            segments: [
              ButtonSegment(value: false, icon: const Icon(Icons.edit), label: Text(tr('Write'))),
              ButtonSegment(value: true, icon: const Icon(Icons.visibility_outlined), label: Text(tr('Preview'))),
            ],
            selected: {_preview},
            onSelectionChanged: (s) => setState(() => _preview = s.first),
          ),
        ),
        const SizedBox(height: 8),
        if (_preview)
          Container(
            key: const Key('doc-write-preview'),
            constraints: const BoxConstraints(minHeight: 200),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
                border: Border.all(color: Theme.of(context).colorScheme.outlineVariant),
                borderRadius: BorderRadius.circular(4)),
            child: _body!.text.trim().isEmpty ? Text(tr('Nothing written yet.')) : RichContent(_body!.text),
          )
        else
          TextField(
            key: const Key('doc-write-body'),
            controller: _body,
            minLines: 12,
            maxLines: null,
            keyboardType: TextInputType.multiline,
            decoration: InputDecoration(
              border: const OutlineInputBorder(),
              hintText: tr('# Heading\n\nSteps, notes… in Markdown'),
              alignLabelWithHint: true,
            ),
          ),
        if (!_preview)
          Align(
            alignment: Alignment.centerLeft,
            child: PhotoTextButton(
                key: const Key('photo-text-document'),
                controller: _body!,
                label: tr('Text from a photo (camera or photos)'),
                onPhoto: (p) => setState(() => _photos.add(p)),
                onInserted: () => setState(() {})),
          ),
        if (_photos.isNotEmpty)
          CheckboxListTile(
            key: const Key('doc-write-keep-photos'),
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            value: _keepPhotos,
            onChanged: (v) => setState(() => _keepPhotos = v ?? true),
            title: Text(_photos.length == 1 ? tr('Attach the photo the text was read from') : tr('Attach the {n} photos the text was read from', {'n': _photos.length})),
            subtitle: Text(tr('Kept with the document, so the original is not lost.')),
          ),
        if (widget.isNew && ref.watch(askAvailabilityProvider).value?.usable == true) ...[
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              key: const Key('doc-write-reshape'),
              onPressed: _saving
                  ? null
                  : () => context.pushReplacement(
                      Uri(path: '/documents/reshape', queryParameters: {'type': ?_type}).toString(),
                      extra: DocumentSeed(
                          title: _title.text,
                          body: _body!.text,
                          original: widget.seed?.original ?? (_keepPhotos ? _photos.firstOrNull : null),
                          from: widget.seed?.from ?? (_photos.isEmpty ? null : 'photo'))),
              icon: const Icon(Icons.dashboard_customize_outlined),
              label: Text(tr("Rework with the type's template")),
            ),
          ),
        ],
        if (ref.watch(askAvailabilityProvider).value?.usable == true) ...[
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              key: const Key('doc-write-tidy'),
              onPressed: _tidying || _saving ? null : _tidy,
              icon: _tidying
                  ? const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.auto_fix_high),
              label: Text(tr('Tidy with AI: headings, steps, clear wording')),
            ),
          ),
        ],
        const SizedBox(height: 16),
        FilledButton(
          key: const Key('doc-write-save'),
          onPressed: _saving ? null : _save,
          child: _saving
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
              : Text(widget.isNew ? tr('Save as draft') : tr('Save draft')),
        ),
      ]),
    );
  }
}
