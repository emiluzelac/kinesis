# Optional AU worker protocol

No AU estimation worker is bundled. This contract describes a separately supplied provider. A compatible response is not proof of scientific validation or licensing clearance.

The configured analysis endpoint receives `POST` JSON after authorization. An example request shape is:

```json
{
  "contract_version": "observable-au/1",
  "image_scope": "face_crop",
  "image_jpeg_base64": "<encoded cropped JPEG bytes>",
  "source_face_box": { "x": 0.2, "y": 0.1, "w": 0.3, "h": 0.4 },
  "face_box": { "x": 0, "y": 0, "w": 1, "h": 1 },
  "provider_name": "Configured provider",
  "provider_version": "Configured version",
  "max_duration_ms": 2500
}
```

`source_face_box` describes the normalized ROI in the source image. The JPEG contains only that ROI, rounded outward to its pixel bounds. `face_box` refers to the crop itself. No whole-frame JPEG is sent.

A successful response supplies this shape, with the configured provider identity and version exactly matching:

```json
{
  "ok": true,
  "contract_version": "observable-au/1",
  "provider_name": "Configured provider",
  "provider_version": "Configured version",
  "model_id": "Model identifier",
  "model_version": "Weight version or hash",
  "score_type": "occurrence_probability",
  "score_range": { "min": 0, "max": 1 },
  "calibration": { "status": "uncalibrated", "version": null, "reference": null },
  "aus": { "AU1": 0.25, "AU12L": 0.75 }
}
```

The numeric example is synthetic. `occurrence_probability` is the model's declared score scale; it is not the probability that an observation is correct. `ok` may be omitted; when present, only boolean `true` permits success. A response that reports failure cannot be rescued by the presence of scores.

| Score type | Valid values |
| --- | --- |
| `binary_presence` | Integer 0 or 1 |
| `occurrence_probability` | Finite number in [0, 1] |
| `ordinal_intensity` | Integer in [0, 5], representing absence or A–E |
| `continuous_intensity` | Finite number in [0, 5] |

AU keys must be supported `AU<number>` names, optionally suffixed `L` or `R`. The exact allowed set is `SUPPORTED_AU_NUMBERS` in `src/services/auProvider.ts`. Unknown names, empty maps, numeric strings, missing identities, mismatched versions and out-of-range/nonfinite values are rejected. Values are never silently coerced or clamped.

A calibrated declaration requires nonempty `calibration.version` and `calibration.reference`. These are retained as worker-declared provenance. Kinesis does not independently establish the study's validity from those strings.

The health test uses `GET /health` when the analysis endpoint ends in `/v1/au-analyze`; otherwise it sends `GET` to the exact configured endpoint. Return the same identity/model/scale/calibration fields plus a nonempty unique `supported_aus` array in place of `aus`.

The client omits credentials, disallows redirects, sends no referrer and uses a deadline that includes parsing the response body. Default limits are 2,500 ms for analysis and 3,500 ms for health. Upstream cancellation aborts the request. The worker must also bound its own processing; the client cannot stop remote computation after the network request is aborted.

HTTP is permitted only for recognized loopback destinations. Remote destinations require HTTPS and fresh explicit session authorization for the exact endpoint. Browser CORS and private-network restrictions may additionally require provider/deployment configuration. Importing a backup cannot authorize network execution.
