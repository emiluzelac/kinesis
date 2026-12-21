import { questionLesson } from '../domain/coaching';
import { liveMessages } from '../domain/practiceLive';
import { useState, useRef, useEffect } from 'react';
import { PlayLinear } from '@emiluzelac/icona';
import { Summary, Button } from './ui';
import { PracticeDialog } from './PracticeForms';
import { original } from '../services/practiceAudio';
import { reviewTime } from '../domain/reading';
import { followUps, shareableMoments, roles, second, type Moment, type Role } from '../domain/practice';
import type { Asset } from '../domain/schema';
import { triggerFileDownload } from '../services/exporter';

export function ReplayTurn({ asset, moment, close }: { asset: Asset; moment: Moment; close: () => void }) {
  return (
    <ReplayExchange
      asset={asset}
      startUs={moment.turn.start}
      endUs={moment.gap.end ?? moment.turn.end}
      label={moment.turn.kind}
      close={close}
    />
  );
}
export function ReplayExchange({
  asset,
  startUs,
  endUs,
  label,
  close,
}: {
  asset: Asset;
  startUs: number;
  endUs: number;
  label: string;
  close: () => void;
}) {
  const [url, setUrl] = useState(''),
    [error, fail] = useState('');
  const origin = (asset.media_properties.presentation_origin_us ?? 0) / second;
  const start = Math.max(0, startUs / second - 2),
    end = Math.min(asset.media_properties.duration_us / second, endUs / second + 2);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let active = true,
      value = '';
    original(asset)
      .then((blob) => {
        if (active) {
          value = URL.createObjectURL(blob);
          setUrl(value);
        }
      })
      .catch(() => {
        if (active)
          fail('The original is unavailable or unverified. Attach the matching recording to replay.');
      });
    return () => {
      active = false;
      if (value) URL.revokeObjectURL(value);
    };
  }, [asset]);
  const play = (from = start) => {
    const v = ref.current;
    if (v) {
      v.currentTime = from + origin;
      void v.play().catch(() => {});
    }
  };
  return (
    <PracticeDialog title="Replay the exchange" close={close}>
      <p>
        {reviewTime(start * second)} – {reviewTime(end * second)} · {label}
      </p>
      {url ? (
        <video
          ref={ref}
          playsInline
          controls
          src={url}
          onLoadedMetadata={() => play()}
          onTimeUpdate={(e) => {
            if (e.currentTarget.currentTime >= end + origin) e.currentTarget.pause();
          }}
          onError={() => fail('Playback unavailable for this recording.')}
        />
      ) : (
        !error && <p>Checking the original…</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="coach-actions">
        <Button variant="outline" onClick={close}>
          Close
        </Button>
        {url && endUs - startUs >= 10 * second && (
          <Button variant="outline" onClick={() => play(Math.max(start, endUs / second - 2))}>
            Play the end
          </Button>
        )}
        {url && <Button onClick={() => play()}>Play again</Button>}
      </div>
    </PracticeDialog>
  );
}
const choices: Record<Role, string> = {
  self: 'I spoke',
  other: 'They replied',
  both: 'Both',
  unknown: 'Unsure',
};
export function MomentReview({
  moment: m,
  choose,
  play,
  available,
  showMotion,
}: {
  moment: Moment;
  choose?: (next: Role) => void;
  play: () => void;
  available: boolean;
  showMotion: boolean;
}) {
  const { turn: t, gap } = m;
  const question =
    t.confirmed && t.kind === 'Question' && t.speaker === 'self' ? questionLesson(t.quote) : undefined;
  return (
    <div className="coach-exchange">
      <div className="coach-line">
        <h3>
          {t.speaker === 'self' && ['Question', 'Label', 'Mirror'].includes(t.kind)
            ? 'Did I leave room for a reply?'
            : t.kind === 'Offer'
              ? 'Which terms mattered?'
              : t.kind === 'Summary'
                ? 'What did they confirm?'
                : 'Check the next step'}
        </h3>
        <Button variant="outline" size="sm" disabled={!available} onClick={play}>
          <PlayLinear size={16} />
          Replay with context
        </Button>
      </div>
      {!available && <p>The original is unavailable for replay.</p>}
      <p>
        {roles[t.speaker]} · {t.kind} at {reviewTime(t.start)}
        {t.start !== t.end && ' – ' + reviewTime(t.end)}
      </p>
      {t.live && (
        <p>
          Live exercise · approximately {t.live.elapsed.toFixed(1)} s on the timer.{' '}
          {liveMessages[t.live.outcome]} Check the recording to confirm timing.
        </p>
      )}
      {t.quote && (
        <blockquote>{t.confirmed ? '“' + t.quote + '”' : 'Unverified draft · ' + t.quote}</blockquote>
      )}
      {gap.start !== undefined && gap.end !== undefined && (
        <div className="coach-gap">
          <div>
            <span>Speech ends</span>
            <b>{reviewTime(gap.start)}</b>
          </div>
          <div>
            <i />
            <strong>{gap.duration!.toFixed(1)} s</strong>
            <i />
          </div>
          <div>
            <span>Speech resumes</span>
            <b>{reviewTime(gap.end)}</b>
          </div>
        </div>
      )}
      <p>
        {gap.message}{' '}
        {gap.candidate && gap.candidate !== 'unknown'
          ? 'Input estimate for next voice · ' + roles[gap.candidate] + '. Confirm by ear.'
          : gap.status !== 'unavailable'
            ? 'Audio timing alone cannot identify the speaker.'
            : ''}
      </p>
      {choose ? (
        <div className="coach-actions" role="group" aria-label="Who spoke next?">
          {(Object.keys(choices) as Role[]).map((role) => (
            <Button
              size="sm"
              variant="outline"
              key={role}
              aria-pressed={t.next === role}
              onClick={() => choose(role)}
            >
              {choices[role]}
            </Button>
          ))}
        </div>
      ) : (
        <p>Next speaker · {choices[t.next]}</p>
      )}
      <strong className="coach-tip">{m.advice}</strong>
      {question && (
        <div className="lesson-tip">
          <strong>{question.title}</strong>
          <p>{question.listen}</p>
          <p>{question.tryNext}</p>
        </div>
      )}
      {t.pin && t.pin !== m.advice && <p>Prepared prompt · {t.pin}</p>}
      {t.kind === 'Summary' && <p>Response to the summary · {t.response}</p>}
      {m.delivery.map((text) => (
        <p key={text}>{text}</p>
      ))}
      {showMotion && m.motion.length > 0 && (
        <details>
          <Summary>Movement during this turn · {roles[t.trackRole]}</Summary>
          {m.motion.map((item) => (
            <p key={item.id}>
              {reviewTime(item.at)} · {item.text}
            </p>
          ))}
          <p>These are estimated movements on the track you selected. Replay to check context.</p>
        </details>
      )}
      {t.action && (
        <p>
          <b>{t.action}</b> · {t.owner || 'No owner recorded'} · {t.due || 'No due date recorded'}
        </p>
      )}
    </div>
  );
}
export function SharePractice({
  moments,
  initial,
  initialMoments = [],
  save,
  close,
}: {
  moments: Moment[];
  initial: string[];
  initialMoments?: string[];
  save?: (chosen: string[], evidence: string[]) => Promise<boolean>;
  close: () => void;
}) {
  const [ids, pick] = useState(initial),
    [error, fail] = useState('');
  const [evidence, include] = useState(initialMoments);
  const selected = shareableMoments(moments, evidence);
  const title = selected.length ? 'Practice review' : 'Follow-ups';
  const filename = selected.length ? 'Kinesis-practice' : 'Kinesis-follow-ups';
  const rows = followUps(moments, ids);
  const lines = [
    ...selected.map((m) => reviewTime(m.at) + ' – ' + reviewTime(m.end) + ' · ' + m.text),
    ...rows.map((r) =>
      [reviewTime(r.at), r.action, r.owner || 'No owner recorded', r.due || 'No due date recorded'].join(
        ' · ',
      ),
    ),
  ];
  const download = async (pdf: boolean) => {
    try {
      if (save && !(await save(ids, evidence))) throw Error();
      if (pdf) {
        const { buildPracticePdf, loadReportAssets } = await import('../services/pdfReport');
        const file = buildPracticePdf(selected, rows, await loadReportAssets());
        triggerFileDownload(filename + '.pdf', file, 'application/pdf');
      } else {
        const body = document.createElement('ol');
        for (const s of lines) {
          const li = document.createElement('li');
          li.textContent = s;
          body.append(li);
        }
        const html =
          '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Kinesis · ' +
          title +
          '</title><style>body{max-width:44rem;margin:3rem auto;padding:1rem;font:16px/1.6 system-ui;color:#191820}li{padding:1rem 0;border-bottom:1px solid #ddd;white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>Kinesis · ' +
          title +
          '</h1>' +
          body.outerHTML +
          '</html>';
        triggerFileDownload(filename + '.html', html, 'text/html');
      }
    } catch {
      fail('Could not save the selected follow-ups. Try again.');
    }
  };
  return (
    <PracticeDialog title="Share selected details" close={close}>
      <p>
        Review every line below. Only checked items will appear. Your plan, quotes and prepared prompts stay
        private.
      </p>
      {moments
        .filter((m) => m.turn.action.trim() && !m.turn.dismissed)
        .map(({ turn: t }) => (
          <label key={t.id} className="coach-check">
            <input
              type="checkbox"
              checked={ids.includes(t.id)}
              onChange={(e) => pick(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id))}
            />
            {t.action}
          </label>
        ))}
      <details>
        <Summary>Include timing and movement</Summary>
        <p>Includes the speaker you marked and any delivery and movement estimates for each selected turn.</p>
        {moments
          .filter((m) => !m.turn.dismissed)
          .map(({ turn: t }) => (
            <label key={t.id} className="coach-check">
              <input
                type="checkbox"
                checked={evidence.includes(t.id)}
                onChange={(e) =>
                  include(e.target.checked ? [...evidence, t.id] : evidence.filter((id) => id !== t.id))
                }
              />
              {reviewTime(t.start)} · {t.kind}
            </label>
          ))}
      </details>
      <strong>Export preview</strong>
      {!lines.length ? (
        <p>Check an action or turn to preview it.</p>
      ) : (
        lines.map((line, i) => (
          <p className="coach-preview" key={i}>
            {line}
          </p>
        ))
      )}
      {error && <p role="alert">{error}</p>}
      <div className="coach-actions">
        <Button variant="ghost" onClick={close}>
          Close
        </Button>
        <Button disabled={!lines.length} variant="outline" onClick={() => download(false)}>
          Save HTML
        </Button>
        <Button disabled={!lines.length} onClick={() => download(true)}>
          Save PDF
        </Button>
      </div>
    </PracticeDialog>
  );
}
