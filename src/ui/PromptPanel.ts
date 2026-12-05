import { summarize, type PromptOutcome, type PromptRunner } from '../prompt/PromptRunner';
import { SpeechInput, speechSupported } from '../prompt/speech';
import { announce } from './announce';
import { el, section } from './dom';

/** Example commands the offline parser understands, grouped for the chips. */
export const PROMPT_EXAMPLES: Array<{ label: string; items: string[] }> = [
  { label: 'Sets', items: ['Build a street scene', 'Build a living room', 'Build an office', 'Build a park', 'Add two chairs and a table in the background', 'Add a car on the left facing the camera'] },
  {
    label: 'Characters',
    items: ['Add a woman named Maya on the left', 'Add a man named Leo next to the car', 'Maya walks to the bench', 'Leo runs to the right 6 meters', 'Maya enters from the left', 'Leo sits on the couch', 'Maya walks in a circle', 'Leo turns to face Maya'],
  },
  {
    label: 'Camera',
    items: ['Wide shot', 'Close-up on Maya', 'Low angle medium shot of Leo', "Over Leo's shoulder on Maya", 'Slow push in on Maya over 6 seconds', 'Orbit around Maya 180 degrees', 'Crane up 2 meters', 'Pan left 30 degrees', 'Follow Maya', 'Dolly zoom on Leo', 'Use an 85mm lens'],
  },
];

/** Prompt tab: typed or spoken commands (offline), and a copy/paste round trip through any chatbot. */
export class PromptPanel {
  readonly root: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly log: HTMLElement;
  private readonly replyLog: HTMLElement;
  private readonly reply: HTMLTextAreaElement;
  private readonly chatStatus: HTMLElement;
  private readonly promptView: HTMLTextAreaElement;
  private readonly mic: HTMLButtonElement | null;

