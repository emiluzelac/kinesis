import { handLabel, hasShoulderPair, shoulderLabel } from '../domain/trackingLabels';
import type { PersonRead } from '../domain/read';
import { atTime } from '../domain/coaching';
import { evaluateRegionUsability } from '../domain/signalProcessing';
import { FaceSignal, BodySignal, HandSignal, VoiceSignal } from './SignalIcons';
import { PlayBold, Microphone2Linear, MinimizeSquareLinear, MaximizeSquareLinear } from '@emiluzelac/icona';
import { memo, useMemo } from 'react';
import { getDictionaryEntry } from '../domain/evidenceRules';
import type { Asset, FrameGeometrySample, TrackedPersonFrame, Observation } from '../domain/schema';
import { pauseIntervals, soundAt, type Soundtrack } from '../domain/voice';
import { formatTimecodeUs } from '../domain/timecode';

const time = (us: number) => formatTimecodeUs(us).replace(/^00:/, '').slice(0, -2);

// Own component, so the bars are not rebuilt on every playback tick.
const MovementLane = memo(function MovementLane({
  levels,
  duration,
}: {
  levels: (number | null)[];
  duration: number;
}) {
  const peak = levels.reduce<number>((best, v, i) => ((v ?? 0) > (levels[best] ?? 0) ? i : best), 0);
  const label = levels[peak]
    ? 'Movement, strongest near ' + time(((peak + 0.5) / levels.length) * duration)
    : levels.some((v) => v !== null)
      ? 'Movement, none above the display threshold'
      : 'Movement, not measured for the visible tracks';
  return (
    <div className="movement-lane" data-testid="movement-lane" role="img" aria-label={label}>
      <svg preserveAspectRatio="none" viewBox={`0 0 ${levels.length} 10`} aria-hidden="true">
        {levels.map((level, i) => {
          if (level === null) return null;
          const height = Math.max(1, level * 10);
          return (
            <rect
              key={i}
              data-at={i / levels.length}
              data-level={level.toFixed(2)}
              x={i + 0.15}
              y={10 - height}
              width={0.7}
              height={height}
              opacity={level ? 1 : 0.45}
            />
          );
        })}
      </svg>
    </div>
  );
});

