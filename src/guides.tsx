import type { ReactNode } from 'react';
import { GraphLinear, ShieldCheckLinear, VideoFramePlayHorizontalLinear } from '@emiluzelac/icona';
import { ComparisonSignal, FaceSignal, ReviewSignal, VoiceSignal } from './components/SignalIcons';

type Guide = {
  path: string;
  label: string;
  icon: typeof FaceSignal;
  title: string;
  intro: string;
  sections: {
    id: string;
    heading: string;
    body: ReactNode;
    figure?: { title: string; src: string; width: number; height: number; alt: string; caption: string };
    after?: ReactNode;
  }[];
};

// All screenshots use generated recordings in an isolated browser profile.
const movement = {
  title: 'Playback and readings',
  src: '/guide-images/movement.jpg', width: 1747, height: 1347,
  alt: 'Player with face, shoulder, and hand tracking, readings on the right, and the playhead just past 10 seconds.',
  caption: 'At 00:10, the playhead crosses the orange speech bars and purple movement marks.',
};

export const guides: Guide[] = [
  {
    path: '/docs/', label: 'Getting started', icon: VideoFramePlayHorizontalLinear,
    title: 'Review your first video',
    intro: 'Replay part of a conversation, add a note, and check the report against your video.',
    sections: [
      { id: 'import', heading: 'Import a video', body: <>
        <p>Choose a short video you have permission to review. Start with one person speaking clearly, with their face in view for at least 30 seconds.</p>
        <p>If several people are in the video, start with <a href="/docs/track-one-person/">Track one person</a>.</p>
        <ol>
          <li>Open <a href="/new-session/">New session</a>. Keep <strong>Automatic read</strong> on for this walkthrough.</li>
          <li>Turn on <strong>Automatic transcripts</strong> if you want to review the words too.</li>
          <li>Choose <strong>Import video</strong> and select your file. The player opens and analysis begins.</li>
        </ol>
      </>, figure: {
        title: 'New session', src: '/guide-images/import.jpg', width: 2130, height: 1486,
        alt: 'New session with Import video on the left, both switches on, and a sample speaker on the right.',
        caption: 'The tracking preview shows a sample video before you import your own.',
      } },
      { id: 'review', heading: 'Replay a moment', body: <>
        <p>Think of a moment you want to check, such as a pause after a question. Drag the playhead on the timeline below the video to a few seconds before it. Press <strong>Play</strong>.</p>
      </>, figure: movement, after: <p>Pause and choose <strong>Add note</strong> to record what you noticed. For example, “I asked a second question before Sam answered the first.”</p> },
      { id: 'report', heading: 'Check the report', body: <>
        <p>When analysis finishes, choose <strong>View report</strong> above the video. Select <strong>Replay</strong> next to a quote or <strong>View moment</strong> next to a movement to hear the surrounding conversation.</p>
        <p>If a quote looks wrong, <a href="/docs/reports/#words">correct the transcript</a> before sharing the report. To return later, open Kinesis in the same browser profile. Keep the original video.</p>
      </> },
      { id: 'formats', heading: 'If a recording won’t open', body: <>
        <p>Check that the file is MP4, MOV, or WebM and no larger than 512 MiB. If your browser can’t play it, try saving a copy as MP4 with H.264 video and AAC audio.</p>
        <details className="limits">
          <summary>How much video can Kinesis track?</summary>
          <p>Full movement tracking covers up to 30 minutes or 54,000 frames, whichever comes first. At 60 frames per second, that’s 15 minutes.</p>
          <p>For a longer video, go to the part you want to review. If <strong>Track from here</strong> is available, use it to save and analyze a separate clip of up to 30 seconds.</p>
        </details>
      </> },
    ],
  },
  {
    path: '/docs/track-one-person/', label: 'Track one person', icon: FaceSignal,
    title: 'Track one person',
    intro: 'Choose whose movement to include when several people share the screen. The audio and transcript still cover the whole recording.',
    sections: [
      { id: 'select', heading: 'Choose a face', body: <>
        <ol>
          <li>For a new video, turn off <strong>Automatic read</strong> in <a href="/new-session/">New session</a> before importing. For a saved video, open it in <a href="/workspace/">Workspace</a>.</li>
          <li>Choose <strong>Track one person</strong>, or <strong>Change person</strong> if someone is already selected.</li>
          <li>Select the face you want in the opening frame. Look for the check mark.</li>
          <li>Choose <strong>Analyze selection</strong>. Open the new report and look for <strong>Selected person only</strong>.</li>
        </ol>
      </>, figure: {
        title: 'Speaker selection', src: '/guide-images/speakers.jpg', width: 1704, height: 1372,
        alt: 'Two faces in the picker. The speaker on the right has a mint outline and a check mark.',
        caption: 'The check mark on the right shows which speaker Kinesis will follow.',
      }, after: <p><strong>Run again</strong> keeps the current selection. To return to a group review, choose <strong>Change person</strong> and then <strong>Track everyone</strong>. Earlier reviews stay in the version list.</p> },
      { id: 'automatic', heading: 'How automatic selection works', body: <>
        <p>With <strong>Automatic read</strong> on, Kinesis checks the first frame. If it detects one fully visible face at least a quarter of the frame height and no other faces, it follows that person. Otherwise, it starts in group mode. You can change the selection afterward.</p>
      </> },
      { id: 'lost', heading: 'If tracking stops', body: <>
        <p>Kinesis follows a face by position and size. A detected cut, two competing matches, or a gap longer than two seconds ends the selection. A shorter gap can split one person’s review into separate stretches.</p>
        <p>If someone steps in front of the speaker, check the replay. Two people in the same position can look alike to the tracker. If the speaker appears later, use a clip that opens on a clear view of their face.</p>
      </> },
    ],
  },
  {
    path: '/docs/movement-and-voice/', label: 'Movement and voice', icon: VoiceSignal,
    title: 'Read movement and voice',
    intro: 'Use the timeline to check what changed and when. A head turn, a pause, or a raised hand can mean different things in different conversations.',
    sections: [
      { id: 'timeline', heading: 'Read the timeline', body: <>
        <p>Orange marks likely speech, gray marks other audio, and purple shows movement. Drag the playhead to line up the picture with the sound. A speech marker can come from anyone on the soundtrack.</p>
        <p>Use the buttons above the video to show or hide the face, body, or hands. This only changes the display. Your saved analysis stays the same.</p>
      </>, figure: movement },
      { id: 'gaps', heading: 'When points disappear', body: <>
        <p>A face can stay visible while Kinesis loses the shoulders or hands. In a close-up, the tracker may reject a pose that could belong to someone behind the speaker.</p>
        <dl>
          <dt>Shoulders • Not tracked</dt><dd>No pair of shoulder points passed the tracking checks.</dd>
          <dt>Shoulders • Unclear</dt><dd>A pair was detected, but the angle was unreliable.</dd>
          <dt>Hands • None tracked</dt><dd>No hand landmarks passed the checks. The speaker may still have moved.</dd>
        </dl>
      </> },
      { id: 'coverage', heading: 'Check measurement time', body: <>
        <p>Open <strong>All measurements and movement</strong> in Session review. The bars show how long each area could be measured. For specific gaps, open <strong>Review details</strong>, choose <strong>Coverage</strong>, and inspect a gap.</p>
      </>, figure: {
        title: 'Tracking coverage', src: '/guide-images/coverage.jpg', width: 1384, height: 722,
        alt: 'Separate coverage bars for the face, shoulders, hands, and wrists in a 36-second track.',
        caption: 'Both hands can be visible at once. Each second still counts only once in the Hands bar.',
      }, after: <p>Older reports can show wrist time alone. Rerun analysis to add separate hand coverage. Kinesis is research software. These measurements cannot establish someone’s intent, emotion, or truthfulness.</p> },
    ],
  },
  {
    path: '/docs/reports/', label: 'Reports and transcripts', icon: ReviewSignal,
    title: 'Check a coaching report',
    intro: 'Start with a passage you recognize. Check the words, who said them, and what happened next before choosing a follow-up question.',
    sections: [
      { id: 'replay', heading: 'Replay a passage', body: <>
        <p>Open <a href="/session-review/">Session review</a> and select the recording and version. Choose <strong>Replay</strong> beside a quote or <strong>View moment</strong> beside a movement. Listen to the whole exchange before interpreting the change.</p>
      </>, figure: {
        title: 'Transcript and replay', src: '/guide-images/report.jpg', width: 2018, height: 1460,
        alt: 'Transcript and measurements with a quote about a release schedule, a replay button, and Check words and speakers.',
        caption: 'The Replay button below the still jumps to the start of the quote.',
      } },
      { id: 'words', heading: 'Correct words and speakers', body: <>
        <p>Automatic transcripts cover eligible English recordings up to 15 minutes with detected speech. The first use downloads model files. If you attached a private practice plan, automatic transcription is skipped.</p>
        <ol>
          <li>Open <strong>Check words and speakers</strong>. Verify names, dates, negatives, and the final sentence against the audio.</li>
          <li>For one voice, choose <strong>Only one person talks</strong>. For a conversation, split a line where the voice changes and mark your lines. Kinesis cannot match a voice to a face.</li>
          <li>Choose <strong>Show my coaching</strong> to save the changes in a new version. Reopen <strong>Timed transcript</strong> to review the full text.</li>
        </ol>
      </> },
      { id: 'share', heading: 'Save a copy', body: <>
        <p><strong>Copy local link</strong> gives you a link that works in the same browser profile. To share a report with someone else, choose <strong>Download PDF</strong>. For a text-only PDF, clear <strong>Include video stills in PDF</strong> first. Check the transcript and notes for identifying details before sharing.</p>
      </>, figure: {
        title: 'PDF export', src: '/guide-images/pdf.jpg', width: 2122, height: 718,
        alt: 'Session review with Include video stills in PDF unchecked next to Download PDF.',
        caption: 'With the box cleared, the PDF leaves out video stills.',
      }, after: <p>For HTML, open <strong>Advanced tools and backups</strong>. To move a session to a new device, <a href="/docs/privacy/">back up the workspace</a> and keep the original recordings.</p> },
    ],
  },
  {
    path: '/docs/practice/', label: 'Private practice', icon: GraphLinear,
    title: 'Practice a conversation',
    intro: 'Pick one thing to try in your next conversation. For example, ask a question and leave the other person enough time to answer.',
    sections: [
      { id: 'goal', heading: 'Set a private goal', body: <>
        <p>In <a href="/new-session/">New session</a>, choose <strong>Add a private goal (optional)</strong>. For an existing recording, choose <strong>Show tools</strong> below the player, then <strong>Edit plan</strong>.</p>
        <p>Choose a goal, set a pause target, and write down a question to practice. Enter zero to turn off pause comparisons. Select <strong>Save plan</strong>. A new plan stays in this tab until you add a recording.</p>
      </>, figure: {
        title: 'Private practice plan', src: '/guide-images/plan.jpg', width: 1644, height: 1566,
        alt: 'Private practice plan with Give people time to answer selected, a four-second pause target, and a question about Friday’s deadline.',
        caption: 'The speaker plans to wait four seconds after asking about Friday’s deadline.',
      } },
      { id: 'turn', heading: 'Review one exchange', body: <>
        <ol>
          <li>In the player tools, open <strong>Review a pause</strong> and choose <strong>Review turn</strong>. You can also pause at the end of your question and choose <strong>Mark turn</strong>.</li>
          <li>Check the time and the speaker. Add the wording if useful, then choose <strong>Save turn</strong> and <strong>Review my notes</strong>.</li>
          <li>In Session review, choose <strong>Replay with context</strong>. Listen for who spoke next. Choose <strong>Unsure</strong> if you can’t tell.</li>
        </ol>
      </> },
      { id: 'again', heading: 'Try it again', body: <>
        <p>If you asked a question and started talking a second later, try the same question again with a longer pause. Listen for whether the other speaker had time to reply.</p>
        <p>Choose <strong>Save practice version</strong> to keep this review. <strong>Practice again</strong> carries the exercise goal, pause target, and delivery goal into a new plan. Keep a separate copy of anything you need from a private plan. Workspace backups omit it.</p>
      </> },
    ],
  },
  {
    path: '/docs/compare/', label: 'Compare recordings', icon: ComparisonSignal,
    title: 'Compare two recordings',
    intro: 'Watch two takes side by side, or line up two camera angles of the same conversation using a moment you can see or hear in both.',
    sections: [
      { id: 'recordings', heading: 'Choose two recordings', body: <>
        <p>Import both videos into the same browser profile. Open <a href="/comparison/">Comparison</a>, then choose <strong>Recording A</strong> and <strong>Recording B</strong>. You can play each one independently.</p>
      </>, figure: {
        title: 'Side-by-side playback', src: '/guide-images/compare.jpg', width: 2110, height: 1212,
        alt: 'Two sample videos side by side, with controls to hear A, B, or neither, and a shared timeline.',
        caption: 'Audio A is selected, so only the recording on the left will play sound when the videos run together.',
      } },
      { id: 'sync', heading: 'Line up camera angles', body: <>
        <ol>
          <li>Find the same event in both videos, such as a door closing. Write down its time on each recording.</li>
          <li>Under <strong>Link two recordings</strong>, check the order of the two sources. For two views of the same conversation, choose <strong>Same event view (multi-camera)</strong>.</li>
          <li>Enter the time in B minus the time in A as the offset in seconds. If the door closes at 8 seconds in A and 10 seconds in B, enter <strong>2</strong>. If the times match, enter <strong>0</strong>.</li>
          <li>Choose <strong>Save link</strong>, then <strong>Play together</strong>. Use the 100 ms controls for small adjustments.</li>
        </ol>
        <p>If the recordings drift apart, use <strong>Estimate drift with two matching moments</strong> with an event near each end. Leave the offset unknown if you can’t find a shared moment.</p>
      </> },
      { id: 'counts', heading: 'If counts are unavailable', body: <>
        <p>Open <strong>Requirements and missing information</strong> to see what is missing for the selected person and movement. You can still compare the videos visually. Two camera angles of the same gesture are one event.</p>
      </> },
    ],
  },
  {
    path: '/docs/privacy/', label: 'Privacy and backups', icon: ShieldCheckLinear,
    title: 'Keep your recordings safe',
    intro: 'Your sessions belong to this browser profile and site address. Keep your original videos and a separate workspace backup before switching devices or clearing site data.',
    sections: [
      { id: 'backup', heading: 'Back up a workspace', body: <>
        <p>Open <a href="/session-review/">Session review</a>. Expand <strong>Advanced tools and backups</strong> and choose <strong>Back up workspace</strong>. Store that file somewhere only the intended people can access.</p>
      </>, figure: {
        title: 'Workspace backup', src: '/guide-images/backup.jpg', width: 2018, height: 370,
        alt: 'Advanced tools and backups expanded, with Import backup, Back up workspace, and individual report exports.',
        caption: 'Back up workspace saves report history. HTML exports a single report.',
      }, after: <p>A backup can contain names, notes, and transcripts. It leaves out original media and private practice plans. Save your originals separately, including recordings made in Live camera.</p> },
      { id: 'restore', heading: 'Move to another browser', body: <>
        <ol>
          <li>Back up any existing work in the destination profile. Restoring a backup replaces the current workspace.</li>
          <li>In an empty workspace, choose <strong>Restore backup</strong>. You can also choose <strong>Import backup</strong> under Advanced tools and backups.</li>
          <li>Review the replacement preview before confirming. Reattach each matching original in <strong>Review details</strong> and check that it plays. A re-encoded copy may no longer match.</li>
        </ol>
        <p>If a saved session seems to be missing, check the browser, profile, and exact site address you used to create it. A copied local link cannot transfer your files.</p>
      </> },
      { id: 'processing', heading: 'What leaves the device', body: <>
        <p>Kinesis downloads analysis models and processes your video and audio locally by default. An optional external facial analysis service can receive face images during eligible manual analysis only after separate setup and explicit authorization.</p>
        <p>Other people using this browser profile may see your saved work. Removing a stored video leaves the original file on disk and can leave reports, notes, and transcripts in the browser. Review saved records separately before handing over a device.</p>
      </> },
    ],
  },
];
