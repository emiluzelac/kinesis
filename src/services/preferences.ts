const AUTO_TRACK = 'observable-auto-track';
const AUTO_WORDS = 'observable-auto-words';
const EVERY_FRAME = 'observable-every-frame';

// Storage can be blocked by the browser. The app then uses the default for this visit.
export function readAutoTrack(): boolean {
  try {
    const value = localStorage.getItem(AUTO_TRACK);
    return value === null || value === 'on';
  } catch {
    return false;
  }
}

export function saveAutoTrack(on: boolean): void {
  try {
    localStorage.setItem(AUTO_TRACK, on ? 'on' : 'off');
  } catch {
    /* ignore storage restrictions */
  }
}

// Models come from this site. Preserve an explicit opt-out, including on older installs.
export function readAutoWords(): boolean {
  try {
    const value = localStorage.getItem(AUTO_WORDS);
    return value === null || value === 'on';
  } catch {
    return false;
  }
}

export function saveAutoWords(on: boolean): void {
  try {
    localStorage.setItem(AUTO_WORDS, on ? 'on' : 'off');
  } catch {
    /* ignore storage restrictions */
  }
}

// Long recordings are analyzed at a reduced frame rate unless the person asks for every frame.
export function readEveryFrame(): boolean {
  try {
    return localStorage.getItem(EVERY_FRAME) === 'on';
  } catch {
    return false;
  }
}

export function saveEveryFrame(on: boolean): void {
  try {
    localStorage.setItem(EVERY_FRAME, on ? 'on' : 'off');
  } catch {
    /* ignore storage restrictions */
  }
}

export function clearPreferences(): void {
  try {
    localStorage.removeItem(EVERY_FRAME);
    localStorage.removeItem(AUTO_TRACK);
    localStorage.removeItem(AUTO_WORDS);
  } catch {
    /* ignore storage restrictions */
  }
}