export function SoundRail({
  movement,
  sound,
  observations,
  position,
  duration,
  seek,
  disabled,
}: {
  movement?: (number | null)[];
  sound?: Soundtrack;
  observations: Observation[];
  position: number;
  duration: number;
  seek: (n: number) => void;
  disabled: boolean;
}) {
  const paths = useMemo(() => {
    const steps = Math.min(240, sound?.bins.length || 240);
    const bars = Array.from({ length: steps }, () => ({ voice: false, h: 0 }));
    for (const bin of sound?.bins ?? []) {
      const bar = bars[Math.min(steps - 1, Math.floor((bin.start_us / duration) * steps))];
      bar.h = Math.max(bar.h, 0.8, Math.min(15, 16 * Math.pow(10, (bin.db + 10) / 45)));
      bar.voice ||= bin.speech;
    }
    return [false, true].map((v) =>
      bars
        .map(({ h, voice }, i) =>
          voice === v && h ? `M${((i + 0.5) * 1120) / steps} ${16 - h}v${2 * h}` : '',
        )
        .join(' '),
    );
  }, [sound, sound?.bins.length, duration]);
  // One reachable target per section of the bar. Review details retains every interval.
  const markers = useMemo(() => {
    const sections = new Map<number, Observation>();
    for (const obs of observations) {
      if (
        obs.finality !== 'final' ||
        obs.review_status === 'rejected' ||
        obs.review_status === 'unresolved' ||
        obs.state !== 'detected'
      )
        continue;
      const section = Math.floor((obs.interval.start_us / Math.max(1, duration)) * 16);
      if (!sections.has(section) || obs.source_category !== 'automated_measurement')
        sections.set(section, obs);
    }
    return Array.from(sections.values());
  }, [observations, duration]);
  const pauses = useMemo(() => sound?.summary.pauses ?? pauseIntervals(sound?.bins ?? []), [sound, sound?.summary, sound?.bins.length]);
  const measured = sound?.summary.status === 'measured';
  const pct = Math.min(100, (100 * position) / Math.max(1, duration));
  return (
    <div className="sound-rail">
      {(measured || movement) && (
        <div className="wave-label" aria-hidden="true">
          {measured && (
            <>
              <i />
              Speech
              <i className="other" />
              Other audio
            </>
          )}
          {pauses.length > 0 && (
            <>
              <i className="gap" />
              Pause
            </>
          )}
          {movement && (
            <>
              <i className="move" />
              Movement
            </>
          )}
        </div>
      )}
      {pauses.map((gap) => (
        <div
          key={gap.start_us}
          className="pause-mark"
          data-testid="pause-mark"
          style={{
            left: (100 * gap.start_us) / Math.max(1, duration) + '%',
            width: (100 * (gap.end_us - gap.start_us)) / Math.max(1, duration) + '%',
          }}
        />
      ))}
      {movement && <MovementLane levels={movement} duration={duration} />}
      <div className="rail-progress" style={{ width: pct + '%' }} />
      <svg preserveAspectRatio="none" viewBox="0 0 1120 32" aria-hidden="true">
        <path
          d={paths[0]}
          stroke="var(--other-audio)"
          strokeWidth={Math.min(12, 510 / Math.min(240, sound?.bins.length || 240))}
          strokeLinecap="round"
        />
        <path
          d={paths[1]}
          stroke="var(--sound)"
          strokeWidth={Math.min(12, 510 / Math.min(240, sound?.bins.length || 240))}
          strokeLinecap="round"
        />
      </svg>
      <div className="sound-ticks" aria-hidden="true">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <span key={f}>{time(duration * f)}</span>
        ))}
      </div>
      {markers.map((obs) => {
        const manual = obs.source_category !== 'automated_measurement';
        const label =
          time(obs.interval.start_us) +
          ' · ' +
          (manual ? 'Note' : (getDictionaryEntry(obs.event_definition_id)?.label ?? 'Movement'));
        return (
          <button
            type="button"
            className={'event-pin' + (manual ? ' manual' : '')}
            key={obs.observation_id}
            title={label}
            aria-label={'Jump to ' + label}
            style={{ left: (100 * obs.interval.start_us) / Math.max(1, duration) + '%' }}
            disabled={disabled}
            onClick={() => seek(obs.interval.start_us)}
          />
        );
      })}
      <i style={{ left: pct + '%' }} />
      <input
        type="range"
        min={0}
        max={duration}
        value={position}
        step={1000}
        disabled={disabled}
        aria-label="Seek recording"
        aria-valuetext={time(position)}
        onChange={(e) => seek(Number(e.target.value))}
      />
    </div>
  );
}

function SoundTrace({ sound, position }: { sound: Soundtrack; position: number }) {
  const bins = sound.bins;
  let low = 0,
    high = bins.length;
  while (low < high) {
    const m = (low + high) >>> 1;
    if (bins[m].start_us <= position) low = m + 1;
    else high = m;
  }
  const start = Math.max(0, Math.min(low - 10, bins.length - 20));
  const trace = bins.slice(start, start + 20);
  const y = (db: number) => 36 - Math.max(0, Math.min(32, (db + 60) * 0.59));
  const path = trace
    .map((b, i) => (!i || trace[i - 1].end_us !== b.start_us ? 'M' : 'L') + i * 4 + ' ' + y(b.db))
    .join(' ');
  const index = low - 1 - start;
  return (
    <svg className="sound-trace" viewBox="0 0 78 40" aria-hidden="true">
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {trace[index] && trace[index].end_us > position && (
        <circle cx={index * 4} cy={y(trace[index].db)} r="2.6" fill="white" />
      )}
    </svg>
  );
}

