import { useEffect, useRef, useState } from 'react';
import {
  channelStats,
  parseCaptions,
  second,
  type Practice,
  type AudioData,
  type Cue,
} from '../domain/practice';
import { reviewTime } from '../domain/reading';
import type { Asset } from '../domain/schema';
import { measureAudio, sample } from '../services/practiceAudio';
import { Summary, Button, Field, Input, Label, Select } from './ui';
import { PracticeDialog } from './PracticeForms';

export function PracticeAudio({
  asset,
  p,
  audio,
  now,
  save,
  mark,
  seek,
  block,
}: {
  asset: Asset;
  p: Practice;
  audio?: AudioData;
  now: number;
  save: (data: Partial<Practice>) => Promise<boolean>;
  mark: (cue: Cue) => void;
  seek: (time: number) => void;
  block: (busy: boolean) => void;
}) {
  const [status, show] = useState(''),
    [error, fail] = useState(''),
    [pending, setPending] = useState<Cue[]>([]),
    [raw, setRaw] = useState(''),
    [offset, setOffset] = useState('0');
  const [page, showPage] = useState(0);
  const ref = useRef<AbortController | null>(null),
    player = useRef<AudioContext | null>(null);
  const [consent, ask] = useState(false);
  const [input, chooseInput] = useState<'primary' | '0' | '1'>('primary');
  useEffect(
    () => () => {
      ref.current?.abort();
      void player.current?.close().catch(() => {});
    },
    [],
  );
  const stats = audio?.pair ? channelStats(audio.pair, p.duration) : null;
  const duration = (us: number) => `${(us / second).toFixed(1)} s`;
  const cancel = () => {
    ref.current?.abort();
  };
  async function job(task: (signal: AbortSignal) => Promise<void>) {
    if (ref.current) return;
    const control = new AbortController();
    ref.current = control;
    show('Preparing audio…');
    fail('');
    block(true);
    try {
      await task(control.signal);
    } catch (e) {
      if (!control.signal.aborted)
        fail(e instanceof Error ? e.message : 'Could not process audio. Try again.');
    } finally {
      ref.current = null;
      block(false);
      show('');
    }
  }
  const run = () =>
    job(async (signal) => {
      show('Measuring speech on this device…');
      await measureAudio(asset, p.audio, signal, async (data) => {
        if (!(await save({ audio: data })))
          throw Error('Could not save audio measurements. Free up storage or reload.');
        show('Measured through ' + reviewTime(data.through));
      });
    });
  const listen = (channel: 0 | 1) =>
    job(async (signal) => {
      const ctx = new AudioContext();
      player.current = ctx;
      try {
        await ctx.resume();
        const { pcm } = await sample(asset, now, 6, signal, channel);
        signal.throwIfAborted();
        const buffer = ctx.createBuffer(1, pcm.length, 16000);
        buffer.getChannelData(0).set(pcm);
        const node = ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(ctx.destination);
        show('Listening to input ' + (channel + 1) + '…');
        await new Promise<void>((resolve) => {
          node.onended = () => resolve();
          signal.addEventListener(
            'abort',
            () => {
              node.stop();
              resolve();
            },
            { once: true },
          );
          node.start();
        });
      } finally {
        player.current = null;
        await ctx.close().catch(() => {});
      }
    });
  const recognize = () =>
    job(async (signal) => {
      ask(false);
      const channel = audio?.pair && input !== 'primary' ? (input === '0' ? 0 : 1) : undefined;
      const { pcm, end, bins } = await sample(asset, now, 25, signal, channel);
      if (!bins.some((b) => b.speech))
        throw Error('No speech detected here. Choose a different starting point.');
      const { transcribe } = await import('../services/speechAssets');
      const cues = await transcribe(pcm, now, end, signal, show);
      if (!cues.length) throw Error('No words returned. Mark a turn manually.');
      setPending(cues);
      setRaw('');
    });
  const offsetPreview = (file: string, value: string) => {
    try {
      setPending(parseCaptions(file, Number(value), p.duration));
      fail('');
    } catch (e) {
      setPending([]);
      fail((e as Error).message);
    }
  };
  return (
    <div className="coach-stack">
      <div className="coach-line">
        <div>
          <strong>
            {audio
              ? audio.complete
                ? audio.source
                : 'Paused at ' + reviewTime(audio.through)
              : 'Find pauses in this recording'}
          </strong>
          <p>
            {audio?.complete
              ? 'Speech estimates are approximate. Check each handoff by ear.'
              : 'Measures speech, pitch and quiet on this device. No camera analysis.'}
          </p>
        </div>
        {!status && (
          <Button size="sm" variant="outline" onClick={run}>
            {!audio ? 'Analyze audio' : audio.complete ? 'Reanalyze audio' : 'Resume audio'}
          </Button>
        )}
      </div>
      {status && (
        <div className="coach-line">
          <span role="status">{status}</span>
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        </div>
      )}
      {stats && audio && audio.complete && (
        <details>
          <Summary>Check the two audio inputs</Summary>
          <p>
            Listen at the playhead. Only assign speakers if each input contains one distinct voice throughout.
            Echo or a shared mix can affect timing.
          </p>
          <div className="coach-actions">
            {([0, 1] as const).map((i) => (
              <Button key={i} size="sm" variant="outline" disabled={!!status} onClick={() => listen(i)}>
                Listen to input {i + 1}
              </Button>
            ))}
          </div>
          {stats.unreliable ? (
            <p>These inputs overlap too much or lack enough separate speech. Confirm speakers manually.</p>
          ) : (
            <Field>
              <Label>My verified input</Label>
              <Select
                disabled={!!status}
                value={audio.me ?? ''}
                onChange={(e) =>
                  void save({
                    audio: {
                      ...audio,
                      stableGain: false,
                      me: e.target.value === '' ? undefined : (Number(e.target.value) as 0 | 1),
                    },
                    reference: undefined,
                  })
                }
              >
                <option value="">Unassigned</option>
                <option value="0">Input 1 is me, input 2 is the other person</option>
                <option value="1">Input 2 is me, input 1 is the other person</option>
              </Select>
            </Field>
          )}
          {audio.me !== undefined && (
            <label className="coach-check">
              <input
                type="checkbox"
                disabled={!!status}
                checked={audio.stableGain ?? false}
                onChange={(e) => void save({ audio: { ...audio, stableGain: e.target.checked } })}
              />
              I used the same microphone position and fixed gain. Compare speech levels.
            </label>
          )}
          <p>Across {duration(p.duration)} of recording</p>
          <dl className="coach-stats">
            {[
              [audio.me === 0 ? 'Me only' : audio.me === 1 ? 'Other only' : 'Input 1 only', stats.first],
              [audio.me === 1 ? 'Me only' : audio.me === 0 ? 'Other only' : 'Input 2 only', stats.second],
              ['Both', stats.both],
              ['Quiet', stats.quiet],
              ['Unmeasured', stats.unknown],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{duration(Number(v))}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <details>
        <Summary>Transcript{p.cues.length ? ' · ' + p.cues.length + ' lines' : ''}</Summary>
        <p>
          Start at the playhead for up to 25 seconds of English speech, or import a WebVTT file. Verify words
          and speakers before using them.
        </p>
        <div className="coach-actions">
          <Button
            size="sm"
            variant="outline"
            disabled={!!status}
            onClick={() => {
              chooseInput('primary');
              ask(true);
            }}
          >
            Transcribe from here
          </Button>
          <label className="coach-file">
            Import captions
            <input
              type="file"
              className="sr-only"
              disabled={!!status}
              accept=".vtt,text/vtt"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                e.target.value = '';
                setPending([]);
                setRaw('');
                setOffset('0');
                if (f.size > 2000000) {
                  fail('Choose a WebVTT file under 2 MB.');
                  return;
                }
                try {
                  const text = await f.text();
                  setRaw(text);
                  offsetPreview(text, '0');
                } catch {
                  fail('Unable to read captions.');
                }
              }}
            />
          </label>
        </div>
        {raw && (
          <Field>
            <Label>Offset in seconds</Label>
            <Input
              type="number"
              step=".1"
              value={offset}
              onChange={(e) => {
                setOffset(e.target.value);
                offsetPreview(raw, e.target.value);
              }}
            />
          </Field>
        )}
        {pending.length > 0 && (
          <div className="coach-stack">
            <strong>Preview · {pending.length} lines</strong>
            <div className="coach-scroll">
              {pending.map((c, i) => (
                <p key={i}>
                  {reviewTime(c.start)} · {c.text}
                </p>
              ))}
            </div>
            <p>
              {raw ? 'Replaces the draft transcript.' : 'Replaces draft lines overlapping this excerpt.'}{' '}
              Saved turns stay unchanged.
            </p>
            <div className="coach-actions">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setRaw('');
                  setPending([]);
                }}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!!status}
                onClick={async () => {
                  const cues = raw
                    ? pending
                    : [
                        ...p.cues.filter((c) => c.end <= pending[0].start || c.start >= pending.at(-1)!.end),
                        ...pending,
                      ].sort((a, b) => a.start - b.start);
                  if (await save({ cues })) {
                    showPage(0);
                    setPending([]);
                    setRaw('');
                  }
                }}
              >
                Use transcript
              </Button>
            </div>
          </div>
        )}
        {p.cues.slice(page, page + 10).map((c, i) => (
          <div className="coach-cue" key={i}>
            <button onClick={() => seek(c.start)}>{reviewTime(c.start)}</button>
            <span>{c.text}</span>
            <Button size="sm" variant="outline" disabled={!!status} onClick={() => mark(c)}>
              Mark turn
            </Button>
          </div>
        ))}
        <div className="coach-actions">
          {page > 0 && (
            <Button size="sm" variant="ghost" onClick={() => showPage(page - 10)}>
              Earlier lines
            </Button>
          )}
          {page + 10 < p.cues.length && (
            <Button size="sm" variant="ghost" onClick={() => showPage(page + 10)}>
              Later lines
            </Button>
          )}
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
      {consent && (
        <PracticeDialog title="Transcribe this excerpt?" close={() => ask(false)}>
          {audio?.pair ? (
            <Field>
              <Label>Audio to transcribe</Label>
              <Select value={input} onChange={(e) => chooseInput(e.target.value as typeof input)}>
                <option value="primary">
                  {audio.source === 'Two tracks' ? 'Primary track' : 'Both channels'}
                </option>
                <option value="0">Input 1</option>
                <option value="1">Input 2</option>
              </Select>
            </Field>
          ) : (
            <p>Uses the primary audio track. Analyze audio first to check for separate inputs.</p>
          )}
          <p>
            Load Whisper Tiny English and its runtime from Kinesis, about 65 MB in total. Audio stays on this device.
          </p>
          <p>
            Draft words and timestamps can be wrong, especially in noise or overlapping speech. Check them
            against the recording.
          </p>
          <div className="coach-actions">
            <Button variant="outline" onClick={() => ask(false)}>
              Cancel
            </Button>
            <Button onClick={recognize}>Load and transcribe</Button>
          </div>
        </PracticeDialog>
      )}
    </div>
  );
}
