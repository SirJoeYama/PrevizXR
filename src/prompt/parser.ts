/**
 * Offline command parser: turns set phrases ("add two chairs next to the table", "Anna walks to the door",
 * "slow push in on Anna over 6 seconds") into a ScenePlan. No network, no model: predictable, works with voice in VR.
 * Names are resolved later by applyPlan, so the parser only needs to know which words are objects and items.
 */

import { findSet, setActions } from './presets';
import { plan, type CameraMoveKind, type Place, type PlanAction, type ScenePlan, type ShotAngle, type ShotSize, type Side } from './plan';

export interface ParseContext {
  /** True when a phrase names an object in the scene ("Anna", "the car"). */
  isObject(phrase: string): boolean;
  /** True when a phrase names a catalog item ("chair", "two trees"). */
  isItem(phrase: string): boolean;
}

export interface ParseResult {
  plan: ScenePlan;
  /** Clauses the parser didn't understand. */
  unparsed: string[];
}

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, two: 2, pair: 2, couple: 2, three: 3, few: 3, four: 4, several: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12,
};
const NUM = String.raw`-?\d+(?:\.\d+)?`;
/** A number in digits or words ("2", "1.5", "two"). */
const AMOUNT = String.raw`(?:${NUM}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an)`;

/** Splits a prompt into clauses: sentences, and "then" / "after that". */
export function splitClauses(text: string): string[] {
  return text
    .replace(/[“”"]/g, '')
    .split(/[.;!?\n]+(?=\s|$)|[;\n]+|,?\s+(?:and\s+)?then\s+|,?\s+after\s+that,?\s+|,?\s+afterwards,?\s+/i)
    .map((s) => s.trim().replace(/^(and|then|now|please|ok|okay)\s+/i, '').replace(/[,.]+$/, '').trim())
    .filter(Boolean);
}

export function parseCommands(text: string, ctx: ParseContext): ParseResult {
  const actions: PlanAction[] = [];
  const unparsed: string[] = [];
  // "Bob walks to the door, then he sits": pronouns refer to the previous clause's subject.
  let subject: string | null = null;
  // Objects added by earlier clauses count as objects for later ones ("Add Maya. Maya walks to the bench.").
  const added: string[] = [];
  const known: ParseContext = {
    isItem: ctx.isItem,
    isObject: (p) => {
      const n = stripArt(p.toLowerCase());
      return ctx.isObject(p) || added.some((a) => a === n || a.replace(/s$/, '') === n || n.replace(/s$/, '') === a);
    },
  };
  for (const clause of splitClauses(text)) {
    const out = parseClause(clause, known);
    if (!out) {
      unparsed.push(clause);
      continue;
    }
    for (const a of out) {
      if ('target' in a && typeof a.target === 'string') {
        if (isPronoun(a.target)) {
          if (subject) a.target = subject;
        } else if (a.op !== 'cameraMove') subject = a.target;
      }
      if (a.op === 'add') {
        subject = a.name ?? a.item;
        added.push(subject.toLowerCase());
        if (a.name) added.push(a.item.toLowerCase());
      }
    }
    actions.push(...out);
  }
  return { plan: plan(actions), unparsed };
}

interface Extracted {
  text: string;
  seconds?: number;
  metres?: number;
  degrees?: number;
  focal?: number;
  slow?: boolean;
  fast?: boolean;
}

/** Pulls durations, distances, angles and lens sizes out of a clause. */
function extractNumbers(clause: string): Extracted {
  const out: Extracted = { text: ` ${clause.toLowerCase()} ` };
  const take = (re: RegExp, set: (m: RegExpMatchArray) => void) => {
    const m = out.text.match(re);
    if (m) {
      set(m);
      out.text = out.text.replace(m[0], ' ');
    }
  };
  take(new RegExp(String.raw`\s(?:over|in|for|during|across|taking)?\s*(${AMOUNT})\s*(?:s|sec|secs|seconds?)\b`), (m) => (out.seconds = toNumber(m[1])));
  take(new RegExp(String.raw`\s(?:by\s+)?(${AMOUNT})\s*(m|meters?|metres?|feet|foot|ft)\b`), (m) => (out.metres = (toNumber(m[1]) ?? 0) * (/^(feet|foot|ft)$/.test(m[2]) ? 0.3048 : 1)));
  take(new RegExp(String.raw`\s(?:by\s+)?(${AMOUNT})\s*(?:°|deg|degrees?)(?=\s|$)`), (m) => (out.degrees = toNumber(m[1])));
  take(new RegExp(String.raw`\s(?:a|an|the|to|at|with|on)?\s*(${NUM})\s*(?:mm|millimet(?:er|re)s?)(?:\s+lens)?\b`), (m) => (out.focal = Number(m[1])));
  take(/\s(slow(?:ly)?|gentle|gently|subtle|subtly|creeping)\b/, () => (out.slow = true));
  take(/\s(fast|quick(?:ly)?|rapid(?:ly)?|sudden(?:ly)?|snap|whip)\b/, () => (out.fast = true));
  take(/\s(?:a\s+)?full\s+(?:circle|360|orbit|turn)\b/, () => (out.degrees = 360));
  take(/\s(?:a\s+)?half\s+(?:circle|orbit|turn)\b/, () => (out.degrees = 180));
  take(/\s(?:a\s+)?quarter\s+(?:circle|orbit|turn)\b/, () => (out.degrees = 90));
  if (out.seconds === undefined && out.slow) out.seconds = 7;
  if (out.seconds === undefined && out.fast) out.seconds = 1.5;
  out.text = out.text.replace(/\s+/g, ' ').trim();
  return out;
}

function toNumber(s: string): number | undefined {
  const n = Number(s);
  if (Number.isFinite(n)) return n;
  return NUMBERS[s.toLowerCase()];
}

const stripArt = (s: string) => s.trim().replace(/^(the|a|an)\s+/i, '').trim();

/** A place phrase ("the door", "the left", "next to Bob", "1, 2", "3 2 -1"). */
function placeOf(phrase: string, ctx: ParseContext, self?: string): Place | null {
  let p = phrase.trim().replace(/^(to|toward|towards|into|onto|over to|up to|across to|back to|at|by)\s+/, '').trim();
  const nums = p.match(new RegExp(String.raw`^\(?\s*(${NUM})\s*[, ]\s*(${NUM})(?:\s*[, ]\s*(${NUM}))?\s*\)?$`));
  if (nums) return nums[3] !== undefined ? [Number(nums[1]), Number(nums[2]), Number(nums[3])] : [Number(nums[1]), Number(nums[2])];
  const side = p.match(/^(?:(?:to|on)\s+the\s+)?(left|right)\s+(?:side\s+)?of\s+(.+)$/) ?? p.match(/^(in front of|behind|next to|beside|near|by|close to|alongside)\s+(.+)$/);
  if (side) {
    const name = stripArt(side[2]);
    const s: Side = side[1] === 'left' ? 'left' : side[1] === 'in front of' ? 'front' : side[1] === 'behind' ? 'behind' : 'right';
    return { near: name, side: s };
  }
  p = stripArt(p);
  const area = p.match(/^(?:(?:on|to|in|at|toward|towards)\s+)?(?:the\s+)?(left|right|center|centre|middle|background|foreground|back|front)(?:\s+(?:side|of the (?:frame|scene|room|stage|street)))?$/);
  if (area) return ({ back: 'background', front: 'foreground' } as Record<string, string>)[area[1]] ?? area[1];
  if (/^(?:the\s+)?camera$/.test(p) || p === 'us' || p === 'me' || p === 'the lens') return 'camera';
  if (p && (ctx.isObject(p) || ['it', 'him', 'her', 'them'].includes(p))) return p === self ? null : p;
  return null;
}

function parseClause(raw: string, ctx: ParseContext): PlanAction[] | null {
  const x = extractNumbers(raw);
  const c = x.text.replace(/\s+/g, ' ').trim();
  if (!c) return null;
  let m: RegExpMatchArray | null;

  // Clear everything / the camera path.
  if (/^(clear|reset|empty|wipe|delete everything|remove everything|start over|new scene)(\s+(the\s+)?(scene|set|stage|everything|all))?$/.test(c)) return [{ op: 'clear' }];
  if (/^(remove|clear|delete|reset|stop)\s+(the\s+)?camera\s+(path|move|moves|movement|keys|keyframes|animation)$/.test(c) || /^(static|locked off|lock off|lock the camera|locked) (camera|shot)?$/.test(c)) return [{ op: 'clearShot' }];

  // Sets: "build a street scene", "a living room", "make it an office".
  const set = findSet(c);
  if (set && (/^(create|make|build|set up|setup|give me|generate|we are in|we're in|make it|change to|switch to|in)\b/.test(c) || /\b(set|scene|setting|location|environment|interior|exterior)$/.test(c) || c.split(' ').length <= 3)) {
    return setActions(set);
  }

  const cam = parseCamera(c, x, ctx);
  if (cam) return cam;

  // Remove.
  if ((m = c.match(/^(?:remove|delete|get rid of|take away|take out|lose)\s+(.+)$/))) {
    return listOf(m[1]).map((t) => ({ op: 'remove', target: stripArt(t) }));
  }

  // Turn / face.
  if ((m = c.match(/^(?:turn|rotate|spin)\s+(.+?)\s+(?:to\s+)?(?:face|toward|towards|to look at|to)\s+(.+)$/)) || (m = c.match(/^(.+?)\s+(?:faces|face|turns to face|turns toward|turns towards|turns to|looks at|look at|looks toward|looks towards|watches|stares at)\s+(.+)$/))) {
    const target = stripArt(m[1]);
    if (ctx.isObject(target) || isPronoun(target)) return [{ op: 'move', target, face: faceOf(m[2]) }];
  }
  if ((m = c.match(/^(.+?)\s+turns\s+(around|away)$/)) && (ctx.isObject(stripArt(m[1])) || isPronoun(stripArt(m[1])))) {
    return [{ op: 'move', target: stripArt(m[1]), face: 'away' }];
  }

  // Move an existing object: "move the car to the left", "put Anna next to the door".
  if ((m = c.match(/^(?:move|put|place|set|position|bring|slide|push)\s+(.+?)\s+((?:to|at|into|onto|in|on|next to|beside|near|by|close to|in front of|behind|left of|right of|to the left of|to the right of)\b.*)$/))) {
    const target = stripArt(m[1]);
    if (ctx.isObject(target) || isPronoun(target)) {
      const at = placeOf(m[2], ctx);
      if (at) return [{ op: 'move', target, at }];
    }
  }

  // Add.
  if ((m = c.match(/^(?:add|place|put|spawn|create|insert|drop|bring in|there is|there are|there's|we see|i want|give me|include)\s+(.+)$/))) {
    const adds = parseAdds(m[1], ctx);
    if (adds) return adds;
  }

  // Character movement and clips: "<subject> <verb> …".
  const motion = parseMotion(c, x, ctx);
  if (motion) return motion;

  // A bare item list: "two chairs and a table".
  const adds = parseAdds(c, ctx);
  if (adds && adds.length) return adds;
  return null;
}

function isPronoun(s: string): boolean {
  return ['it', 'him', 'her', 'them', 'he', 'she', 'they', 'this', 'that', 'the selection', 'selection', 'selected'].includes(s);
}

function faceOf(phrase: string): string {
  const p = stripArt(phrase.trim());
  if (/^(the\s+)?(camera|lens|us|me|audience)$/.test(p)) return 'camera';
  if (/^away/.test(p)) return 'away';
  return p;
}

/** "a table, two chairs and a lamp" → phrases. */
function listOf(s: string): string[] {
  return s.split(/\s*(?:,|\band\b|&|\bplus\b)\s*/).map((t) => t.trim()).filter(Boolean);
}

/** "two chairs named Bob next to the table facing the camera" → add actions. */
function parseAdds(rest: string, ctx: ParseContext): PlanAction[] | null {
  // Keep coordinate pairs ("at 1, 2") together when splitting the list.
  const parts = listOf(rest.replace(/(\d)\s*,\s*(?=-?\d)/g, '$1 ')).map((part) => splitPlacement(part, ctx));
  // A location or facing given only at the end applies to the whole list ("a table and two chairs in the background").
  const last = parts[parts.length - 1];
  const actions: PlanAction[] = [];
  for (const part of parts) {
    let phrase = part.phrase;
    let name: string | undefined;
    const named = phrase.match(/^(.+?)\s+(?:named|called|as)\s+(.+)$/);
    if (named) {
      phrase = named[1];
      name = named[2].replace(/\b\w/g, (ch) => ch.toUpperCase());
    }
    let count = 1;
    const countM = phrase.match(/^(\d+|a couple of|a pair of|a few|several|a dozen|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(.+)$/);
    if (countM) {
      const word = countM[1].replace(/^a (couple|pair|few|dozen)( of)?$/, '$1');
      count = Math.min(20, toNumber(word) ?? 1);
      phrase = countM[2];
    }
    phrase = stripArt(phrase);
    // Short phrases only, so "Maya walks to the bench" is never read as a bench.
    if (phrase.split(' ').length > 3 || !ctx.isItem(phrase)) return null;
    const at = part.at ?? (parts.every((p) => p === last || !p.at) ? last.at : null);
    const face = part.face ?? (parts.every((p) => p === last || !p.face) ? last.face : undefined);
    actions.push({ op: 'add', item: phrase, ...(name ? { name } : {}), ...(count > 1 ? { count } : {}), ...(at ? { at } : {}), ...(face ? { face } : {}) });
  }
  return actions.length ? actions : null;
}

/** Splits "a man named Bob next to the car facing the camera" into the item phrase, place and facing. */
function splitPlacement(part: string, ctx: ParseContext): { phrase: string; at: Place | null; face?: string } {
  let phrase = part;
  let face: string | undefined;
  let at: Place | null = null;
  const faceM = phrase.match(/\s+(?:facing|looking at|looking toward|looking towards|turned toward|turned towards)\s+(.+)$/);
  if (faceM) {
    face = faceOf(faceM[1]);
    phrase = phrase.slice(0, faceM.index);
  }
  const locM = phrase.match(/\s+((?:at|next to|beside|near|by|close to|in front of|behind|(?:to|on) the (?:left|right) of|left of|right of|on the (?:left|right)|to the (?:left|right)|in the (?:background|foreground|center|centre|middle|back|front)|on the (?:left|right) side)\b.*)$/);
  if (locM) {
    const p = placeOf(locM[1], ctx);
    if (p) {
      at = p;
      phrase = phrase.slice(0, locM.index);
    }
  }
  return { phrase, at, face };
}

const TRAVEL_VERBS: Record<string, string | null> = {
  walk: 'walk', stroll: 'walk', wander: 'walk', move: null, go: null, head: null, cross: null, approach: null, step: 'walk', pace: 'walk', limp: 'walk', sneak: 'walk', drive: null, ride: null, roll: null, travel: null,
  run: 'run', sprint: 'run', dash: 'run', jog: 'run', rush: 'run', race: 'run', hurry: 'run', flee: 'run', chase: 'run', charge: 'run',
  fly: 'fly', swim: 'swim', crawl: 'crawl', gallop: 'gallop', trot: 'trot', slither: 'crawl',
};
const VERB_RE = Object.keys(TRAVEL_VERBS).join('|');

function parseMotion(c: string, x: Extracted, ctx: ParseContext): PlanAction[] | null {
  // <subject> enters (from the left|right)
  let m = c.match(/^(.+?)\s+(?:enters|comes in|walks in|arrives)(?=$|\s+(?:from|and|to)\b)(?:\s+from\s+(?:the\s+)?(left|right))?(?:\s+(?:and\s+)?(?:goes|walks|heads)?\s*(?:to)?\s*(.+))?$/);
  if (m && isSubject(m[1], ctx)) {
    const target = stripArt(m[1]);
    const dest = (m[3] && placeOf(m[3], ctx, target)) || 'center';
    return [
      { op: 'move', target, at: `offscreen ${m[2] ?? 'left'}` },
      { op: 'path', target, to: [dest], clip: 'walk' },
    ];
  }
  // <subject> exits / leaves (to the left|right)
  m = c.match(/^(.+?)\s+(?:exits|leaves|walks off|walks away|goes away|runs away|runs off|disappears)(?:\s+(?:frame|the frame|the scene|the room))?(?:\s+(?:to|toward|towards|on)\s+(?:the\s+)?(left|right))?$/);
  if (m && isSubject(m[1], ctx)) {
    const target = stripArt(m[1]);
    return [{ op: 'path', target, to: [`offscreen ${m[2] ?? 'right'}`], clip: /run/.test(c) ? 'run' : 'walk' }];
  }

  // <subject> <travel verb> [to] <places>
  m = c.match(new RegExp(String.raw`^(.+?)\s+(${VERB_RE})(?:s|es|ing)?\b\s*(.*)$`));
  if (m && isSubject(m[1], ctx)) {
    const target = stripArt(m[1]);
    const verb = m[2];
    const clip = TRAVEL_VERBS[verb] ?? undefined;
    const rest = m[3].replace(/^(over|up|down|off|out|back|along)\s+/, '').trim();
    const speed = x.slow ? (clip === 'run' ? 2.5 : 0.8) : x.fast && clip !== 'run' ? 2 : undefined;
    const common = { ...(clip ? { clip } : {}), ...(speed ? { speed } : {}) };
    // Circles.
    const circle = rest.match(/^(?:in\s+)?(?:a\s+)?(?:circles?|around|round)(?:\s+(?:around|round)?\s*(.+))?$/);
    if (circle) {
      const around = circle[1] ? placeOf(circle[1], ctx, target) : null;
      return [{ op: 'circle', target, ...(around ? { around } : {}), ...(x.metres ? { radius: x.metres } : {}), ...common }];
    }
    // Directions relative to the camera.
    const dir = rest.match(/^(?:to\s+(?:the\s+)?)?(left|right|forward|forwards|ahead|back|backwards|toward(?:s)? (?:the )?camera|to(?:ward)?s? us|away(?: from (?:the )?camera)?|across(?: the (?:frame|scene|room|street|road))?)$/);
    if (dir || !rest) {
      const d = dir?.[1] ?? 'across';
      const side: Side = /left/.test(d) ? 'left' : /camera|us|forward|ahead/.test(d) && !/away/.test(d) ? 'front' : /away|back/.test(d) ? 'behind' : 'right';
      const dist = x.metres ?? (/across/.test(d) ? 6 : 3);
      return [{ op: 'path', target, to: [{ near: target, side, dist }], ...common }];
    }
    const places: Place[] = [];
    for (const p of rest.split(/\s*(?:,|\band\b|\bthen\b)\s*/).filter(Boolean)) {
      const place = placeOf(p, ctx, target);
      if (!place) return null;
      places.push(place);
    }
    if (places.length) return [{ op: 'path', target, to: places, ...common }];
    return null;
  }

  // Follow: "<subject> follows <other>" → walk to them.
  m = c.match(/^(.+?)\s+(?:follows|chases|goes after|walks after)\s+(.+)$/);
  if (m && isSubject(m[1], ctx)) return [{ op: 'path', target: stripArt(m[1]), to: [stripArt(m[2])], clip: /chase/.test(c) ? 'run' : 'walk' }];

  // Sit (on something).
  m = c.match(/^(.+?)\s+(?:sits|sit|sitting|is sitting|sits down|takes a seat)(?:\s+(?:down\s+)?(?:on|at|in)\s+(.+))?$/);
  if (m && isSubject(m[1], ctx)) {
    const target = stripArt(m[1]);
    const out: PlanAction[] = [];
    if (m[2]) out.push({ op: 'move', target, at: { near: stripArt(m[2]), side: 'front', dist: 0.15 }, face: 'camera' });
    out.push({ op: 'clip', target, clip: 'sit' });
    return out;
  }
  // Stand / idle.
  m = c.match(/^(.+?)\s+(?:stands|stand|stands still|stands up|stops|stop|waits|idles|is idle|is standing|freezes)(?:\s+(?:still|there|up))?$/);
  if (m && isSubject(m[1], ctx)) return [{ op: 'clip', target: stripArt(m[1]), clip: 'idle' }];

  // Any other "<subject> <verb>s" is an animation clip by name: "the fox jumps", "Anna waves".
  m = c.match(/^(.+?)\s+(?:is\s+)?([a-z]+)(?:\s+(.*))?$/);
  if (m && isSubject(m[1], ctx) && m[2].length > 2) {
    const rest = m[3] ? ` ${m[3]}` : '';
    return [{ op: 'clip', target: stripArt(m[1]), clip: `${m[2]}${rest}`.trim() }];
  }
  return null;
}

function isSubject(s: string, ctx: ParseContext): boolean {
  const t = stripArt(s);
  return isPronoun(t) || ctx.isObject(t);
}

const SIZE_WORDS: Array<[RegExp, ShotSize]> = [
  [/\b(extreme close[- ]?up|ecu|xcu|macro shot)\b/, 'extreme-close'],
  [/\b(close[- ]?up|closeup|cu|tight shot|close shot|headshot|head shot)\b/, 'close'],
  [/\b(medium close[- ]?up|mcu|medium shot|mid shot|ms|waist shot|medium)\b/, 'medium'],
  [/\b(full shot|full body|cowboy shot|long shot|ls|full)\b/, 'full'],
  [/\b(extreme wide|extreme long shot|els|ews|aerial|establishing shot|establishing)\b/, 'extreme-wide'],
  [/\b(wide shot|wide angle shot|wide|ws|master shot|master|two shot|group shot)\b/, 'wide'],
];
const ANGLE_WORDS: Array<[RegExp, ShotAngle]> = [
  [/\b(low angle|low|worm'?s?[- ]eye|from below|looking up at)\b/, 'low'],
  [/\b(overhead|top[- ]down|bird'?s?[- ]eye|god'?s?[- ]eye|from above|straight down)\b/, 'overhead'],
  [/\b(high angle|high|looking down (?:at|on))\b/, 'high'],
  [/\b(eye level|eye-level|eye height)\b/, 'eye'],
];

/** Camera framing, lens and moves. */
function parseCamera(c: string, x: Extracted, ctx: ParseContext): PlanAction[] | null {
  let m: RegExpMatchArray | null;
  const subjectIn = (s: string | undefined): string | undefined => {
    if (!s) return undefined;
    const t = stripArt(s.replace(/^(on|of|at|to|toward|towards|around|round|onto|in on|into)\s+/, '').trim());
    return t && (ctx.isObject(t) || isPronoun(t)) ? t : undefined;
  };
  const cameraWords = /\b(camera|shot|lens|frame|framing|angle|dolly|push|pull|truck|crab|pedestal|crane|boom|jib|pan|tilt|zoom|orbit|arc|track|tracking|follow|vertigo|zolly)\b/;

  // Lens only: "use an 85mm lens", "switch to 24mm".
  if (x.focal !== undefined && /^(?:use|switch to|change to|set|put on|go to|lens|focal length|with)?\s*(?:the\s+)?(?:lens|focal length)?\s*(?:to)?$/.test(c)) return [{ op: 'camera', focal: x.focal }];

  // Over the shoulder: "over Anna's shoulder on Bob", "OTS from Anna to Bob".
  m = c.match(/^(?:(?:an?\s+)?(?:shot\s+)?)?(?:over(?: the)? shoulder|ots)(?: shot)?\s+(?:of|from|over)\s+(.+?)\s+(?:on|to|toward|towards|at|looking at)\s+(.+)$/) ?? c.match(/^(?:(?:an?\s+)?(?:shot\s+)?)?over\s+(.+?)'s?\s+shoulder\s+(?:on|to|toward|towards|at|looking at)\s+(.+)$/);
  if (m) {
    const over = subjectIn(m[1]);
    const subj = subjectIn(m[2]);
    if (over && subj) return [{ op: 'camera', over, frame: subj, ...(x.focal ? { focal: x.focal } : {}), ...(/\bleft\b/.test(c) ? { side: 'left' as Side } : {}) }];
  }

  // Moves.
  const move = parseMove(c, x, subjectIn);
  if (move) return move;

  // Framing: "close-up on Anna", "wide shot", "low angle medium shot of Bob from the left".
  const size = SIZE_WORDS.find(([re]) => re.test(c))?.[1];
  const angle = ANGLE_WORDS.find(([re]) => re.test(c))?.[1];
  const framing = /^(?:frame|show|cut to|go to|give me|get|let'?s see|see)\b/.test(c);
  if ((size || (angle && cameraWords.test(c)) || framing) && !/^(add|place|put|spawn|remove|delete)\b/.test(c)) {
    let frame: string | string[] | undefined;
    const of = c.match(/\b(?:of|on|at|for|frame|show|framing|featuring|to)\s+(.+?)(?:\s+from\s+.*)?$/);
    if (of) {
      const names = listOf(of[1].replace(/^(the\s+)?(shot|camera)\s+(of|on)\s+/, '')).map((n) => subjectIn(n)).filter((n): n is string => !!n);
      if (names.length) frame = names.length === 1 ? names[0] : names;
    }
    const sideM = c.match(/\bfrom\s+(?:the\s+)?(left|right|front|behind|back|side)\b/);
    const side: Side | undefined = sideM ? (sideM[1] === 'back' ? 'behind' : sideM[1] === 'side' ? 'right' : (sideM[1] as Side)) : undefined;
    if (size || angle || frame || side) {
      return [{ op: 'camera', ...(frame ? { frame } : {}), size: size ?? 'medium', ...(angle ? { angle } : {}), ...(side ? { side } : {}), ...(x.focal ? { focal: x.focal } : {}) }];
    }
  }

  // Aim: "point the camera at Anna", "camera looks at the car".
  m = c.match(/^(?:point|aim|turn)\s+(?:the\s+)?camera\s+(?:at|to|toward|towards)\s+(.+)$/) ?? c.match(/^(?:the\s+)?camera\s+(?:looks at|points at|faces|aims at|watches)\s+(.+)$/);
  if (m) {
    const t = subjectIn(m[1]);
    if (t) return [{ op: 'camera', lookAt: t, ...(x.focal ? { focal: x.focal } : {}) }];
  }
  // Place: "camera at 0 1.6 5 looking at Anna".
  m = c.match(new RegExp(String.raw`^(?:put |place |move |set )?(?:the\s+)?camera\s+(?:to|at)\s+(${NUM})\s+(${NUM})\s+(${NUM})(?:\s+(?:looking at|facing|aimed at)\s+(.+))?$`));
  if (m) {
    const t = subjectIn(m[4]);
    return [{ op: 'camera', at: [Number(m[1]), Number(m[2]), Number(m[3])], ...(t ? { lookAt: t } : {}), ...(x.focal ? { focal: x.focal } : {}) }];
  }
  return null;
}

function parseMove(c: string, x: Extracted, subjectIn: (s: string | undefined) => string | undefined): PlanAction[] | null {
  const s = c.replace(/^(?:(?:the|a|an)\s+)?(?:camera\s+)?(?:does\s+(?:a|an)\s+|makes\s+(?:a|an)\s+|do\s+(?:a|an)\s+|start\s+(?:with\s+)?(?:a|an)\s+)?/, '');
  const base = { ...(x.seconds !== undefined ? { duration: x.seconds } : {}) };
  const mk = (move: CameraMoveKind, extra: Partial<Extract<PlanAction, { op: 'cameraMove' }>> = {}): PlanAction[] => [{ op: 'cameraMove', move, ...base, ...extra }];
  let m: RegExpMatchArray | null;

  if ((m = s.match(/^(?:dolly zoom|vertigo(?: effect| shot)?|zolly|contra[- ]?zoom)(?:\s+(.+))?$/))) {
    const target = subjectIn(m[1]);
    return mk('dolly-zoom', { ...(target ? { target } : {}), ...(x.metres ? { amount: x.metres } : {}) });
  }
  if ((m = s.match(/^(?:tracking shot|track|follow|tail|trail)(?:s|ing)?\s+(?:on\s+|with\s+|behind\s+)?(.+)$/))) {
    const target = subjectIn(m[1]);
    if (target) return mk('follow', { target });
  }
  if ((m = s.match(/^(?:dolly|push|track|move|creep|truck)(?:s|es|ing)?\s+in(?:\s+(.+))?$|^push(?:es)?(?:\s+(?:on|toward|towards)\s+(.+))?$|^(?:dolly|move|get|go)(?:s)?\s+(?:closer|forward|toward|towards)(?:\s+(?:to\s+)?(.+))?$/))) {
    const target = subjectIn(m[1] ?? m[2] ?? m[3]);
    return mk('dolly', { ...(target ? { target } : {}), ...(x.metres ? { amount: x.metres } : {}) });
  }
  if ((m = s.match(/^(?:dolly|pull|track|move|truck)(?:s|es|ing)?\s+(?:out|back|away)(?:\s+(?:from\s+)?(.+))?$|^pull(?:s)?\s+(?:back|out)(?:\s+(.+))?$|^reveal(?:s)?(?:\s+(.+))?$/))) {
    const target = subjectIn(m[1] ?? m[2] ?? m[3]);
    return mk('dolly', { amount: -(x.metres ?? 2), ...(target ? { target } : {}) });
  }
  if ((m = s.match(/^(?:truck|crab|slide|track|dolly|move|strafe)(?:s|es|ing)?\s+(?:to\s+(?:the\s+)?)?(left|right)(?:\s+(?:with|keeping|on|following)\s+(.+))?$/))) {
    const target = subjectIn(m[2]);
    return mk('truck', { amount: (m[1] === 'left' ? -1 : 1) * (x.metres ?? 2), ...(target ? { target } : {}) });
  }
  if ((m = s.match(/^(?:crane|boom|jib|pedestal|rise|raise|lift|lower|drop|descend|ascend|move)(?:s|es|ing)?\s*(up|down)?(?:\s+(?:on|over|to|revealing|above)\s+(.+))?$/)) && /crane|boom|jib|pedestal|rise|raise|lift|lower|drop|descend|ascend/.test(s.split(' ')[0]) || (m = s.match(/^(?:move|go)\s+(up|down)(?:\s+(?:on|to)\s+(.+))?$/))) {
    const down = m[1] === 'down' || /^(lower|drop|descend)/.test(s);
    const target = subjectIn(m[2]);
    return mk('pedestal', { amount: (down ? -1 : 1) * (x.metres ?? 1.5), ...(target ? { target } : {}) });
  }
  if ((m = s.match(/^(?:pan|swing|whip pan|whip)(?:s|ning)?\s*(?:(?:to\s+(?:the\s+)?)?(left|right))?(?:\s+(?:to|toward|towards|onto|over to|across to)\s+(.+))?$/))) {
    const target = subjectIn(m[2]);
    if (target) return mk('pan', { target });
    return mk('pan', { amount: (m[1] === 'left' ? -1 : 1) * (x.degrees ?? 30) });
  }
  if ((m = s.match(/^(?:tilt)(?:s|ing)?\s*(up|down)?(?:\s+(?:to|toward|towards|onto)\s+(.+))?$/))) {
    return mk('tilt', { amount: (m[1] === 'down' ? -1 : 1) * (x.degrees ?? 15) });
  }
  if ((m = s.match(/^(?:zoom|zooms|zooming)\s*(in|out)?(?:\s+(?:on|to|toward)\s+(.+))?$/))) {
    if (x.focal !== undefined) return mk('zoom', { focal: x.focal });
    return mk('zoom', { amount: m[1] === 'out' ? -20 : 25 });
  }
  if ((m = s.match(/^(?:orbit|arc|circle|revolve|rotate|go around|move around|swing around|360)(?:s|es|ing)?\s*(?:around|round|about)?\s*(.*?)\s*(left|right|clockwise|counter[- ]?clockwise|anti[- ]?clockwise)?$/))) {
    const dirWord = m[2] ?? (m[1].match(/\b(left|right|clockwise|counter[- ]?clockwise|anti[- ]?clockwise)\b/)?.[1] ?? '');
    const name = m[1].replace(/\b(to the|to)?\s*(left|right|clockwise|counter[- ]?clockwise|anti[- ]?clockwise)\b/, '').trim();
    const target = subjectIn(name);
    if (name && !target) return null;
    const sign = /left|counter|anti/.test(dirWord) ? -1 : 1;
    return mk('orbit', { amount: sign * (x.degrees ?? 90), ...(target ? { target } : {}) });
  }
  return null;
}