export function Readings({
  audio,
  movement,
  seek,
  open,
  toggle,
  person,
  sound,
  position,
  mirror,
  asset,
  sample,
  processing,
  trackName,
  read,
}: {
  audio: boolean;
  movement: boolean;
  seek: (us: number) => void;
  open: boolean;
  toggle: () => void;
  person?: TrackedPersonFrame;
  sound?: Soundtrack;
  position: number;
  mirror: boolean;
  asset: Asset;
  sample: FrameGeometrySample | null;
  processing: boolean;
  trackName?: string;
  read?: PersonRead;
}) {
  const moment = read?.moments.find((m) => m.range.start_us <= position && position < m.range.end_us);
  const voice = sound?.summary,
    bin = soundAt(sound?.bins ?? [], position);
  const gap = voice?.longest_pause;
  const shift = bin && voice?.speech_level_db != null ? bin.db - voice.speech_level_db : 0;
  const pitch = bin?.pitch_hz && voice?.median_pitch_hz ? bin.pitch_hz / voice.median_pitch_hz : null;
  const voiceTitle = !voice
    ? processing
      ? 'Checking audio…'
      : 'Audio not analyzed'
    : voice.status === 'missing'
      ? 'No audio track'
      : voice.status === 'unavailable'
        ? 'Audio unavailable'
        : !bin
          ? position >= asset.media_properties.duration_us
            ? 'End of recording'
            : 'No sample here'
          : !bin.speech
            ? 'No speech detected'
            : 'Speech detected';
  const yaw = (person?.head_pose_deg?.yaw ?? 0) * (mirror ? -1 : 1);
  const usable = sample && evaluateRegionUsability(sample, person);
  const line = audio && asset.report_transcript?.cues.find(cue => cue.start <= position && position < cue.end);
  const shoulders = person?.pose_landmarks?.slice(11, 13);
  const posture =
    usable?.body && shoulders?.length === 2
      ? (Math.atan2(
          Math.abs(shoulders[0].y - shoulders[1].y) * asset.media_properties.height,
          Math.abs(shoulders[0].x - shoulders[1].x) * asset.media_properties.width,
        ) *
          180) /
        Math.PI
      : null;
  const hands = person?.hand_landmarks?.length ?? 0;
  const clear = person && person.association_status !== 'crossing_unresolved';
  const share = voice?.measured_us ? Math.round((voice.speech_us / voice.measured_us) * 100) : null;
  const level =
    voice?.speech_level_db == null
      ? 'Short sample'
      : shift >= 5
        ? 'Louder'
        : shift <= -5
          ? 'Softer'
          : 'Near typical volume';
  const pending = !sample ? (processing ? 'Analyzing…' : 'No sample') : null;
  const head = pending ?? (
    !person
      ? 'No track'
      : !clear
        ? 'Tracks overlap'
        : person.quality_flags.includes('face_too_small')
          ? 'Face too small to track'
          : !usable?.face || !person.head_pose_deg
          ? 'Angle unavailable'
          : Math.abs(yaw) < 10
            ? 'Facing forward'
            : yaw < 0
              ? 'Facing left'
              : 'Facing right'
  );
  const tilt =
    posture !== null && shoulders
      ? posture * (shoulders[0].y > shoulders[1].y ? 1 : -1) * (mirror ? -1 : 1)
      : 0;
  if (!open)
    return (
      <button
        className="restore-readings frost"
        onClick={toggle}
        aria-label="Show readings"
        title="Show readings"
      >
        <MaximizeSquareLinear />
        Readings
      </button>
    );
  return (
    <section className="readings frost" aria-label="Playback readings">
      <div className="readings-heading">
        <strong>Readings</strong>
        {clear && <span>{trackName || 'Movement'}</span>}
        <button onClick={toggle} aria-label="Hide readings" title="Hide readings">
          <MinimizeSquareLinear />
        </button>
      </div>
      {audio && asset.report_transcript && (
        <div className="reading-caption">
          <strong>Saved transcript</strong>
          <p>{line ? line.text : 'No timed words here.'}</p>
        </div>
      )}
      {read && (
        <div className="reading-read" data-testid="read-widget">
          <div className="read-title">The read</div>
          <strong>{moment ? moment.label : 'Close to their normal'}</strong>
          <p>{moment ? moment.confidence + ' confidence · ' + moment.saw.slice(0, 3).join(', ') : read.moments.length ? 'Jump to a moment that stood out.' : 'Nothing stood out in this recording.'}</p>
          {read.moments.length > 0 && (
            <div className="read-jumps">
              {read.moments.map((m) => (
                <button key={m.range.start_us} onClick={() => seek(m.range.start_us)} aria-pressed={m === moment} title={m.label}>
                  {atTime(m.range.start_us).replace(/\.0$/, '')}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="reading-list">
        {audio && (
          <div className="readout" data-testid="voice-widget">
            <div className="read-title">
              <Microphone2Linear />
              Recording audio
            </div>
            <strong>{voiceTitle}</strong>
            {bin?.speech && (
              <p>
                {level}
                {pitch
                  ? pitch > 1.15
                    ? ' · higher pitch'
                    : pitch < 0.85
                      ? ' · lower pitch'
                      : ' · typical pitch'
                  : ''}
              </p>
            )}
            {sound && bin && <SoundTrace sound={sound} position={position} />}
          </div>
        )}
        {audio && share !== null && voice && (
          <div className="readout speech-share">
            <div className="read-title">
              <VoiceSignal />
              Speech in clip
            </div>
            <strong>
              {(voice.speech_us / 1e6).toFixed(1)} s <em>of {(voice.measured_us / 1e6).toFixed(1)} s</em>
            </strong>
            {gap ? (
              <button
                type="button"
                className="gap-seek"
                title="Listen from just before the longest pause"
                onClick={() => seek(Math.max(0, gap.start_us - 500000))}
              >
                <PlayBold className="inline-block align-middle" size={12} /> Pause · {((gap.end_us - gap.start_us) / 1e6).toFixed(1)} s
              </button>
            ) : (
              <p>{voice.speech_us ? 'No pauses over 0.5 s' : 'No speech detected'}</p>
            )}
            <svg className="dial" viewBox="0 0 44 44" aria-hidden="true">
              <circle cx="22" cy="22" r="19" fill="none" stroke="var(--border)" strokeWidth="4" />
              <circle
                cx="22"
                cy="22"
                r="19"
                fill="none"
                stroke="currentColor"
                strokeWidth="4"
                pathLength="100"
                strokeDasharray={share + ' 100'}
                transform="rotate(-90 22 22)"
              />
              <text x="22" y="25.5" textAnchor="middle" fill="var(--foreground)" fontSize="10" fontWeight="600">
                {share}%
              </text>
            </svg>
          </div>
        )}
        {movement && (
          <>
            <div className="readout" data-testid="movement-widget">
              <div className="read-title">
                <FaceSignal />
                Head position
              </div>
              <strong>{head}</strong>
              {clear && !person.head_pose_deg && !person.quality_flags.includes('face_too_small') && (
                <p>{person.face_recovered ? 'A closer search found the face. Head direction is unavailable here.' : 'No head angle for this frame.'}</p>
              )}
              {clear && person.head_pose_deg && usable?.face && (
                <>
                  <p>About {Math.round(Math.abs(yaw))}° from center</p>
                  <svg className="head-dial" viewBox="0 0 60 34" aria-hidden="true">
                    <path
                      d="M5 30a25 25 0 0 1 50 0"
                      pathLength="100"
                      stroke="var(--muted-foreground)"
                      strokeWidth="5"
                      strokeDasharray="1 4.2"
                      fill="none"
                    />
                    <path
                      d="M30 30V9"
                      transform={'rotate(' + yaw + ' 30 30)'}
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                    />
                    <circle cx="30" cy="30" r="3" fill="currentColor" />
                  </svg>
                </>
              )}
            </div>
            <div className="readout">
              <div className="read-title">
                <BodySignal />
                Shoulders
              </div>
              <strong>
                {pending ?? shoulderLabel(hasShoulderPair(person), clear ? posture : null)}
              </strong>
              {clear && posture !== null && (
                <>
                  <p>{Math.round(posture)}° from level</p>
                  <svg className="shoulder-line" viewBox="0 0 72 44" aria-hidden="true">
                    <path d="M0 22H72" stroke="var(--muted-foreground)" strokeDasharray="3 4" />
                    <g transform={'rotate(' + tilt + ' 36 22)'} stroke="currentColor" fill="currentColor">
                      <path d="M10 22H62" strokeWidth="2.6" />
                      <circle cx="10" cy="22" r="4" />
                      <circle cx="62" cy="22" r="4" />
                    </g>
                  </svg>
                </>
              )}
            </div>
            <div className="readout hand-readout">
              <div className="read-title">
                <HandSignal />
                Hands
              </div>
              <strong>
                {pending ?? handLabel(hands, !!clear)}
              </strong>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
