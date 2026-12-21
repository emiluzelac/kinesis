// The studies describe groups and tasks. They supply context, never labels for a person.
export const studies = {
  listening: {
    name: 'Hömke et al. (2018)',
    topic: 'Visual feedback during conversation',
    doi: '10.1371/journal.pone.0208030',
  },
  gesture: {
    name: 'Ter Bekke et al. (2024)',
    topic: 'When gestures occur relative to speech',
    doi: '10.1111/cogs.13407',
  },
  turn: {
    name: 'Stivers et al. (2009)',
    topic: 'Timing between speakers across languages',
    doi: '10.1073/pnas.0903616106',
  },
  sound: {
    name: 'Goupil et al. (2021)',
    topic: 'How voice changes shape listener impressions',
    doi: '10.1038/s41467-020-20649-4',
  },
  face: {
    name: 'Barrett et al. (2019)',
    topic: 'Limits of reading emotions from facial movement',
    doi: '10.1177/1529100619832930',
  },
  body: {
    name: 'Hall et al. (2019)',
    topic: 'How context shapes nonverbal communication',
    doi: '10.1146/annurev-psych-010418-103145',
  },
  honesty: {
    name: 'Vrij et al. (2019)',
    topic: 'Why behavior is unreliable evidence of deception',
    doi: '10.1146/annurev-psych-010418-103135',
  },
} as const;

export interface Context {
  meaning: string;
  check: string;
  study: keyof typeof studies;
}
const head: Context = {
  meaning:
    'A head turn changes which way the face points. The eyes can move independently, so the camera cannot tell who the person was looking at.',
  check: 'Did someone else start talking, or did the camera angle change?',
  study: 'body',
};
export const movementContext: Record<string, Context> = {
  'head_turn:v1': head,
  'head_nod:v1': {
    meaning:
      'A nod is a change in head angle followed by a return. A nod alone cannot establish agreement.',
    check: 'Does the lowest point of the nod line up with a stressed syllable?',
    study: 'listening',
  },
  'hand_raising:v1': {
    meaning:
      'The wrist was above shoulder level for part of the recording. The wrist height alone cannot tell us why the hand moved.',
    check: 'Watch where the hand moves next and listen for a matching word or change of speaker.',
    study: 'gesture',
  },
  'mouth_opening:v1': {
    meaning:
      'Kinesis estimates jaw position. It cannot identify who spoke from this measurement.',
    check: 'Do several lip movements line up with the words you hear?',
    study: 'face',
  },
  'visible_eye_closure:v1': {
    meaning:
      'The tracker uses points around both eyes. This measurement cannot tell us how someone feels.',
    check: 'Check for a blink, a change of camera angle or a moment when the eyes were obscured.',
    study: 'listening',
  },
  'arm_cross_position:v1': {
    meaning:
      'Crossed arms describe a position. Comfort, the chair and available space can all affect it. This pose cannot establish defensiveness.',
    check: 'Compare the arm position before and after the topic changed.',
    study: 'body',
  },
  'body_orientation:v1': {
    meaning:
      'An angled shoulder line describes posture. Sitting at an angle or tilting the camera can both produce it, even if the person stays still.',
    check: 'Compare the shoulders with the seat and a fixed edge in the background.',
    study: 'body',
  },
};
export const contexts = {
  position: {
    meaning:
      'The angle shows which way the face points relative to the camera. Within 10° of center counts as roughly forward. Eyes move independently, so this cannot establish eye contact.',
    check: 'Compare the frames on either side to see whether the person moved or held this position.',
    study: 'body',
  },
  pause: {
    meaning:
      'A gap marks time between two stretches of detected speech. Other sounds can continue during that time.',
    check:
      'Listen for the same voice on both sides of the gap. Did the break separate two ideas or split words that belong together?',
    study: 'turn',
  },
  pitch: {
    meaning:
      'Pitch describes how high or low a voice sounds. The measurement covers every voice in the recording.',
    check: 'Which syllable sounds highest? Does the phrase continue after the pitch changes?',
    study: 'sound',
  },
  level: {
    meaning:
      'The level includes background sound and depends on the microphone. It cannot tell us how loudly one person spoke.',
    check: 'Did one word stand out, or did background sounds change volume too?',
    study: 'sound',
  },
} satisfies Record<string, Context>;