  constructor(private readonly runner: PromptRunner) {
    this.input = el('textarea', {
      class: 'input prompt-input',
      rows: 4,
      id: 'prompt-input',
      placeholder: 'Build a street scene. Add a woman named Maya on the left. Maya walks to the bench. Wide shot, then slow push in on Maya.',
      'aria-describedby': 'prompt-help',
      spellcheck: true,
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          this.run();
        }
      },
    });
    this.log = el('div', { class: 'prompt-log', 'aria-live': 'polite' });
    this.replyLog = el('div', { class: 'prompt-log', 'aria-live': 'polite' });

    let speech: SpeechInput | null = null;
    this.mic = speechSupported()
      ? el('button', { class: 'btn', type: 'button', text: '🎤 Speak', title: 'Speak a command (it runs when you stop talking)', 'aria-pressed': 'false', onclick: () => speech?.toggle() })
      : null;
    if (this.mic) {
      const mic = this.mic;
      speech = new SpeechInput({
        onText: (text, final) => {
          this.input.value = text;
          if (final && text) this.run();
        },
        onState: (state, message) => {
          mic.setAttribute('aria-pressed', String(state === 'listening'));
          mic.textContent = state === 'listening' ? '■ Listening…' : '🎤 Speak';
          if (state === 'listening') announce('Listening');
          if (message) this.show({ changed: false, notes: [], warnings: [], lastId: null, unparsed: [], error: message });
        },
      });
    }

    const examples = el(
      'div',
      { class: 'stack' },
      ...PROMPT_EXAMPLES.map((g) =>
        el(
          'div',
          { class: 'stack prompt-examples' },
          el('span', { class: 'field-label', text: g.label }),
          el('div', { class: 'chips' }, ...g.items.map((text) => el('button', { class: 'chip', type: 'button', text, title: 'Add to the prompt', onclick: () => this.insert(text) }))),
        ),
      ),
    );

    this.reply = el('textarea', { class: 'input prompt-input', rows: 4, id: 'prompt-reply', placeholder: 'Paste the chatbot’s reply here (the JSON plan)', spellcheck: false });
    this.chatStatus = el('p', { class: 'hint', 'aria-live': 'polite' });
    this.promptView = el('textarea', { class: 'input prompt-input mono', rows: 6, readOnly: true, 'aria-label': 'Prompt for the chatbot', hidden: true });

    this.root = el(
      'div',
      { class: 'stack' },
      section(
        'Prompt',
        'rp-prompt',
        el('label', { class: 'sr-only', for: 'prompt-input', text: 'Prompt' }),
        el('p', { class: 'hint', id: 'prompt-help', text: 'Describe the set, the characters’ moves and the camera in short sentences. Runs offline. Ctrl+Enter runs; each prompt is one undo step.' }),
        this.input,
        el('div', { class: 'row' }, this.mic, el('button', { class: 'btn primary', type: 'button', text: 'Run', title: 'Run the prompt (Ctrl+Enter)', onclick: () => this.run() })),
        this.log,
        el('details', { class: 'prompt-details' }, el('summary', { text: 'Examples' }), examples),
      ),
      section(
        'Free-form with a chatbot',
        'rp-chat',
        el('p', { class: 'hint', text: 'For anything the commands don’t cover, PrevizXR writes a prompt (your text above, the scene and the catalog) for any chatbot: Claude.ai, ChatGPT or another. No API key: paste it there, then paste the reply back here.' }),
        el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', text: '1. Copy prompt for chatbot', onclick: () => void this.copyPrompt() })),
        this.promptView,
        this.chatStatus,
        el('label', { class: 'field-label', for: 'prompt-reply', text: '2. Paste the reply' }),
        this.reply,
        el('div', { class: 'row' }, el('button', { class: 'btn primary', type: 'button', text: '3. Apply reply', onclick: () => this.applyReply() })),
        this.replyLog,
      ),
    );
  }

  /** Appends an example to the prompt and focuses it. */
  private insert(text: string): void {
    const v = this.input.value.trim();
    this.input.value = v ? `${v.replace(/[.\s]*$/, '')}. ${text}` : text;
    this.input.focus();
  }

  private run(): void {
    const text = this.input.value.trim();
    const outcome = this.runner.runCommands(text);
    this.show(outcome);
    if (outcome.changed && !outcome.unparsed.length && !outcome.warnings.length) this.input.select();
  }

  private applyReply(): void {
    const outcome = this.runner.applyReply(this.reply.value);
    this.chatStatus.textContent = '';
    this.show(outcome, this.replyLog);
    if (outcome.changed) this.replyLog.append(el('p', { class: 'hint', text: 'Applied. Undo (Ctrl+Z) reverts the whole reply.' }));
  }

  private async copyPrompt(): Promise<void> {
    const text = this.runner.chatPrompt(this.input.value);
    this.promptView.value = text;
    try {
      await navigator.clipboard.writeText(text);
      this.promptView.hidden = true;
      this.chatStatus.textContent = 'Copied. Paste it into your chatbot, then paste its reply below.';
    } catch {
      // Clipboard blocked: show the prompt to copy by hand.
      this.promptView.hidden = false;
      this.promptView.select();
      this.chatStatus.textContent = 'Copy the prompt above (Ctrl+C), paste it into your chatbot, then paste its reply below.';
    }
    announce(this.chatStatus.textContent);
  }

  private show(o: PromptOutcome, log = this.log): void {
    const items: HTMLElement[] = [];
    if (o.error) items.push(el('p', { class: 'hint error', text: o.error }));
    if (o.notes.length) items.push(el('ul', { class: 'prompt-notes' }, ...o.notes.map((n) => el('li', { text: n }))));
    for (const w of o.warnings) items.push(el('p', { class: 'hint error', text: `Skipped: ${w}` }));
    if (o.unparsed.length) {
      items.push(el('p', { class: 'hint error', text: `Didn’t understand: “${o.unparsed.join('”, “')}”. See the examples, or use a chatbot below.` }));
    }
    if (o.changed && o.notes.some((n) => n.startsWith('Camera:') && /\(\d/.test(n))) items.push(el('p', { class: 'hint', text: 'Press Preview (Space) to play the camera move.' }));
    log.replaceChildren(...items);
    announce(summarize(o));
  }
}
