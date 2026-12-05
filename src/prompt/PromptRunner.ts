import { ADD_ITEMS } from '../assets/catalog';
import { actorClipGroups } from '../assets/mesh2motion';
import type { Editor } from '../model/Editor';
import { cloneDoc, type AssetRef } from '../model/scene';
import { applyPlan, findObjectByName, type PlanContext, type PlanResult } from './apply';
import { findCatalogItem } from './catalogSearch';
import { buildChatPrompt } from './chatPrompt';
import { parseCommands, type ParseContext } from './parser';
import { extractPlan, PlanFormatError, type ScenePlan } from './plan';

export interface PromptOutcome extends PlanResult {
  /** Clauses the offline parser didn't understand. */
  unparsed: string[];
  /** Why nothing could be applied (bad JSON, nothing understood). */
  error?: string;
}

function clipsOf(asset: AssetRef): readonly string[] {
  return actorClipGroups(asset).flatMap((g) => g.clips);
}

/** Turns typed or spoken commands and chatbot replies into Editor edits (one undo step per prompt). */
export class PromptRunner {
  private readonly listeners = new Set<(o: PromptOutcome, source: string) => void>();
  /** The last outcome, for panels opened later (VR menu). */
  last: { outcome: PromptOutcome; source: string } | null = null;

  constructor(private readonly editor: Editor) {}

  onResult(fn: (o: PromptOutcome, source: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private planContext(): PlanContext {
    return { findItem: (q) => findCatalogItem(q), clipsOf, selectedId: this.editor.selectedId };
  }

  private parseContext(): ParseContext {
    return {
      isObject: (p) => !!findObjectByName(this.editor.doc.objects, p),
      isItem: (p) => !!findCatalogItem(p),
    };
  }

  /** Runs offline commands ("add a car; Anna walks to the car; push in"). */
  runCommands(text: string): PromptOutcome {
    const { plan, unparsed } = parseCommands(text, this.parseContext());
    if (!plan.actions.length) {
      return this.finish({ ...empty(), unparsed, error: unparsed.length ? 'No command understood. Try the examples, or use a chatbot for free-form prompts.' : 'Type a command first.' }, text);
    }
    return this.finish({ ...this.apply(plan), unparsed }, text);
  }

  /** Applies a chatbot's reply (JSON plan, possibly wrapped in text). */
  applyReply(reply: string): PromptOutcome {
    let plan: ScenePlan;
    try {
      plan = extractPlan(reply);
    } catch (err) {
      if (!(err instanceof PlanFormatError)) throw err;
      return this.finish({ ...empty(), unparsed: [], error: err.message }, 'chatbot reply');
    }
    return this.finish({ ...this.apply(plan), unparsed: [] }, 'chatbot reply');
  }

  /** The prompt to paste into a chatbot for `request`. */
  chatPrompt(request: string): string {
    return buildChatPrompt(request, this.editor.doc, { items: ADD_ITEMS, clipsOf });
  }

  private apply(plan: ScenePlan): PlanResult {
    const next = cloneDoc(this.editor.doc);
    const result = applyPlan(next, plan, this.planContext());
    if (result.changed) {
      this.editor.edit((doc) => {
        doc.objects = next.objects;
        doc.camera = next.camera;
      });
      this.editor.select(result.lastId);
    }
    return result;
  }

  private finish(outcome: PromptOutcome, source: string): PromptOutcome {
    this.last = { outcome, source };
    for (const l of this.listeners) l(outcome, source);
    return outcome;
  }
}

function empty(): PlanResult {
  return { changed: false, notes: [], warnings: [], lastId: null };
}

/** One-line summary of an outcome (for announcements and the VR menu). */
export function summarize(o: PromptOutcome): string {
  if (o.error) return o.error;
  const parts = [o.notes.length ? o.notes.join('; ') : 'Nothing changed'];
  if (o.warnings.length) parts.push(`${o.warnings.length} skipped`);
  if (o.unparsed.length) parts.push(`didn't understand: "${o.unparsed.join('", "')}"`);
  return parts.join('. ');
}
