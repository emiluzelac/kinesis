# Requirements before an accuracy or deployment claim

Passing software tests establishes that the implementation behaves as tested. Accuracy claims require independent measurements for the intended population and recording conditions.

## Define a measurable claim

Specify the visible event, coordinate system, minimum duration, temporal boundary rule and required anatomical inputs. State the supported cameras, compression, resolution, lighting, poses, occlusion, sampling frequency and participant population. Separate orientation states from changes in orientation; separate a point sample from a duration event.

Do not define a target such as "what this person really means," deception, confidence, intent, mental health or personality from a face/body recording. This application records visible measurements and attributed statements. Such measurements do not establish those internal states.

## Freeze the study before scoring

Freeze the model/runtime bytes, event algorithm, quality rules, tracking behavior, configuration fingerprint and acceptance thresholds. Build an independent reference set with qualified coders who do not see model outputs. Preserve annotator identity, training, coding instructions, disagreements, adjudication and the original source timeline.

For AU/FACS claims, establish the qualifications of the reference coders, the relevant FACS definitions and the licenses of code, checkpoints, backbones and training/evaluation data. A provider's response saying "calibrated" is a provenance declaration, not independent verification of calibration.

Partition by person and recording-event/source family. Keep duplicates, excerpts, related views and derivatives together. Calibration material must not enter the locked evaluation split. Existing UI split labels alone do not enforce a frozen study.

## Evaluate the full behavior

Measure per-event precision/recall, event-value accuracy, onset/offset error, false positives per eligible subject-region time, missing/unobservable rates, tracking identity switches, cut behavior, calibration where applicable, and subgroup/condition performance. Do not remove rejected predictions from the detector evaluation. Do not silently ignore event classes with no evaluation examples.

Account for clustering within a person and recording event. Report uncertainty intervals and sample sizes. Evaluate difficult and negative examples, slow/fast motion, crossings, different camera views, repeated exposures, skin appearance, age range, facial hair, assistive devices and the actual target use conditions. Agreement alone is not accuracy; constant-response kappa can be undefined.

## Runtime and release checks

Validate the intended browser/OS/codec/device matrix, including physical camera permission changes, device removal, recorder failure, storage quota exhaustion, source eviction, long recordings, memory pressure, slow inference, background tabs and dropped presentation frames. Verify behavior after cancellation, reload and concurrent destructive operations. A synthetic software fixture is not a replacement for these studies.

Record the study decision and limitations in a versioned, independently reviewable artifact. A later model, threshold, preprocessing, temporal extraction or population change needs a documented assessment of whether the evidence still applies. Until those requirements are met, keep the UI and exports labeled research and human review required.
