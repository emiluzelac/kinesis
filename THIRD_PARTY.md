# Third-party software and assets

The lockfile pins the software dependencies. The production build emits bundled package notices under `licenses/bundled-dependencies.txt`, plus the MediaPipe SDK license and notice. Preserve those files and the [asset notices](public/licenses/) when distributing a build. The table below explains the main sources and the separately loaded assets.

## Video, audio, and language models

| Component | Source and terms |
| --- | --- |
| MediaPipe Tasks Vision | The [SDK](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/1.4.0) is licensed under Apache 2.0. The build copies its verified WebAssembly module and loader. |
| Face, hand, and pose models | Google publishes the [face](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker), [hand](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker), and [pose](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker) models. The [installer](config/prepare-assets.mjs) downloads the float16 version 1 files and checks their [pinned hashes](config/vision-assets.ts). Check each model’s terms and intended uses before redistributing weights. The SDK license alone does not establish rights to model training data. |
| MediaBunny | [MediaBunny 1.66.7](https://www.npmjs.com/package/mediabunny/v/1.66.7) is covered by the [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/). The [published package](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.7.tgz) includes the unmodified source in its `src/` directory. |
| Voice activity detection | The [WebAssembly wrapper](https://github.com/OzymandiasTheGreat/libfvad-wasm) uses WebRTC code through libfvad. Preserve the [license](public/licenses/libfvad.txt) and [patent grant](public/licenses/libfvad-patents.txt). |
| Speech and passage matching | [Transformers.js](public/licenses/transformers-js.txt), [Jinja](public/licenses/jinja.txt), and [ONNX Runtime](public/licenses/onnxruntime.txt). The [model notices](public/licenses/language-models.txt) identify Whisper Tiny English and MiniLM, including their ONNX conversions. See the [pinned snapshots](config/language-models.json). |
| Hashing and PDF reports | [Noble hashes](public/licenses/noble-hashes.txt) and [jsPDF](public/licenses/jspdf.txt) use the MIT license. |

## Interface and examples

- The interface incorporates components and theme conventions from [Graphite](https://github.com/emiluzelac/graphite/tree/e876b46cde2f9f5b7126f935240109b274357e06).
- [Icona](https://github.com/emiluzelac/icona) supplies icons derived from Solar by 480 Design. Preserve the [CC BY 4.0 attribution](public/licenses/icona.txt).
- The local DM Sans font and its PDF instances are covered by the [SIL Open Font License](public/licenses/dm-sans-OFL.txt).
- The Kinesis wordmark and brand icon are separate from the Icona artwork. Guide screenshots and social previews use generated sample portraits. They illustrate the interface and provide no evidence of measurement accuracy.
- Decoder test clips are synthetic patterns. Reproduction details appear in [the fixture notes](tests/fixtures/README.md) and [timestamp tests](src/services/fixtures/README.md).
