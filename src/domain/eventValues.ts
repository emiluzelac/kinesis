import type { Observation } from './schema';

// Values are shared by manual coding, imported observations and detector matching.
export const eventValues: Record<string, { unit: string; choices: string[] }> = {
  'head_nod:v1': { unit: 'cycles', choices: [] },
  'head_turn:v1': { unit: 'direction', choices: ['toward image-left', 'toward image-right'] },
  'visible_eye_closure:v1': { unit: 'state', choices: ['estimated eyelid closure'] },
  'mouth_opening:v1': { unit: 'state', choices: ['estimated opening'] },
  'hand_raising:v1': { unit: 'side', choices: ['left wrist above shoulder', 'right wrist above shoulder', 'both wrists above shoulders'] },
  'arm_cross_position:v1': { unit: 'state', choices: ['estimated crossed-arm position'] },
  'body_orientation:v1': { unit: 'state', choices: ['angled shoulder axis'] },
};

export function validEventValue(obs: Pick<Observation,'value'|'units'|'event_definition_id'>) {
  const spec = eventValues[obs.event_definition_id];
  if (!spec || spec.unit !== obs.units) return false;
  if (spec.unit === 'cycles') return /^[1-9]\d*$/.test(String(obs.value)) && Number.isSafeInteger(Number(obs.value));
  return typeof obs.value === 'string' && spec.choices.includes(obs.value);
}
