# The 3D engine of ARGUS Field: measurements and choice

**Decision (2026-12-24): flutter_scene, drawing below the screen's full resolution.** It rests on one phone, a
Motorola Edge 60. The rule of [the 3D plan](3d-architecture.md) §11.2 asks for more: the other devices at the end of
this page are still to be measured, and one that fails reopens the choice.

It was the fastest of the three in every scene, took the least memory and answered taps almost at once. Its weak
point is the unevenness of its frames at full resolution where many see-through rooms overlap; half resolution
removes most of it.

Raw data: [motorola-edge-60.json](3d-engine-benchmark/motorola-edge-60.json).

## What was measured

| | |
|---|---|
| Phone | Motorola Edge 60: Android 17, MediaTek MT6878, 8 cores, 8 GB, 1220 × 2712, up to 120 Hz; on USB power |
| Engines | flutter_scene 0.25.1, thermion_flutter 0.8.0 (Filament), three_js 0.3.1; the same app without 3D as the baseline |
| Build | Flutter 3.50.4, profile mode, arm64, one app per engine around the same code |
| Small room | the server room of the linac demo: 71 entities, 1,891 parts, 40,524 triangles |
| Linac | its accelerator building: 220 entities, 3,531 parts, 104,540 triangles, 19 see-through rooms |
| Crowded scene | made up: 2,000 entities, 41,454 parts, 1.1 million triangles, and 20 GLB models of 14,400 triangles besides one of the demo's |

In each scene the camera turns around the scene, then walks through it, 12 seconds each. Then up to 42 taps at fixed
points are compared with what the shapes themselves say is there. Last, the small room is drawn over a striped
picture, standing in for a camera's.

Five rounds:

- **A1, A2:** the phone chooses the screen rate. It moved between 45 and 120 Hz, even for the app without 3D, so these
  rounds do not rank the engines. They are in the raw data only.
- **B1, B2:** the app asks for 120 Hz; the engines run in opposite orders. The two rounds agree within a few frames per
  second. The tables use these.
- **C:** as B at half resolution (a quarter of the pixels), one round, the two main candidates.

The phone's battery stayed at 28 °C throughout B and C.

## Results

Frames per second, turning / walking. The app without 3D runs at 120.

| | Small room | Linac | Crowded scene |
|---|---|---|---|
| **flutter_scene** | 87 / 88 | 48 / 42–44 | 77–79 / 91–97 |
| Thermion | 45–46 / 51–52 | 27 / 22–24 | 48 / 63–64 |
| three_js | 77–79 / 54–55 | 35–36 / 33–34 | 24 / 29 |
| **flutter_scene, half resolution** | 120 / 120 | 109 / 104 | 103 / 109 |
| Thermion, half resolution | 116 / 108 | 74 / 68 | 67 / 93 |

Time between frames in milliseconds that 95% of the frames stay within, turning / walking: how even the movement is.
At 60 frames per second a frame takes 17 ms.

| | Small room | Linac | Crowded scene |
|---|---|---|---|
| **flutter_scene** | 33 / 29 | 60 / 71–72 | 24–25 / 20–21 |
| Thermion | 32–33 / 41 | 96–98 / 105–121 | 49–51 / 35 |
| three_js | 21–22 / 24–25 | 33–34 / 36–38 | 89–90 / 67–70 |
| **flutter_scene, half resolution** | 10 / 11 | 17 / 18 | 20 / 18 |
| Thermion, half resolution | 12 / 16 | 31 / 34 | 35 / 22 |

Other measurements, at full resolution:

| | flutter_scene | Thermion | three_js | without 3D |
|---|---|---|---|---|
| Memory (PSS), linac | 338–377 MB | 619–629 MB | 434–448 MB | 198–200 MB |
| Memory (PSS), crowded scene | 481–502 MB | 999–1,024 MB | 742–760 MB | 226–228 MB |
| Crowded scene read to shown | 1.2 s | 1.2 s | 1.6 s | |
| Tap, median, small room / linac / crowded | 0.1 / 0.1 / 0.6 ms | 48 / 100–105 / 157–164 ms | 3 / 11 / 108–110 ms | |
| Taps answered rightly | 116 of 116 | 116 of 116 | 116 of 116 | |
| Size of the test app | 33.8 MB | 30.2 MB | 35.7 MB | 24.4 MB |
| Cold start | 1.1–1.4 s | 1.0–1.2 s | 1.0–1.2 s | 1.0–1.1 s |

![The linac drawn by flutter_scene, Thermion, three_js, and flutter_scene at half resolution](3d-engine-benchmark/linac.jpg)

*The linac from the same place: flutter_scene, Thermion, three_js, and flutter_scene at half resolution. The colours
differ because each engine's lights were set by eye; the tests did not try to match them.*

## What follows for the app

- **Draw below full resolution.** Half is enough on this phone and hard to tell from full. The scale should be a
  setting of the renderer, chosen by the device.
- **Draw fewer see-through rooms at once.** All engines are slowest in the linac, which has a tenth of the crowded
  scene's triangles, and gain most there from fewer pixels. That points to the overlapping see-through rooms; drawing
  without them was not measured.
- **The app needs a newer Flutter.** flutter_scene asks for 3.47.6 or later; the app builds with 3.47.5.
- **Repeated Android builds.** With flutter_scene, a second build in the same folder failed with a Gradle error about
  task order (`compileFlutterBuildProfile` and `compileProfileJavaWithJavac`); removing `build/` first avoids it. To be
  solved before it enters the app's own build.
- **Name labels** were not drawn by any of the test apps and are still to be tried.

## How far to trust it

- One phone, on USB power. Nothing is known yet of older ones; the measured builds are 64-bit only.
- Taps: flutter_scene answered with its own picking. For ordinary parts Thermion and three_js used the test's shared
  code, which goes through all the shapes, so their times are not the best these engines could do.
- In round A1 Android reported three_js as not responding during the taps in the crowded scene, and that run ended
  there. The test's own checking keeps the app busy for many seconds, and a touch on the screen in that time is enough
  for it. The three later rounds ended normally, so it is not held against the engine.
- The striped picture showed through in all three engines. This is not a test of AR: neither a real camera picture nor
  how well it lines up with the drawing was measured.
- Sizes are those of profile builds, larger than what a store would deliver.

## Still to be measured

- An older or cheaper Android phone, an iPhone and a field tablet.
- Battery use, release-build sizes, and the web view the app shows today, as a comparison.
- Camera composition and AR tracking (§11.2), which are part of the AR phases.
