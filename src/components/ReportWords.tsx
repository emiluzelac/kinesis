import { useEffect, useRef, useState } from 'react';
import { atTime } from '../domain/coaching';
import type { Asset, TimeIntervalUs } from '../domain/schema';
import { parseCaptions, type Cue } from '../domain/practice';
import {
  bothMarked,
  splitCue,
  switchSpeaker,
  wordTime,
  type ReportTranscript,
  type SpokenCue,
} from '../domain/reportTranscript';
import { speakerNames } from '../domain/conversationMoves';

import { Button } from './ui';
import { ReplayExchange } from './PracticeReview';

export type SaveWords = (asset: Asset, transcript: ReportTranscript) => Promise<boolean>;

// Unsaved words live in memory for this visit only. Changing or removing the recording drops them.
type Draft = { lines: SpokenCue[]; alone: boolean; words: Cue[]; singleLine: boolean };
const drafts = new WeakMap<Asset, Draft>();

export function ReportWords({
  asset,
  save,
  pauses,
  cuts,
  speech,
  auto,
  onEditing,
}: {
  asset: Asset;
  save: SaveWords;
  pauses: TimeIntervalUs[];
  cuts: number[];
  speech: boolean;
  auto: boolean;
  onEditing: (editing: boolean) => void;
}) {
  const savedSolo = asset.report_transcript?.speakers === 'one';
  const empty: Draft = { lines: [], alone: savedSolo, words: [], singleLine: false };
  const [draft, setDraft] = useState<Draft>(() => drafts.get(asset) ?? empty);
  const { lines: pending, alone, singleLine } = draft;
  const [split, setSplit] = useState<number>();
  const setPending = (lines: SpokenCue[], changes: Partial<Omit<Draft, 'lines'>> = {}) => {
    const next = lines.length ? { ...draft, ...changes, lines } : empty;
    if (lines.length) drafts.set(asset, next);
    else drafts.delete(asset);
    setDraft(next);
  };
  const marked = pending.some((c) => c.who);
  const firstVoice = (who: SpokenCue['who']) => {
    setPending(
      pending.map(({ who: _, ...c }) => (who ? { ...c, who } : c)),
      { alone: !who, singleLine: false },
    );
    fail('');
  };
  const [error, fail] = useState('');
  const [busy, status] = useState('');
  const [clip, replay] = useState<Cue>();
  const [saving, setSaving] = useState(false);
  const job = useRef<AbortController | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const fields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const duration = asset.media_properties.duration_us;
  const enabled = speech && duration <= 900e6 && asset.hash_verified && asset.replayable;
  const editing = !!busy || !!pending.length || saving;
  useEffect(() => {
    onEditing(editing);
    return () => onEditing(false);
  }, [editing, onEditing]);
  useEffect(
    () => () => {
      job.current?.abort();
      job.current = null;
    },
    [],
  );
  async function prepare(file?: File) {
    if (job.current) return;
    const task = (job.current = new AbortController());
    const { signal } = task;
    fail('');
    try {
      let lines: Cue[];
      let timedWords: Cue[] = [];
      if (file) {
        status('Checking captions…');
        if (file.size > 2e6) throw Error('Choose a WebVTT file under 2 MB.');
        lines = parseCaptions(await file.text(), 0, duration);
      } else {
        const { recognizeRecording, withContext } = await import('../services/recordingTranscript');
        const result = await recognizeRecording(asset, pauses, cuts, signal, status);
        lines = result.cues;
        timedWords = result.timedWords;
        if (!asset.report_transcript) {
          const transcript = await withContext(
            { cues: lines, speakers: 'unknown', automatic: true },
            cuts,
            signal,
            status,
          );
          signal.throwIfAborted();
          if (await save(asset, transcript)) return;
          fail('Could not save the transcript. Check storage before trying again.');
        }
      }
      signal.throwIfAborted();
      setPending(lines, { alone: savedSolo, words: timedWords });
    } catch (e) {
      if (!signal.aborted)
        fail(
          e instanceof TypeError
            ? 'The speech model could not load. Check your connection and try again, or import timed captions.'
            : e instanceof Error
              ? e.message
              : 'Could not prepare the transcript. Try a WebVTT file.',
        );
    } finally {
      if (job.current === task) {
        status('');
        job.current = null;
      }
    }
  }
  async function include() {
    const cues = pending.map((c) => ({ ...c, text: c.text.trim() })).filter((c) => c.text);
    const markedBoth = bothMarked(cues);
    if (marked && !markedBoth) {
      fail('Tap a name where the other person starts talking, or choose Only one person talks.');
      return;
    }
    if (!cues.length || cues.reduce((n, c) => n + c.text.length, 0) > 500000) {
      fail('Include at least one line and up to 500,000 characters.');
      return;
    }
    if (job.current) return;
    const task = (job.current = new AbortController());
    setSaving(true);
    try {
      const speakers = markedBoth ? 'several' : alone ? 'one' : 'unknown';
      const { withContext } = await import('../services/recordingTranscript');
      const words = await withContext({ cues, speakers }, cuts, task.signal, status);
      task.signal.throwIfAborted();
      if (await save(asset, words)) setPending([]);
      else fail('Could not save these words. Check the recording and available storage.');
    } catch {
      if (!task.signal.aborted) fail('Could not update this report. Try again.');
    } finally {
      job.current = null;
      status('');
      setSaving(false);
    }
  }
  return (
    <div className="report-words">
      {busy ? (
        <div className="coach-actions">
          <p role="status">{busy}</p>
          <Button variant="outline" size="sm" onClick={() => job.current?.abort()}>
            Cancel
          </Button>
        </div>
      ) : split !== undefined ? (
        <SplitLine
          line={pending[split]}
          index={split}
          words={draft.words}
          latest={pending[split + 1]?.start}
          play={asset.replayable && asset.hash_verified ? replay : undefined}
          finish={(pair) => {
            if (pair) {
              setPending([...pending.slice(0, split), ...pair, ...pending.slice(split + 1)], {
                singleLine: singleLine || bothMarked(pending),
              });
            }
            setSplit(undefined);
            requestAnimationFrame(() => fields.current[split + (pair ? 1 : 0)]?.focus());
          }}
        />
      ) : pending.length ? (
        <>
          <h3>Check the words before saving</h3>
          <p>
            Replay a line to check it. Speaker labels are optional. To label voices, choose who speaks first
            and tap a name to change {singleLine ? 'just that line' : 'the speaker from that line onward'}. If
            a line contains both voices, split it first. Correct the words or clear a line to leave it out.
          </p>
          <div className="coach-actions" role="group" aria-label="Who speaks first">
            <Button
              size="sm"
              variant="outline"
              aria-pressed={pending[0].who === 'self'}
              onClick={() => firstVoice('self')}
            >
              I speak first
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-pressed={pending[0].who === 'other'}
              onClick={() => firstVoice('other')}
            >
              They speak first
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-pressed={alone && !marked}
              onClick={() => firstVoice(undefined)}
            >
              Only one person talks
            </Button>
          </div>
          {marked && (
            <label className="coach-check">
              <input
                type="checkbox"
                checked={singleLine}
                onChange={(e) => setPending(pending, { singleLine: e.target.checked })}
              />
              Change one line at a time
            </label>
          )}
          <div className="coach-scroll">
            {pending.map((c, i) => (
              <div className="edit-phrase" data-who={c.who} key={i}>
                {c.who && (
                  <button
                    type="button"
                    className="voice-mark"
                    aria-label={
                      'Line ' +
                      (i + 1) +
                      (c.who === 'self' ? ' is yours' : ' is theirs') +
                      (singleLine
                        ? '. Change the speaker on this line only'
                        : '. Change the speaker from here')
                    }
                    onClick={() => setPending(switchSpeaker(pending, i, singleLine))}
                  >
                    {speakerNames[c.who]}
                  </button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!asset.replayable || !asset.hash_verified}
                  aria-label={'Replay line ' + (i + 1)}
                  onClick={() => replay(c)}
                >
                  {atTime(c.start)}
                </Button>
                <textarea
                  ref={(node) => {
                    fields.current[i] = node;
                  }}
                  rows={2}
                  aria-label={'Transcript line ' + (i + 1)}
                  value={c.text}
                  maxLength={4000}
                  onChange={(e) =>
                    setPending(pending.map((x, j) => (i === j ? { ...x, text: e.target.value } : x)))
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={saving || pending.length >= 5000 || !/\S\s+\S/.test(c.text)}
                  aria-label={'Split line ' + (i + 1)}
                  onClick={() => {
                    fail('');
                    setSplit(i);
                  }}
                >
                  Split
                </Button>
              </div>
            ))}
          </div>
          <div className="coach-actions">
            <Button size="sm" disabled={saving} onClick={include}>
              Show my coaching
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setPending([]);
                fail('');
              }}
            >
              Discard draft
            </Button>
          </div>
          <p>
            Only saved words appear in the report, downloads and workspace backups. This draft stays here
            until you save it.
          </p>
        </>
      ) : (
        <>
          <h3>
            {!asset.report_transcript
              ? 'Add the words to this report'
              : alone || bothMarked(asset.report_transcript.cues)
                ? 'Change the words'
                : 'Review the transcript'}
          </h3>
          <p>
            {asset.report_transcript && !alone && !bothMarked(asset.report_transcript.cues)
              ? 'Correct the words or mark speakers to review the exchange. Kinesis never assigns a voice to a face.'
              : enabled
                ? 'Transcribe English on this device or import captions. Saved words are included in this report and in backups.'
                : duration > 900e6
                  ? 'For recordings over 15 minutes, import timed captions or transcribe a shorter clip.'
                  : 'Import timed captions to add what was said.'}
          </p>
          <div className="coach-actions">
            {asset.report_transcript && (
              <Button
                size="sm"
                variant={alone || bothMarked(asset.report_transcript.cues) ? 'outline' : 'primary'}
                onClick={() => setPending(asset.report_transcript!.cues)}
              >
                {alone || bothMarked(asset.report_transcript.cues)
                  ? 'Edit transcript'
                  : asset.report_transcript.automatic
                    ? 'Check words and speakers'
                    : 'Mark who is talking'}
              </Button>
            )}
            {enabled && (
              <Button
                size="sm"
                variant={asset.report_transcript ? 'outline' : 'primary'}
                onClick={() => {
                  void prepare();
                }}
              >
                Transcribe recording
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => upload.current?.click()}>
              Import WebVTT
            </Button>
            <input
              hidden
              type="file"
              accept=".vtt,text/vtt"
              ref={upload}
              aria-label="Recording captions"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void prepare(file);
              }}
            />
          </div>
          {enabled && !asset.report_transcript && (
            <p>
              {auto ? 'Automatic transcripts are on for new analyses.' : 'Automatic transcripts are off.'} You
              can change this in Settings.
            </p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {clip && (
        <ReplayExchange
          asset={asset}
          startUs={clip.start}
          endUs={clip.end}
          label="Check wording"
          close={() => replay(undefined)}
        />
      )}
    </div>
  );
}

function SplitLine({
  line,
  index,
  words,
  latest,
  play,
  finish,
}: {
  line: SpokenCue;
  index: number;
  words: Cue[];
  latest?: number;
  play?: (cue: Cue) => void;
  finish: (pair?: [SpokenCue, SpokenCue]) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const [offset, select] = useState(0);
  const [seconds, setSeconds] = useState('');
  const time = Math.round(Number(seconds) * 1e6);
  const pair = latest !== undefined && time > latest ? undefined : splitCue(line, offset, time);
  const choose = (at: number) => {
    const suggested = wordTime(line, at, words);
    select(at);
    setSeconds(suggested ? String(suggested / 1e6) : '');
  };
  return (
    <div className="split-line">
      <div className="coach-actions">
        <h3 tabIndex={-1} ref={title}>
          Split line {index + 1}
        </h3>
        {play && (
          <Button size="sm" variant="outline" onClick={() => play(line)}>
            Replay {atTime(line.start)}
          </Button>
        )}
      </div>
      <p>Choose the first word of the new line. You can mark its speaker after the split.</p>
      <div className="split-words" role="group" aria-label="First word of the new line">
        {[...line.text.matchAll(/\S+/g)].map(({ 0: word, index: at }, i) =>
          i === 0 ? (
            <span key={at}>{word}</span>
          ) : (
            <button
              key={at}
              type="button"
              aria-label={'Start with ' + word}
              aria-pressed={offset === at}
              data-after={offset > 0 && at >= offset}
              onClick={() => choose(at)}
            >
              {word}
            </button>
          ),
        )}
      </div>
      {offset > 0 && (
        <>
          <p>
            Check the start of the new line between {line.start / 1e6} and {line.end / 1e6} seconds.
          </p>
          <div className="coach-actions">
            <label>
              Start time in seconds
              <input
                type="number"
                inputMode="decimal"
                step="any"
                value={seconds}
                aria-invalid={!!seconds && !pair}
                onChange={(e) => setSeconds(e.target.value)}
              />
            </label>
            {pair && play && (
              <Button size="sm" variant="outline" onClick={() => play(pair[1])}>
                Replay new line
              </Button>
            )}
          </div>
          {seconds && !pair && <p role="alert">Choose a time inside this line and before the next one.</p>}
        </>
      )}
      <div className="coach-actions">
        <Button size="sm" disabled={!pair} onClick={() => finish(pair)}>
          Apply split
        </Button>
        <Button size="sm" variant="outline" onClick={() => finish()}>
          Cancel split
        </Button>
      </div>
    </div>
  );
}
