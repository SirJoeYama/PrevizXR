/**
 * Voice input through the browser's Web Speech API (SpeechRecognition). Availability varies: Chrome and Edge on
 * desktop have it (it sends audio to the browser vendor's speech service); other browsers may not. Callers check
 * `speechSupported()` and fall back to typing or preset buttons.
 */

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0: { transcript: string };
}
interface RecognitionEvent {
  readonly resultIndex: number;
  readonly results: ArrayLike<RecognitionResult>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function speechSupported(): boolean {
  return !!ctor();
}

export type SpeechState = 'idle' | 'listening' | 'error';

export interface SpeechHandlers {
  /** Interim and final text; `final` is set once the phrase is complete. */
  onText(text: string, final: boolean): void;
  onState(state: SpeechState, message?: string): void;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access was blocked. Allow it in the browser settings.',
  'service-not-allowed': 'Speech recognition is not allowed here.',
  'no-speech': 'No speech heard. Try again.',
  network: 'Speech recognition needs a network connection.',
  'audio-capture': 'No microphone found.',
};

/** One-phrase voice recognizer: start() listens until a pause, then reports the final text. */
export class SpeechInput {
  private rec: Recognition | null = null;
  private text = '';

  constructor(private readonly handlers: SpeechHandlers) {}

  get listening(): boolean {
    return this.rec !== null;
  }

  start(): void {
    const Ctor = ctor();
    if (!Ctor) {
      this.handlers.onState('error', 'Voice input is not available in this browser.');
      return;
    }
    if (this.rec) return;
    const rec = new Ctor();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = false;
    rec.interimResults = true;
    this.text = '';
    rec.onresult = (e) => {
      let text = '';
      let final = false;
      for (let i = 0; i < e.results.length; i++) {
        text += e.results[i][0].transcript;
        if (e.results[i].isFinal && i === e.results.length - 1) final = true;
      }
      this.text = text.trim();
      this.handlers.onText(this.text, final);
    };
    rec.onerror = (e) => {
      if (e.error === 'aborted') return;
      this.handlers.onState('error', ERRORS[e.error] ?? `Speech recognition failed (${e.error}).`);
    };
    rec.onend = () => {
      this.rec = null;
      this.handlers.onState('idle');
    };
    this.rec = rec;
    try {
      rec.start();
      this.handlers.onState('listening');
    } catch (err) {
      this.rec = null;
      this.handlers.onState('error', (err as Error).message);
    }
  }

  stop(): void {
    this.rec?.stop();
  }

  toggle(): void {
    if (this.rec) this.stop();
    else this.start();
  }
}
