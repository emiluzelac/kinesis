import { useEffect, useRef, useState } from 'react';
import { Summary, Button, Field, Label, Select } from './ui';
import { liveMessages, pauseState, type LiveOutcome, type LiveMark } from '../domain/practiceLive';
import type { Sheet } from '../domain/practice';
import buildVad, { VADMode } from '@ozymandiasthegreat/vad/lib/embedded.js';

// Require two isolated channels on one clock. A mono microphone can only time a manual exercise.
export function LivePractice({
  stream,
  sheet,
  stereo,
  onMark,
}: {
  stream: MediaStream | null;
  sheet: Sheet;
  stereo: boolean;
  onMark: (m: LiveMark) => void;
}) {
  const target = sheet.target;
  const [hidden, hide] = useState(false),
    [mode, choose] = useState(''),
    [result, setResult] = useState<LiveOutcome>(),
    [elapsed, setTime] = useState(0);
  const [ready, setReady] = useState(false),
    [failure, fail] = useState(''),
    [seen, setSeen] = useState([false, false]);
  const mic = stream?.getAudioTracks()[0];
  const dual = stereo && mic?.getSettings().channelCount === 2;
  const detector = useRef<{ voices: [boolean, boolean]; at: number } | null>(null);
  const last = useRef(-Infinity),
    [cue, setCue] = useState('');
  const [start, begin] = useState<number>();
  const assignment = useRef('');
  const report = useRef(onMark);
  report.current = onMark;
  useEffect(() => {
    if (!dual || !stream || hidden) return;
    setReady(false);
    setSeen([false, false]);
    fail('');
    let active = true,
      timer = 0,
      context: AudioContext | undefined,
      dispose = () => {};
    const unavailable = () => {
      detector.current = null;
      setReady(false);
      fail('Separate speech timing unavailable. Use the manual timer.');
      choose('');
    };
    (async () => {
      const Vad = await buildVad();
      if (!active) return;
      const ctx = (context = new AudioContext({ sampleRate: 16000 }));
      const split = ctx.createChannelSplitter(2);
      ctx.createMediaStreamSource(stream).connect(split);
      const vads = [new Vad(VADMode.AGGRESSIVE, 16000), new Vad(VADMode.AGGRESSIVE, 16000)];
      dispose = () => vads.forEach((v) => v.destroy());
      const channels = vads.map((_, i) => {
        const a = ctx.createAnalyser();
        a.fftSize = 512;
        split.connect(a, i);
        return a;
      });
      await ctx.resume();
      if (!active) return;
      const pcm = new Float32Array(512),
        frame = new Int16Array(320);
      let previous = performance.now(),
        lastAudio = previous,
        clock = ctx.currentTime;
      const delays: number[] = [];
      const streak = [0, 0];
      timer = window.setInterval(() => {
        const now = performance.now();
        const delay = now - previous;
        previous = now;
        delays.push(delay);
        if (delays.length > 100) delays.shift();
        const currentClock = ctx.currentTime;
        const unhealthy =
          ctx.state !== 'running' ||
          currentClock < clock ||
          (currentClock === clock && now - lastAudio >= 150) ||
          document.hidden ||
          mic?.muted ||
          mic?.readyState !== 'live' ||
          delay > 350 ||
          delays.slice().sort((a, b) => a - b)[Math.ceil(delays.length * 0.95) - 1] > 350;
        if (unhealthy) {
          detector.current = null;
          streak.fill(0);
          clock = currentClock;
          setReady(false);
          setSeen([false, false]);
          choose('');
          return;
        }
        // Timers can run twice within an audio render block. Never count a duplicate
        // sample as fresh speech or reset a verified input from one repeated tick.
        if (currentClock === clock) return;
        clock = currentClock;
        lastAudio = now;
        const voices = channels.map((a, i) => {
          a.getFloatTimeDomainData(pcm);
          let energy = 0;
          for (let j = 0; j < 320; j++) {
            const x = Math.min(1, Math.max(-1, pcm[j + 192]));
            frame[j] = x * 32767;
            energy += x * x;
          }
          const speech = vads[i].processFrame(frame) === 1 && energy / 320 > 1e-6;
          streak[i] = speech ? streak[i] + 1 : 0;
          return streak[i] >= 2;
        }) as [boolean, boolean];
        detector.current = { voices, at: now };
        setReady(true);
        if (voices[0] !== voices[1])
          setSeen((old) => (old[+voices[1]] ? old : [old[0] || voices[0], old[1] || voices[1]]));
      }, 20);
    })().catch(() => {
      if (active) unavailable();
    });
    return () => {
      active = false;
      clearInterval(timer);
      dispose();
      detector.current = null;
      void context?.close().catch(() => {});
    };
  }, [dual, stream, hidden, mic]);
  const press = () => {
    if (start !== undefined) {
      const elapsed = (performance.now() - start) / 1000;
      report.current({ at: start, elapsed, outcome: 'stopped' });
      setTime(target ? Math.min(target, elapsed) : elapsed);
      begin(undefined);
      setResult('stopped');
      return;
    }
    const now = performance.now();
    assignment.current = mode;
    setTime(0);
    setResult('waiting');
    begin(now);
    if (now - last.current >= 9000) {
      setCue((sheet.pin || sheet.delivery || liveMessages.waiting).split(/\s+/).slice(0, 19).join(' '));
      last.current = now;
    } else setCue('');
  };
  useEffect(() => {
    if (hidden) return;
    const key = (e: KeyboardEvent) => {
      if (
        e.code === 'KeyP' &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.repeat &&
        !(e.target as Element)?.closest('input,select,textarea,[contenteditable=true]') &&
        !document.querySelector('[role=dialog],[role=alertdialog]')
      ) {
        e.preventDefault();
        press();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  useEffect(() => {
    if (start === undefined) return;
    const usePair = !!assignment.current;
    let tick = performance.now();
    const update = () => {
      const now = performance.now(),
        elapsed = (now - start) / 1000;
      const d = detector.current;
      const healthy =
        !document.hidden &&
        now - tick <= 350 &&
        (!mic || (!mic.muted && mic.enabled && mic.readyState === 'live')) &&
        (!usePair || !!(d && now - d.at < 150 && mode === assignment.current));
      const voices =
        usePair && d && elapsed > 0.15
          ? mode === '1'
            ? d.voices
            : ([d.voices[1], d.voices[0]] as [boolean, boolean])
          : undefined;
      const outcome = pauseState(elapsed, target, healthy, voices);
      tick = now;
      setTime(target ? Math.min(target, elapsed) : elapsed);
      if (outcome === 'waiting') return;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      begin(undefined);
      setResult(outcome);
      report.current({ at: start, elapsed, outcome });
    };
    const timer = window.setInterval(update, 50);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [start, target, mode, mic]);
  if (hidden)
    return (
      <Button variant="outline" onClick={() => hide(false)}>
        Show pause coach
      </Button>
    );
  return (
    <div className="coach live-coach">
      <div className="coach-line">
        <div
          className="coach-clock"
          style={
            { '--progress': target ? String((elapsed / target) * 100) + '%' : '0%' } as React.CSSProperties
          }
        >
          {(target ? target - elapsed : elapsed).toFixed(1)} s
        </div>
        <div className="coach-goal">
          <strong role="status">
            {result === 'waiting'
              ? cue || 'Pause in progress'
              : result
                ? liveMessages[result]
                : 'Pause coach'}
          </strong>
          <p>
            {mode ? 'Two verified inputs · estimated speech' : 'Manual timer only'} · Press P to{' '}
            {start === undefined ? 'start' : 'stop'}
          </p>
        </div>
        <div className="coach-actions">
          <Button onClick={press}>{start === undefined ? 'Start pause' : 'Stop pause'}</Button>
          <Button
            variant="ghost"
            onClick={() => {
              begin(undefined);
              setResult(undefined);
              setTime(0);
              choose('');
              hide(true);
            }}
          >
            Hide coach
          </Button>
        </div>
      </div>
      {dual ? (
        <details>
          <Summary>Two-person timing</Summary>
          <p>
            Speak separately into each isolated input. Confirm both people agree to coaching. The timer stops
            when either input picks up speech.
          </p>
          <p>
            {failure ||
              'Input 1 ' + (seen[0] ? 'heard' : 'waiting') + ' · Input 2 ' + (seen[1] ? 'heard' : 'waiting')}
          </p>
          <Field>
            <Label>Verified input assignment</Label>
            <Select
              value={mode}
              disabled={start !== undefined || !ready || !seen.every(Boolean)}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Manual only</option>
              <option value="1">Me on 1, other person on 2</option>
              <option value="2">Me on 2, other person on 1</option>
            </Select>
          </Field>
        </details>
      ) : (
        stereo && <p>Two isolated channels unavailable. Only elapsed time will be measured.</p>
      )}
    </div>
  );
}
