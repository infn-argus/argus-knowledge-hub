import '../i18n/i18n.dart';
/// What a scanned label or an opened link asks for (revision §24.5, I-MOB-6).
///
/// Only an https link on the configured ARGUS host is followed as a path. Any other web link (a
/// manufacturer's QR code, a label made for another address) is a label value: ARGUS looks it up
/// among the labels registered on its records, and it is never opened. Other schemes are refused (a
/// label must never open a browser, a phone number or a script). Plain text is a label value too: a
/// key, an inventory number, an old Jira or Insight identifier, and goes to lookup.
sealed class ScanResult {
  const ScanResult();
}

class ArgusPath extends ScanResult {
  const ArgusPath(this.path);
  final String path; // e.g. /asset/<uid>
}

class LabelValue extends ScanResult {
  const LabelValue(this.value);
  final String value;
}

class Refused extends ScanResult {
  const Refused(this.reason);
  final String reason;
}

const _neverFollowed = {
  'javascript', 'data', 'file', 'tel', 'sms', 'smsto', 'mailto', 'intent', 'geo', 'market', 'wifi', 'vbscript', 'blob', 'content',
  'http', 'https', 'ftp', 'ws', 'wss',
};

const _argusKinds = {'asset', 'position', 'installation', 'document', 'ticket', 'review', 'lookup'};

/// The host of a label value that is a web link, to say whose code it is when ARGUS has no record of it.
String? foreignLinkHost(String value) {
  final uri = Uri.tryParse(value.trim());
  return uri != null && (uri.scheme == 'https' || uri.scheme == 'http') && uri.host.isNotEmpty ? uri.host : null;
}

ScanResult parseScan(String raw, {required String linkHost, List<String> alsoHosts = const []}) {
  final text = raw.trim();
  if (text.isEmpty) return Refused(tr('The label is empty.'));
  if (text.length > 512) return Refused(tr('The label is too long to be an ARGUS label.'));
  if (RegExp(r'[\x00-\x1f]').hasMatch(text)) return Refused(tr('The label contains control characters.'));

  // Something that is a link or a scheme a label must never trigger. A bare "ABC:12" is still a
  // label value (some old inventory numbers have a colon).
  final scheme = RegExp(r'^([a-zA-Z][a-zA-Z0-9+.-]*):').firstMatch(text)?.group(1)?.toLowerCase();
  if (scheme != null && (text.contains('://') || _neverFollowed.contains(scheme))) {
    // Something with a scheme. Only https on our host is followed; another web link is looked up.
    final uri = Uri.tryParse(text);
    final web = scheme == 'https' || scheme == 'http';
    if (!web || uri == null || uri.host.isEmpty) return Refused(tr('Links of type "{scheme}:" are not followed.', {'scheme': scheme}));
    final ours = [linkHost, ...alsoHosts].any((h) => h.toLowerCase() == uri.host.toLowerCase());
    if (scheme == 'http' || !ours) return LabelValue(text);
    final segments = uri.pathSegments.where((s) => s.isNotEmpty).toList();
    if (segments.length < 2 || !_argusKinds.contains(segments.first)) {
      return Refused(tr('The link is on the ARGUS host but is not a record link.'));
    }
    return ArgusPath('/${segments.map(Uri.encodeComponent).join('/')}');
  }
  if (text.startsWith('/')) {
    final segments = text.split('/').where((s) => s.isNotEmpty).toList();
    if (segments.length >= 2 && _argusKinds.contains(segments.first)) {
      return ArgusPath('/${segments.map(Uri.encodeComponent).join('/')}');
    }
  }
  return LabelValue(text);
}
