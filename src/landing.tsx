import { AddLinear, ArrowDownLinear, ArrowRightLinear, ArrowRightUpLinear, ShieldCheckLinear } from '@emiluzelac/icona';
import { TrackingStill } from './components/TrackingStill';
import { SiteCredit } from './components/SiteCredit';
import { initialLayers } from './components/trackingInk';
import interview from './components/interview.json';
import { buttonVariants } from './components/ui';
import { WAYS } from './domain/read';
import { MAX_SOURCE_BYTES, MiB } from './services/mediaLimits';

const workspace = '/workspace/';
const layers = { ...initialLayers, frame: false };
// One composed moment, worded the way the read words it. The person is an illustration.
const sample = {
  at: '0:42',
  range: '00:42 – 00:46',
  words: '“We can ship on Friday if the budget is approved.”',
  saw: 'brows lifted, head moved more, voice got louder',
  ask: 'It sounds like this point is important to you.',
};

function Wordmark() {
  return (
    <a className="wordmark" href="#top" aria-label="Kinesis, back to top">
      <img src="/kinesis-logo.svg" width="172" height="37" alt="Kinesis" />
    </a>
  );
}

function Cover() {
  return (
    <section className="cover" aria-labelledby="headline">
      <div className="cover-photo">
        <TrackingStill
          src="/assets/interview-still.webp"
          alt="A speaker gestures during a studio interview, with the points Kinesis follows drawn over the face, body and hands."
          width={1672}
          height={941}
          landmarks={interview}
          layers={layers}
        />
      </div>
      <div className="cover-copy">
        <h1 id="headline">
          See more in
          <br />
          every frame.
        </h1>
        <p>Kinesis shows when a speaker’s expression, gestures, or voice change. Replay the moment and see what to ask next.</p>
        <a className={buttonVariants({ size: 'lg' }) + ' cover-action'} href={workspace}>
          Analyze a video <ArrowRightLinear size={21} />
        </a>
      </div>
      <div className="cover-tools">
        <a className="explore" href="#how-it-works">
          <ArrowDownLinear size={19} /> How it works
        </a>
        <aside className="cover-read" aria-label="Sample read">
          <p>Sample read at {sample.at}</p>
          <strong>Lifted, most likely deliberate emphasis</strong>
          <p className="cover-read-saw">Saw: {sample.saw}.</p>
          <p className="cover-read-ask">If we had asked: “{sample.ask}”</p>
        </aside>
      </div>
    </section>
  );
}

const steps = [
  [
    'Start with a video of someone talking',
    'Import a recording or record one here. About thirty seconds of clear face video is enough to begin, and it is analyzed on your device.',
  ],
  [
    'Get the read',
    'Kinesis learns how this person normally looks and sounds. Then it shows each moment they held back or lifted, what we saw and what it most likely means.',
  ],
  [
    'Test it',
    'Every reading comes with what we would have asked. Replay the moment, check it against the words and decide for yourself.',
  ],
];

function SampleRead() {
  return (
    <section className="sample" id="sample-read" aria-labelledby="sample-title">
      <div>
        <h2 id="sample-title">What a read looks like</h2>
        <p>A sample, written the way Kinesis writes every read. The same read is in the app and in the PDF you can download.</p>
      </div>
      <article className="sample-read">
        <p className="sample-summary">
          Delivery stayed close to their normal for about 96% of the time. In one moment the delivery rose to
          back what was being said.
        </p>
        <h3>In this video</h3>
        <p>
          In this video we watched one person for about 2 minutes of clear face video and listened to 81 seconds of
          them speaking. Most of the time, this person keeps a steady gaze, smiles now and then and blinks about 14
          times a minute. That is their normal here, and everything below is measured against it.
        </p>
        <p>
          At {sample.at}, around the words {sample.words.replace('.”', '”')}: their brows lifted, head moved more,
          and voice got louder. We read that as a lift in their delivery, most likely deliberate emphasis on a point
          they want to land.
        </p>
        <div className="sample-way">
          <h3>{WAYS.lifted.title}</h3>
          <p>{WAYS.lifted.meaning}</p>
          <h4>Most likely deliberate emphasis</h4>
          <p>They want this to land. It is deliberate emphasis more than a change in how they feel.</p>
          <p className="sample-note">Could also be: rehearsed delivery uses the same emphasis.</p>
          <div className="sample-ask">
            <strong>If we had asked</strong>
            <p>{sample.ask}</p>
          </div>
          <p className="sample-when">
            <time>{sample.range}</time>
            <span>Moderate confidence</span>
          </p>
          <div className="sample-shot">
            <img src="/assets/interview-still.webp" alt="Video still at 00:44" width={1672} height={941} loading="lazy" />
            <blockquote>{sample.words}</blockquote>
          </div>
          <p className="sample-note">Saw: {sample.saw}.</p>
          <p className="sample-note">Based on: 3 changes across face, head and voice.</p>
        </div>
      </article>
    </section>
  );
}

