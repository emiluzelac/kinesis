import type { ReportFrames } from '../services/reportFrames';
import { useState } from 'react';
import { PlayLinear } from '@emiluzelac/icona';
import { reportHeading, atTime, midpoint, pauseText, type Coaching } from '../domain/coaching';
import { moveNames, speakerNames, type Conversation } from '../domain/conversationMoves';
import type { Asset } from '../domain/schema';
import { MARKS, WAYS } from '../domain/read';
import { Summary, Button } from './ui';
import { ReplayExchange } from './PracticeReview';
import { ReviewSignal } from './SignalIcons';

type Range = { start_us: number; end_us: number };

function ConversationCoaching({
  talk,
  frames,
  playButton,
}: {
  talk: Conversation;
  frames?: ReportFrames;
  playButton: (range: Range, label: string) => React.ReactNode;
}) {
  return (
    <div className="talk">
      <h2>{talk.headline}</h2>
      <p>{talk.advice}</p>
      <div className="talk-share">
        {(['self', 'other'] as const).map((who) => (
          <span key={who} data-who={who} style={{ flexGrow: Math.max(talk.share[who], 1) }}>
            {who === 'self' ? 'You' : 'They'} said {talk.share[who]}%{who === 'self' && ' of the words'}
          </span>
        ))}
      </div>
      {talk.openings.map((o) => {
        const frame = frames?.get(midpoint(o.range));
        return (
          <article key={o.move + o.range.start_us}>
            <div className="lesson-heading">
              <h3>{moveNames[o.move]}</h3>
              {playButton(o.range, moveNames[o.move])}
            </div>
            {frame && (
              <figure className="exchange-still">
                <img
                  src={frame.jpeg}
                  alt={'Video still at ' + atTime(frame.at)}
                  width={frame.width}
                  height={frame.height}
                />
                <figcaption>Frame at {atTime(frame.at)}</figcaption>
              </figure>
            )}
            {o.lines.map((l, i) => (
              <p key={i}>
                <strong>{speakerNames[l.who]}:</strong> “{l.text}”
              </p>
            ))}
            <p className="talk-why">{o.why}</p>
            <div className="talk-instead">
              <strong>Say this instead</strong>
              <p>{o.instead}</p>
            </div>
          </article>
        );
      })}
      {talk.worked && (
        <article>
          <div className="lesson-heading">
            <h3>What worked</h3>
            {playButton(talk.worked.range, 'what worked')}
          </div>
          <p>{talk.worked.text}</p>
        </article>
      )}
      <article>
        <h3>Your habits</h3>
        <dl>
          {talk.habits.map((h) => (
            <div key={h.name}>
              <dt>{h.name}</dt>
              <dd>
                <strong>{h.value}</strong> {h.tip}
              </dd>
            </div>
          ))}
        </dl>
      </article>
      {talk.next && (
        <article>
          <h3>Open your next conversation like this</h3>
          <p className="talk-next">{talk.next}</p>
        </article>
      )}
    </div>
  );
}

