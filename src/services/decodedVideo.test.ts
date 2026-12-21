import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { presentationOriginUs, decodedFrameInterval, inspectVideoInput, openVideoInput, packetTimingSummary, presentationTimeUs } from './decodedVideo';
import { verifyAssetBytes } from './verifiedModelAssets';

test('decoded frame support follows actual VFR PTS, known duration, and the media end', () => {
  assert.deepEqual(decodedFrameInterval({ timestamp_us: 30_000, duration_us: 70_000 }, 100_000, 170_000), { start_us: 30_000, end_us: 100_000 });
  assert.deepEqual(decodedFrameInterval({ timestamp_us: 100_000, duration_us: 100_000 }, null, 170_000), { start_us: 100_000, end_us: 170_000 });
  assert.deepEqual(decodedFrameInterval({ timestamp_us: 30_000, duration_us: 20_000 }, 100_000, 170_000), { start_us: 30_000, end_us: 50_000 });
  assert.equal(decodedFrameInterval({ timestamp_us: 100_000, duration_us: 0 }, null, 170_000), null);
  assert.equal(decodedFrameInterval({ timestamp_us: 100_000, duration_us: 10_000 }, 100_000, 170_000), null);
});

test('rounding absolute frame ends avoids artificial one-microsecond gaps at fractional frame rates', () => {
  const fps = 30_000 / 1001;
  for (let index = 0; index < 120; index++) {
    const time = index / fps;
    const duration = 1 / fps;
    const next = presentationTimeUs((index + 1) / fps);
    const interval = decodedFrameInterval({
      timestamp_us: presentationTimeUs(time), duration_us: presentationTimeUs(duration), end_timestamp_us: presentationTimeUs(time + duration),
    }, next, 10_000_000);
    assert.equal(interval?.end_us, next);
  }
});

test('invalid timestamps and unknown final duration are not fabricated into supported frames', () => {
  assert.equal(presentationTimeUs(.0005), 500);
  assert.throws(() => presentationTimeUs(Infinity), /representable/);
  assert.throws(() => presentationTimeUs(Number.MAX_SAFE_INTEGER), /representable/);
  assert.equal(decodedFrameInterval({ timestamp_us: -10, duration_us: 20 }, null, 100), null);
  assert.equal(decodedFrameInterval({ timestamp_us: 20, duration_us: 0 }, null, 100), null);
});

test('cadence summary distinguishes variable intervals, duplicates, and insufficient data', () => {
  const variable = packetTimingSummary([0, 30_000, 100_000, 130_000].map((timestamp_us) => ({ timestamp_us, duration_us: 30_000 })), 1_000_000);
  assert.equal(variable.vfrDetected, true);
  assert.equal(variable.frameCount, 4);
  assert.equal(packetTimingSummary([{ timestamp_us: 0, duration_us: 100_000 }], 1000).cadenceEstablished, false);
  assert.equal(packetTimingSummary([0, 0, 100_000].map((timestamp_us) => ({ timestamp_us, duration_us: 100_000 })), 1_000_000).duplicateTimestamps, 1);
});

test('runtime integrity accepts exact bytes and rejects a different model before use', async () => {
  const bytes = new TextEncoder().encode('abc').buffer;
  assert.deepEqual(await verifyAssetBytes(bytes, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'), new Uint8Array(bytes));
  await assert.rejects(() => verifyAssetBytes(bytes, '0'.repeat(64)), /integrity check failed/);
});


test('WebM origins become a shared clock, with edit-list preroll excluded', () => {
  const timing = (timestamp_us: number) => ({ timestamp_us, duration_us: 250_000 });
  for (const start of [7000, 24000]) {
    assert.equal(presentationOriginUs([timing(start+250000),timing(start)], true), start);
    assert.throws(() => presentationOriginUs([timing(start)], false), /video timing/);
  }
  assert.equal(presentationOriginUs([timing(-250_000), timing(0), timing(250_000)], false),0);
  assert.throws(() => presentationOriginUs([timing(-250_000)], true));
});

test('offset WebM keeps the native start for playback and zero-based duration for review', async () => {
  for (const [name, origin] of [['offset-origin.webm', 2_000_000], ['zero-origin-edit-list.mp4', 0]] as const) {
    const encoded = await readFile(new URL(`./fixtures/${name}.base64`, import.meta.url), 'utf8');
    const blob = new Blob([Buffer.from(encoded.trim(), 'base64')]);
    const input = openVideoInput(blob);
    try {
      const {properties,track} = await inspectVideoInput(input, blob);
      assert.equal(await track.getFirstTimestamp(), origin ? 2 : -.25);
      assert.equal(properties.presentation_origin_us ?? 0, origin);
      assert.equal(properties.duration_us, 1_000_000);
    } finally { input.dispose(); }
  }
});

test('source hashing streams bounded chunks and matches a standard digest', async () => {
  const { computeBlobSha256 } = await import('./mediaDecoder');
  const { createHash } = await import('node:crypto');
  const data = new Uint8Array(9 * 1024 * 1024 + 1).fill(47);
  const source = new Blob([data]);
  source.arrayBuffer = () => { throw new Error('Unbounded read'); };
  assert.equal(await computeBlobSha256(source), createHash('sha256').update(data).digest('hex'));
});

test('preflight limits protect analysis without claiming a measured capacity', async () => {
  const { validateDimensions, checkFrameBudget } = await import('./mediaLimits');
  validateDimensions(1920,1080);
  assert.throws(() => validateDimensions(8000,6000), /resolution/);
  checkFrameBudget(54000);
  assert.throws(() => checkFrameBudget(54001), /shorter/);
});

test('excerpt cuts skip sub-millisecond frame tails without shifting ordinary trim points', async (t) => {
  const { Conversion } = await import('mediabunny');
  const { transcodeExcerpt } = await import('./excerpt');
  const encoded = await readFile(new URL('../../tests/fixtures/vfr-test-pattern.webm.base64', import.meta.url), 'utf8');
  const input = openVideoInput(new Blob([Buffer.from(encoded.trim(), 'base64')]));
  t.after(() => input.dispose());
  // Use real packet timing and stop just before the browser-only encoder.
  const cuts: number[] = [];
  t.mock.method(Conversion, 'init', async ({ trim }: { trim: { start: number } }) => {
    cuts.push(trim.start);
    throw new Error('Reached the encoder');
  });
  for (const start of [0, 0.04, 0.049999, 0.05, 0.050001]) {
    await assert.rejects(transcodeExcerpt(input, start, 0.4), /Reached the encoder/);
  }
  assert.deepEqual(cuts, [0, 0.04, 0.05, 0.05, 0.050001]);
  await assert.rejects(transcodeExcerpt(input, 0, 31), /up to 30 seconds/);
});