const can = [
  'Where someone’s face, eyes, head, body or voice moved away from their own normal.',
  'Whether they held back or lifted in that moment.',
  'What it most likely means, what else it could be and how sure we are.',
  'What to ask to find out.',
];
const cannot = [
  'Whether a statement is true or false. Nothing on video shows that.',
  'Anything about a person it has seen for less than about thirty seconds of clear face video.',
  'The exact kind of change every time. In our checks on marked clips, the direction was right about three times in four and the exact kind about one time in three. Treat the kind as a lead to test.',
];

const questions = [
  [
    'What can I import?',
    `Use an MP4, MOV, or WebM file up to ${MAX_SOURCE_BYTES / MiB} MiB. Playback and automatic tracking depend on the codecs your browser supports.`,
  ],
  [
    'What does Kinesis read?',
    'Kinesis follows the face, eyes, head, body and voice through the recording and learns how this person normally looks and sounds. The read shows each moment they moved away from that normal, what we saw, what it most likely means and what to ask. For English recordings up to 15 minutes it also transcribes the speech, so each moment comes with the words being said.',
  ],
  [
    'Can I follow one person in a group video?',
    'Yes. Choose Track one person, select a face in the opening frame, and choose Analyze selection. Visual tracking follows that person while the audio and transcript cover everyone. A cut or a long gap can end tracking.',
  ],
  [
    'Can it tell if someone is lying?',
    'No. Nothing you can see or hear on video shows that a statement is false. A read shows where the delivery changed, which is where a question is worth asking. The same change can come from discomfort, concentration or tiredness, so every reading says what else it could be.',
  ],
  [
    'How do I save my work?',
    'Kinesis saves sessions in this browser. Copy a local link or download a PDF from Session review. To move your work to another device, export a backup and keep the original videos separately.',
  ],
  [
    'Can I compare two recordings?',
    'Yes. Open Comparison to play two recordings side by side. Set a time offset to synchronize different camera angles of the same event.',
  ],
];

export function LandingPage() {
  return (
    <div className="landing" id="top">
      <header className="cover-header">
        <Wordmark />
        <nav aria-label="Page sections">
          <a href="#how-it-works">How it works</a>
          <a href="#sample-read">Sample read</a>
          <a href="#privacy">Privacy</a>
          <a href="#questions">FAQ</a>
          <a href="/docs/">Docs</a>
        </nav>
        <a className="workspace-link" href={workspace}>
          Open workspace <ArrowRightUpLinear size={18} />
        </a>
      </header>
      <main>
        <Cover />
        <section className="steps" id="how-it-works" aria-labelledby="steps-title">
          <h2 id="steps-title">How it works</h2>
          <ol>
            {steps.map(([title, text]) => (
              <li key={title}>
                <strong>{title}</strong>
                <p>{text}</p>
              </li>
            ))}
          </ol>
        </section>
        <SampleRead />
        <section className="limits" aria-labelledby="limits-title">
          <h2 id="limits-title">What a read can and can’t tell you</h2>
          <div>
            <div>
              <h3>It can show</h3>
              <ul>
                {can.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>It can’t show</h3>
              <ul>
                {cannot.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>
        <section className="privacy" id="privacy" aria-labelledby="privacy-title">
          <h2 id="privacy-title">
            <ShieldCheckLinear size={36} />
            Private by default
          </h2>
          <p>
            Kinesis processes your video and audio on this device. You can start without an account.
            Sending face images to an external analysis service requires a separate setup and your explicit
            permission.
          </p>
        </section>
        <section className="questions" id="questions" aria-labelledby="questions-title">
          <h2 id="questions-title">Common questions</h2>
          <div>
            {questions.map(([question, answer]) => (
              <details key={question}>
                <summary>
                  {question}
                  <AddLinear size={22} />
                </summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>
      <footer className="landing-footer">
        <div className="footer-brand">
          <Wordmark />
          <SiteCredit />
        </div>
        <nav aria-label="Resources">
          <a href="/docs/">Docs</a>
          <a href="https://github.com/emiluzelac/kinesis">Source</a>
          <a href="https://github.com/emiluzelac/icona">Icons by Icona</a>
        </nav>
        <a className={buttonVariants()} href={workspace}>
          Open workspace <ArrowRightUpLinear size={18} />
        </a>
      </footer>
    </div>
  );
}
