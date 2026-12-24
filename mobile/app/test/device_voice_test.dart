import 'dart:async';

import 'package:argus_field/features/ask/voice.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Android's speech engine, as its plugin tells it: put away, it knows no language and never answers what it is to say.
class _Engine {
  _Engine(WidgetTester tester) : _messenger = tester.binding.defaultBinaryMessenger {
    _messenger.setMockMethodCallHandler(_channel, (call) async {
      switch (call.method) {
        case 'isLanguageAvailable':
          return awake && call.arguments != 'xx-XX';
        case 'getDefaultEngine':
          return 'the.engine';
        case 'setEngine':
          starts++;
          awake = wakes;
          rate = null;
          language = tester.binding.platformDispatcher.locale.toLanguageTag();
        case 'setSpeechRate':
          rate = '${call.arguments}';
        case 'setLanguage':
          language = call.arguments as String;
        case 'speak':
          final said = call.arguments, text = (said is Map ? said['text'] : said) as String;
          if (!awake || mute) return Completer<int>().future;
          heard.add((language, text));
          await _messenger.handlePlatformMessage(
              'flutter_tts', const StandardMethodCodec().encodeMethodCall(const MethodCall('speak.onStart')), (_) {});
          return dies ? Completer<int>().future : Future<int>.delayed(const Duration(seconds: 12), () => 1);
      }
      return 1;
    });
  }

  static const _channel = MethodChannel('flutter_tts');
  final TestDefaultBinaryMessenger _messenger;
  final heard = <(String?, String)>[];
  String? language, rate;
  bool awake = true, wakes = true, mute = false, dies = false;
  int starts = 0;
}

void main() {
  testWidgets('a text is said to its end, however long', (tester) async {
    final engine = _Engine(tester);
    var done = false;
    unawaited(DeviceVoice().speak('Hello').then((_) => done = true));
    await tester.pump(const Duration(seconds: 11));
    expect((engine.heard.length, engine.starts, done), (1, 0, false));
    await tester.pump(const Duration(seconds: 2));
    expect(done, isTrue);
  });

  testWidgets('an engine that was put away is started again, at the pace it had', (tester) async {
    final engine = _Engine(tester);
    final voice = DeviceVoice();
    await voice.setRate(1.5);
    final pace = engine.rate;
    engine.awake = false;
    var done = false;
    unawaited(voice.speakIn('it-IT', 'Ciao').then((_) => done = true));
    await tester.pump(const Duration(seconds: 1));
    expect((engine.starts, engine.rate), (1, pace));
    expect(engine.heard, [('it-IT', 'Ciao')]);
    await tester.pump(const Duration(seconds: 21));
    expect(done, isTrue);
  });

  testWidgets('one that does not speak is said not to answer', (tester) async {
    final engine = _Engine(tester)..mute = true;
    Object? problem;
    unawaited(DeviceVoice().speak('Hello').then<void>((_) {}, onError: (Object e) => problem = e));
    await tester.pump(const Duration(seconds: 7));
    expect(problem, isNull);
    await tester.pump(const Duration(seconds: 2));
    expect(problem, isA<StateError>());
    expect(engine.heard, isEmpty);
  });

  testWidgets('one that ends halfway is not waited for without end', (tester) async {
    _Engine(tester).dies = true;
    Object? problem;
    unawaited(DeviceVoice().speak('Hello').then<void>((_) {}, onError: (Object e) => problem = e));
    await tester.pump(const Duration(seconds: 14));
    expect(problem, isNull);
    await tester.pump(const Duration(seconds: 3));
    expect(problem, isA<StateError>());
  });

  testWidgets('told to be quiet while it starts, it says nothing', (tester) async {
    final engine = _Engine(tester)..awake = false;
    final voice = DeviceVoice();
    var done = false;
    unawaited(voice.speakIn('it-IT', 'Ciao').then((_) => done = true));
    await voice.quiet();
    await tester.pump(const Duration(seconds: 10));
    expect(engine.heard, isEmpty);
    expect(done, isTrue);
  });

  testWidgets("another language is for that text only: the next is in the phone's own, as is one it does not know", (tester) async {
    final engine = _Engine(tester);
    final voice = DeviceVoice(), own = tester.binding.platformDispatcher.locale.toLanguageTag();
    for (final (language, text) in [('it-IT', 'Ciao'), (null, 'Hello'), ('it-IT', 'Ancora'), ('xx-XX', 'What')]) {
      unawaited(language == null ? voice.speak(text) : voice.speakIn(language, text));
      await tester.pump(const Duration(seconds: 21));
    }
    expect(engine.heard, [('it-IT', 'Ciao'), (own, 'Hello'), ('it-IT', 'Ancora'), (own, 'What')]);
  });
}