export function CoachingReport({
  report,
  asset,
  multiple,
  frames,
  editor,
}: {
  report: Coaching;
  asset?: Asset;
  multiple: boolean;
  frames?: ReportFrames;
  editor?: React.ReactNode;
}) {
  const [clip, play] = useState<{ range: Range; label: string }>();
  const canPlay = asset?.hash_verified && asset?.replayable && asset?.retention_status === 'retained';
  const playButton = (range: Range, label: string) =>
    canPlay ? (
      <Button
        size="sm"
        variant="outline"
        onClick={() => play({ range, label })}
        aria-label={'Replay ' + label + ' at ' + atTime(range.start_us)}
      >
        <PlayLinear size={16} /> Replay {atTime(range.start_us)}
      </Button>
    ) : (
      <time>{atTime(range.start_us)}</time>
    );
  const talk = report.conversation;
  // General findings can use a single caption. Turn-taking needs speaker labels.
  const needsMarks = !!report.transcript && !talk && report.transcript.speakers !== 'one';
  const words = report.transcript ? (
    <details>
      <Summary>Timed transcript</Summary>
      <p>{report.transcriptLabel}</p>
      <div className="coach-scroll">
        {report.transcript.cues.map((c, i) => (
          <div className="edit-phrase" key={i}>
            {playButton({ start_us: c.start, end_us: c.end }, 'line ' + (i + 1))}
            <p>
              {c.who && <strong>{speakerNames[c.who]}: </strong>}
              {c.text}
            </p>
          </div>
        ))}
      </div>
      {!needsMarks && editor}
    </details>
  ) : (
    editor
  );
  const findings = (
    <>
      <p className="report-intro">{report.opening}</p>
      {report.lessons.map((entry, i) => {
        const frame = entry.frameUs != null && frames?.get(entry.frameUs);
        const replay = playButton(entry.range, entry.title);
        return (
          <article className="word-finding" key={i}>
            {frame && (
              <figure>
                <img
                  src={frame.jpeg}
                  alt={'Video still at ' + atTime(frame.at)}
                  width={frame.width}
                  height={frame.height}
                />
                <figcaption>Frame at {atTime(frame.at)}</figcaption>
                {replay}
              </figure>
            )}
            <div>
              <div className="finding-time">
                <time>
                  {atTime(entry.range.start_us)} – {atTime(entry.range.end_us)}
                </time>
                {entry.subject && <span>{entry.subject}</span>}
                {!frame && canPlay && replay}
              </div>
              <h2>{entry.title}</h2>
              {entry.passage && (
                <blockquote>
                  {entry.who && <strong>{entry.who} </strong>}
                  {entry.passage}
                </blockquote>
              )}
              {entry.listen && <p>{entry.listen}</p>}
              {entry.tryNext && (
                <div className="report-probe">
                  <strong>Ask next</strong>
                  <p>{entry.tryNext}</p>
                </div>
              )}
              {entry.what && <p className="report-detail">{entry.what}</p>}
            </div>
          </article>
        );
      })}
      {report.pauses.length > 0 && (
        <details>
          <Summary>Speech gaps ({report.pauses.length})</Summary>
          <div className="coach-scroll">
            {report.pauses.map((gap) => (
              <div key={gap.start_us} className="lesson-heading">
                <span>
                  {pauseText(gap)}
                  {report.pauseWords?.[gap.start_us] && <small>{report.pauseWords[gap.start_us]}</small>}
                </span>
                {canPlay && playButton(gap, 'pause')}
              </div>
            ))}
          </div>
        </details>
      )}
      {report.timingNote && <p>{report.timingNote}</p>}
    </>
  );
  const lower = (text: string) => text[0].toLowerCase() + text.slice(1);
  const read = report.reads?.length ? (
    <section className="coach coaching-report the-read frost" aria-label="The read">
      <div className="lesson-title">
        <ReviewSignal size={20} />
        The read{multiple && ' · ' + report.filename}
      </div>
      {report.reads!.map((person) => (
        <div key={person.trackId} className="read-person">
          {report.reads!.length > 1 && <p className="finding-time">{person.name}</p>}
          <p className="read-summary">{person.summary}</p>
          <div className="read-brief">
            <h2>In this video</h2>
            {person.brief.map((text) => (
              <p key={text}>{text}</p>
            ))}
            <p className="read-note">{person.limits}</p>
          </div>
          {person.groups.map((g, index) => (
            <div className="read-group" key={g.family} data-fit={g.fit} data-way={g.way}>
              {person.groups[index - 1]?.way !== g.way && (
                <div className="read-way">
                  <h2>{WAYS[g.way].title}</h2>
                  <p>{WAYS[g.way].meaning}</p>
                </div>
              )}
              <h3>
                {g.way === 'other' ? g.title : 'Most likely ' + lower(g.title)}
                {g.moments.length > 1 && <small> · {g.moments.length} moments</small>}
              </h3>
              <p>{g.likely}</p>
              <p className="read-note">Could also be: {lower(g.alternative)}</p>
              <div className="read-ask">
                <strong>If we had asked</strong>
                <p>{g.ask}</p>
              </div>
              {g.moments.map((m) => {
                const frame = frames?.get(m.frameUs);
                const replay = playButton(m.range, g.title);
                return (
                  <article className="read-moment" key={m.range.start_us}>
                    <p className="read-when">
                      <time>
                        {atTime(m.range.start_us)} – {atTime(m.range.end_us)}
                      </time>
                      <span data-confidence={m.confidence}>{m.confidence} confidence</span>
                      {!frame && canPlay && replay}
                    </p>
                    <div className="read-shot">
                      {frame && (
                        <figure>
                          <img src={frame.jpeg} alt={'Video still at ' + atTime(frame.at)} width={frame.width} height={frame.height} />
                          <figcaption>
                            Frame at {atTime(frame.at)}
                            {replay}
                          </figcaption>
                        </figure>
                      )}
                      {m.words && <blockquote>{m.words}</blockquote>}
                    </div>
                    <p className="read-note">Saw: {m.saw.join(', ')}.</p>
                    {m.close && <p className="read-note">Here it could be: {lower(m.alternative)}</p>}
                    <p className="read-note">Based on: {m.basis}</p>
                  </article>
                );
              })}
            </div>
          ))}
          {person.statements.length > 0 && (
            <details className="read-lines">
              <Summary>Line by line ({person.statements.length})</Summary>
              <div className="coach-scroll">
                {person.statements.map((line) => (
                  <div className="edit-phrase" key={line.range.start_us}>
                    {playButton(line.range, 'this line')}
                    <p>
                      <span data-mark={line.mark}>{MARKS[line.mark]}{line.title && ' · ' + line.title}</span>
                      {line.text}
                    </p>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      ))}
    </section>
  ) : null;
  return (
    <>
    {read}
    <section className="coach coaching-report frost" aria-label={reportHeading(report)}>
      <div className="lesson-title">
        <ReviewSignal size={20} />
        {read && reportHeading(report) === 'Coaching report' ? 'What to ask' : reportHeading(report)}{multiple && ' · ' + report.filename}
      </div>
      {!report.transcript && words}
      {findings}
      {talk && <ConversationCoaching talk={talk} playButton={playButton} frames={frames} />}
      {needsMarks && editor}
      {report.transcript && words}
      {!canPlay && <p>Attach the matching original to replay this recording.</p>}
      {clip && asset && (
        <ReplayExchange
          asset={asset}
          startUs={clip.range.start_us}
          endUs={clip.range.end_us}
          label={clip.label}
          close={() => play(undefined)}
        />
      )}
    </section>
    </>
  );
}
