// Browser-only speech recognition. Never use the default recognition service:
// an older implementation may route speech to a remote service.
export const DICTATION_LANGUAGES = ['es-VE', 'es-MX', 'es-ES'] as const;
export const MAX_DICTATION_LENGTH = 4000;
export const NO_LOCAL_DICTATION = 'El dictado local en español no está disponible en este navegador. Puedes escribir el borrador manualmente.';

type SpeechResult = { isFinal: boolean; 0?: { transcript?: string } };
type SpeechEvent = { resultIndex: number; results: ArrayLike<SpeechResult> };
type SpeechError = { error?: string };

export interface LocalSpeechRecognition {
  processLocally: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: SpeechError) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface LocalSpeechConstructor {
  new(): LocalSpeechRecognition;
  available?: (options: { langs: string[]; processLocally: true }) => Promise<string>;
}

export interface LocalSpeechHost {
  isSecureContext?: boolean;
  SpeechRecognition?: LocalSpeechConstructor;
}

export type DictationState = {
  phase: 'idle' | 'checking' | 'listening' | 'stopping';
  draft: string;
  notice: string;
};

export const EMPTY_DICTATION_STATE: DictationState = { phase: 'idle', draft: '', notice: '' };
export const isDictationBusy = (state: DictationState) => state.phase !== 'idle';

async function getLocalRecognizer(host?: LocalSpeechHost): Promise<LocalSpeechRecognition | null> {
  const Speech = host?.SpeechRecognition;
  if (!host?.isSecureContext || typeof Speech !== 'function' || typeof Speech.available !== 'function') return null;

  // Assigning to an unknown property would silently create it in older browsers.
  // Require the browser to expose the control first, then verify the assignment.
  const recognition = new Speech();
  if (!('processLocally' in recognition) || typeof recognition.processLocally !== 'boolean') return null;
  recognition.processLocally = true;
  if (recognition.processLocally !== true) return null;

  for (const lang of DICTATION_LANGUAGES) {
    const availability = await Speech.available({ langs: [lang], processLocally: true });
    if (availability !== 'available') continue; // Never download a pack or fall back to cloud recognition.
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    return recognition;
  }
  return null;
}

// Keep listening tied to one explicit field at a time within the current tab.
let dictationMicrophoneOwner: symbol | undefined;

export function createLocalClinicalDictation(
  host: LocalSpeechHost | undefined,
  onState: (state: DictationState) => void,
  maxLength = MAX_DICTATION_LENGTH,
) {
  const owner = Symbol('clinical-dictation');
  let state: DictationState = { ...EMPTY_DICTATION_STATE };
  let disposed = false;
  let generation = 0;
  let current: LocalSpeechRecognition | null = null;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const limit = Number.isFinite(maxLength) ? Math.min(Math.max(1, Math.trunc(maxLength)), MAX_DICTATION_LENGTH) : MAX_DICTATION_LENGTH;

  function update(next: Partial<DictationState>) {
    if (disposed) return;
    state = { ...state, ...next };
    onState(state);
  }

  function closeRecognizer(abort: boolean) {
    generation++;
    if (dictationMicrophoneOwner === owner) dictationMicrophoneOwner = undefined;
    if (stopTimer !== undefined) {
      clearTimeout(stopTimer);
      stopTimer = undefined;
    }
    const recognition = current;
    current = null;
    if (recognition) {
      recognition.onresult = recognition.onerror = recognition.onend = null;
      if (abort) {
        try { recognition.abort(); } catch { /* The browser may already have ended it. */ }
      }
    }
  }

  function stop() {
    if (state.phase === 'checking') {
      closeRecognizer(true);
      update({ phase: 'idle', notice: 'Dictado cancelado.' });
      return;
    }
    if (state.phase !== 'listening' || !current) return;
    const recognition = current;
    update({ phase: 'stopping', notice: 'Finalizando el dictado…' });
    try {
      recognition.stop();
    } catch {
      closeRecognizer(true);
      update({ phase: 'idle', notice: 'Se conservaron las palabras que ya aparecían en el borrador.' });
      return;
    }
    if (current === recognition) {
      stopTimer = setTimeout(() => {
        if (current !== recognition) return;
        closeRecognizer(true);
        update({ phase: 'idle', notice: 'Se conservaron las palabras que ya aparecían en el borrador.' });
      }, 1500);
    }
  }

  async function start() {
    if (disposed || isDictationBusy(state) || state.draft.length >= limit) return;
    if (dictationMicrophoneOwner !== undefined && dictationMicrophoneOwner !== owner) {
      update({ phase: 'idle', notice: 'Detén el dictado del otro campo antes de iniciar este.' });
      return;
    }
    dictationMicrophoneOwner = owner;
    const attempt = ++generation;
    update({ phase: 'checking', notice: 'Comprobando dictado local en español…' });
    let recognition: LocalSpeechRecognition | null = null;
    try {
      recognition = await getLocalRecognizer(host);
    } catch { /* Not allowed, unsupported, or unable to verify. No remote fallback. */ }
    if (disposed || generation !== attempt) return;
    if (!recognition || recognition.processLocally !== true) {
      closeRecognizer(true);
      update({ phase: 'idle', notice: NO_LOCAL_DICTATION });
      return;
    }

    const initialDraft = state.draft;
    const finalByIndex = new Map<number, string>();
    current = recognition;
    const active = () => !disposed && generation === attempt && recognition === current;
    recognition.onresult = event => {
      if (!active()) return;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result?.isFinal ? result[0]?.transcript?.trim() : undefined;
        if (text) finalByIndex.set(i, text);
      }
      const recognized = [...finalByIndex.entries()].sort(([a], [b]) => a - b)
        .map(([, text]) => text).join(' ');
      if (!recognized) return;
      const draft = [initialDraft.trimEnd(), recognized].filter(Boolean).join(' ').slice(0, limit);
      update({ draft });
      if (draft.length >= limit) stop();
    };
    recognition.onerror = event => {
      if (!active()) return;
      closeRecognizer(true);
      update({
        phase: 'idle',
        notice: event.error === 'not-allowed' || event.error === 'audio-capture'
          ? 'No se pudo acceder al micrófono. Puedes escribir el borrador manualmente.'
          : 'El dictado local se interrumpió. Puedes corregir el borrador o escribirlo manualmente.',
      });
    };
    recognition.onend = () => {
      if (!active()) return;
      closeRecognizer(false);
      update({
        phase: 'idle',
        notice: 'Dictado detenido. Revisa el texto antes de incorporarlo.',
      });
    };
    try {
      update({ phase: 'listening', notice: 'Micrófono activo. Dicta solo la nota que quieres incorporar.' });
      if (!active() || recognition.processLocally !== true) throw new Error('Dictado local no confirmado');
      recognition.start();
    } catch {
      closeRecognizer(true);
      update({ phase: 'idle', notice: NO_LOCAL_DICTATION });
    }
  }

  return {
    start,
    stop,
    edit(draft: string) {
      if (!disposed && !isDictationBusy(state)) update({ draft: draft.slice(0, limit) });
    },
    discard() {
      if (disposed) return;
      closeRecognizer(true);
      update({ ...EMPTY_DICTATION_STATE });
    },
    apply(): string | null {
      if (disposed || isDictationBusy(state)) return null;
      const draft = state.draft.trim();
      if (!draft) return null;
      update({ ...EMPTY_DICTATION_STATE });
      return draft;
    },
    destroy() {
      disposed = true;
      closeRecognizer(true);
      state = { ...EMPTY_DICTATION_STATE };
    },
  };
}
