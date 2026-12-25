import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:math';

import 'package:cryptography/cryptography.dart';
import 'package:crypto/crypto.dart' show sha256;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';

import 'local_store.dart';

/// The saved copies of records, kept as files rather than in the platform keystore.
///
/// The keystore (Keychain, Android Keystore) is made for secrets, not for hundreds of records: every write
/// re-encrypts its whole store, and listing what is kept means decrypting all of it. Here each copy is one
/// file in the app's private storage, encrypted with AES-GCM under a key that lives in the keystore, so the
/// copies are still unreadable without it (flutter-app-design §5.6) — and a sign-out wipes both. When a copy
/// was written is the file's modification time: eviction and the retention purge list the folder without
/// decrypting anything. The copies read most recently are also held in memory, so going back to a screen
/// does not touch the disk.
class FileCacheStore extends LocalStore {
  FileCacheStore({FlutterSecureStorage? keys, Future<Directory> Function()? directory, this.memoryEntries = 80,
      this.maxTotal = 200 << 20})
      : _keys = keys ?? const FlutterSecureStorage(),
        _directory = directory ?? _defaultDirectory;

  static const _keyName = 'argus.cache-key';

  final FlutterSecureStorage _keys;
  final Future<Directory> Function() _directory;
  final int memoryEntries;

  /// How much is kept in all, in bytes: past it, the oldest go.
  final int maxTotal;

  /// From this size a copy is encrypted and read away from the screen's thread, and not held in memory.
  static const large = 512 << 10;
  final _memory = <String, String>{}; // insertion order is recency: the oldest is evicted first

  Directory? _dir;
  SecretKey? _secret;

  static Future<Directory> _defaultDirectory() async =>
      Directory('${(await getApplicationSupportDirectory()).path}/argus-cache');

  Future<Directory> _folder() async {
    final dir = _dir ??= await _directory();
    if (!await dir.exists()) await dir.create(recursive: true);
    return dir;
  }

  Future<SecretKey> _key() async {
    if (_secret != null) return _secret!;
    var stored = await _keys.read(key: _keyName);
    if (stored == null) {
      final r = Random.secure();
      stored = base64Encode(List<int>.generate(32, (_) => r.nextInt(256)));
      await _keys.write(key: _keyName, value: stored);
    }
    return _secret = SecretKey(base64Decode(stored));
  }

  // The key is a name a person could read in a file listing (workspace, path); the file is named by its hash.
  String _fileName(String key) => sha256.convert(utf8.encode(key)).toString();

  Future<File> _file(String key) async => File('${(await _folder()).path}/${_fileName(key)}');

  void _remember(String key, String value) {
    _memory.remove(key);
    // Large ones (a plan's picture, a 3D model) are read from the disk again.
    if (value.length > large) return;
    _memory[key] = value;
    while (_memory.length > memoryEntries) {
      _memory.remove(_memory.keys.first);
    }
  }

  @override
  Future<String?> read(String key) async {
    final hit = _memory.remove(key);
    if (hit != null) {
      _memory[key] = hit;
      return hit;
    }
    final f = await _file(key);
    if (!await f.exists()) return null;
    try {
      final secret = await (await _key()).extractBytes(), path = f.path;
      final stored = await f.length() > large ? await Isolate.run(() => _open(path, secret)) : await _open(path, secret);
      if (stored['key'] != key) return null; // a hash collision, however unlikely, is not this copy
      _remember(key, stored['value'] as String);
      return stored['value'] as String;
    } catch (_) {
      await f.delete(); // unreadable (a key from before a reinstall): gone, as if never kept
      return null;
    }
  }

  @override
  Future<void> write(String key, String value) async {
    _remember(key, value);
    final secret = await (await _key()).extractBytes(), path = (await _file(key)).path;
    if (value.length <= large) return _seal(path, key, value, secret);
    await Isolate.run(() => _seal(path, key, value, secret));
    await _trim(path);
  }

  // Of a file and a key only, so that both run in another isolate too.
  static Future<void> _seal(String path, String key, String value, List<int> secret) async {
    final box = await AesGcm.with256bits().encrypt(utf8.encode(jsonEncode({'key': key, 'value': value})), secretKey: SecretKey(secret));
    final tmp = File('$path.tmp');
    await tmp.writeAsBytes(box.concatenation(), flush: true);
    await tmp.rename(path);
  }

  static Future<Map<String, dynamic>> _open(String path, List<int> secret) async {
    final aes = AesGcm.with256bits();
    final box = SecretBox.fromConcatenation(await File(path).readAsBytes(),
        nonceLength: aes.nonceLength, macLength: aes.macAlgorithm.macLength);
    return jsonDecode(utf8.decode(await aes.decrypt(box, secretKey: SecretKey(secret)))) as Map<String, dynamic>;
  }

  /// Only large copies fill the room there is, so it is looked at when one was written.
  Future<void> _trim(String written) async {
    final all = [
      for (final f in (await _folder()).listSync().whereType<File>())
        if (!f.path.endsWith('.tmp')) (f, f.statSync()),
    ]..sort((a, b) => a.$2.modified.compareTo(b.$2.modified));
    var total = all.fold(0, (n, e) => n + e.$2.size);
    for (final (f, stat) in all) {
      if (total <= maxTotal) return;
      if (f.path == written) continue;
      await forget(f.uri.pathSegments.last);
      total -= stat.size;
    }
  }

  @override
  Future<void> delete(String key) async {
    _memory.remove(key);
    final f = await _file(key);
    if (await f.exists()) await f.delete();
  }

  /// Which key a file holds is only known by decrypting it, so this is the slow way: [stamps] is not.
  @override
  Future<Map<String, String>> readPrefix(String prefix) async {
    final out = <String, String>{};
    for (final f in (await _folder()).listSync().whereType<File>()) {
      if (f.path.endsWith('.tmp')) continue;
      try {
        final stored = await _open(f.path, await (await _key()).extractBytes());
        final key = stored['key'] as String;
        if (key.startsWith(prefix)) out[key] = stored['value'] as String;
      } catch (_) {
        await f.delete();
      }
    }
    return out;
  }

  /// Without reading it: a plan's drawing need not be decrypted to know that it is here.
  @override
  Future<DateTime?> keptAt(String key) async {
    final f = await _file(key);
    return await f.exists() ? await f.lastModified() : null;
  }

  /// Keyed by file name rather than by key: [forget] removes what this lists.
  @override
  Future<Map<String, DateTime>> stamps(String prefix) async => {
        for (final f in (await _folder()).listSync().whereType<File>())
          if (!f.path.endsWith('.tmp')) f.uri.pathSegments.last: f.lastModifiedSync(),
      };

  @override
  Future<void> forget(String stamped) async {
    _memory.clear(); // which key that file held is not known without reading it: forget them all, cheaply
    final f = File('${(await _folder()).path}/$stamped');
    if (await f.exists()) await f.delete();
  }

  @override
  Future<void> clear(String prefix) async {
    _memory.clear();
    final dir = await _folder();
    if (await dir.exists()) await dir.delete(recursive: true);
  }
}
