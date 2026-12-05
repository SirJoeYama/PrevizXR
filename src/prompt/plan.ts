/**
 * Scene plans: what a prompt turns into. Both the offline command parser and a chatbot reply produce a plan;
 * `applyPlan` (apply.ts) carries it out as one undoable edit. Plain JSON, no Three.js.
 *
 * Coordinates: metres, +Y up, floor at y = 0. Floor points are [x, z]; full points [x, y, z].
 */

export const PLAN_FORMAT = 'previzxr.plan';
export const PLAN_VERSION = 1;

/** Screen-relative side, as seen from the camera. */
export type Side = 'left' | 'right' | 'front' | 'behind';
/**
 * Where something goes: a floor point [x, z], a point [x, y, z], an object's name, a stage area
 * ('left' | 'right' | 'center' | 'background' | 'foreground' | 'offscreen left' | 'offscreen right', relative to the
 * camera's view), or a spot next to
 * an object.
 */
export type Place = [number, number] | [number, number, number] | string | { near: string; side?: Side; dist?: number };
/** Which way something faces: yaw in degrees (0 faces +Z, 90 faces +X), an object's name, or 'camera'. */
export type Facing = number | string;

export type ShotSize = 'extreme-wide' | 'wide' | 'full' | 'medium' | 'close' | 'extreme-close';
export type ShotAngle = 'eye' | 'low' | 'high' | 'overhead';
export type CameraMoveKind = 'dolly' | 'truck' | 'pedestal' | 'pan' | 'tilt' | 'zoom' | 'orbit' | 'follow' | 'dolly-zoom';

export interface ShotKey {
  /** Seconds from the start of the shot. */
  time: number;
  at: [number, number, number];
  lookAt: Place;
  /** Focal length (mm); defaults to the previous key's or the lens's. */
  focal?: number;
}

export type PlanAction =
  /** Removes every object (and the camera path). */
  | { op: 'clear' }
  | { op: 'add'; item: string; name?: string; at?: Place; face?: Facing; scale?: number; clip?: string; color?: string; intensity?: number; count?: number }
  | { op: 'move'; target: string; at?: Place; face?: Facing; scale?: number }
  | { op: 'remove'; target: string }
  /** Makes an object travel through `to` (replacing its path, or after it with `append`). */
  | { op: 'path'; target: string; to: Place[]; clip?: string; speed?: number; loop?: boolean; append?: boolean }
  /** Circles an object around a centre. */
  | { op: 'circle'; target: string; around?: Place; radius?: number; clip?: string; speed?: number }
  | { op: 'clip'; target: string; clip: string }
  /** Places the camera: explicit position and look-at, and/or a framing of a subject. */
  | {
      op: 'camera';
      at?: [number, number, number];
      lookAt?: Place;
      focal?: number;
      /** Subject(s) to frame at `size` (default medium) from `angle` and `side`. */
      frame?: string | string[];
      size?: ShotSize;
      angle?: ShotAngle;
      side?: Side;
      /** Over-the-shoulder: shoot past this object's shoulder toward `frame`. */
      over?: string;
    }
  /**
   * A camera move appended to the shot being built: the first move of a plan starts a new camera path at the
   * camera's pose; later ones continue from where the previous ended.
   */
  | {
      op: 'cameraMove';
      move: CameraMoveKind;
      /** Seconds (default 4; `follow` defaults to the target's travel time). */
      duration?: number;
      /** dolly: + in / − out (m); truck: + right (m); pedestal: + up (m); pan: + right (deg); tilt: + up (deg);
       *  zoom: + in (mm); orbit: + to the right, degrees around the target. */
      amount?: number;
      target?: string;
      /** zoom and dolly-zoom: end focal length (mm). */
      focal?: number;
    }
  /** Sets camera keyframes directly (replacing the path). */
  | { op: 'shot'; keys: ShotKey[] }
  /** Removes the camera path. */
  | { op: 'clearShot' };

export interface ScenePlan {
  format: typeof PLAN_FORMAT;
  version: number;
  actions: PlanAction[];
}

export class PlanFormatError extends Error {}

const MAX_ACTIONS = 200;
const MAX_POINTS = 64;
const LIMIT = 1000; // metres from the origin

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= LIMIT;
const isStr = (v: unknown, max = 80): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

function fail(i: number, msg: string): never {
  throw new PlanFormatError(`Action ${i + 1}: ${msg}`);
}

function checkPlace(v: unknown, i: number, field: string): Place {
  if (isStr(v)) return v.trim();
  if (Array.isArray(v) && (v.length === 2 || v.length === 3) && v.every(isNum)) return v as Place;
  if (isObj(v) && isStr(v.near)) {
    if (v.side !== undefined && !['left', 'right', 'front', 'behind'].includes(v.side as string)) fail(i, `${field}.side must be left, right, front or behind`);
    if (v.dist !== undefined && !(isNum(v.dist) && v.dist >= 0)) fail(i, `${field}.dist must be a distance in metres`);
    return { near: v.near.trim(), side: v.side as Side | undefined, dist: v.dist as number | undefined };
  }
  return fail(i, `${field} must be [x, z], [x, y, z], an object name or { "near": name }`);
}

function checkVec3(v: unknown, i: number, field: string): [number, number, number] {
  if (Array.isArray(v) && v.length === 3 && v.every(isNum)) return v as [number, number, number];
  return fail(i, `${field} must be [x, y, z]`);
}

function opt<T>(v: unknown, check: (v: unknown) => T): T | undefined {
  return v === undefined || v === null ? undefined : check(v);
}

function num(i: number, field: string, min = -LIMIT, max = LIMIT) {
  return (v: unknown): number => (isNum(v) && v >= min && v <= max ? v : fail(i, `${field} must be a number from ${min} to ${max}`));
}

function str(i: number, field: string) {
  return (v: unknown): string => (isStr(v) ? v.trim() : fail(i, `${field} must be a short text`));
}

function oneOf<T extends string>(i: number, field: string, options: readonly T[]) {
  return (v: unknown): T => (options.includes(v as T) ? (v as T) : fail(i, `${field} must be one of ${options.join(', ')}`));
}

const facing = (i: number) => (v: unknown): Facing => (isNum(v) || isStr(v) ? v : fail(i, 'face must be degrees or an object name'));
const bool = (i: number, field: string) => (v: unknown): boolean => (typeof v === 'boolean' ? v : fail(i, `${field} must be true or false`));

const MOVES: readonly CameraMoveKind[] = ['dolly', 'truck', 'pedestal', 'pan', 'tilt', 'zoom', 'orbit', 'follow', 'dolly-zoom'];
const SIZES: readonly ShotSize[] = ['extreme-wide', 'wide', 'full', 'medium', 'close', 'extreme-close'];
const ANGLES: readonly ShotAngle[] = ['eye', 'low', 'high', 'overhead'];
const SIDES: readonly Side[] = ['left', 'right', 'front', 'behind'];

function checkAction(a: unknown, i: number): PlanAction {
  if (!isObj(a)) fail(i, 'must be an object');
  const target = () => str(i, 'target')(a.target);
  switch (a.op) {
    case 'clear':
      return { op: 'clear' };
    case 'clearShot':
      return { op: 'clearShot' };
    case 'add':
      return {
        op: 'add',
        item: str(i, 'item')(a.item),
        name: opt(a.name, str(i, 'name')),
        at: opt(a.at, (v) => checkPlace(v, i, 'at')),
        face: opt(a.face, facing(i)),
        scale: opt(a.scale, num(i, 'scale', 0.01, 100)),
        clip: opt(a.clip, str(i, 'clip')),
        color: opt(a.color, (v) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fail(i, 'color must be #rrggbb'))),
        intensity: opt(a.intensity, num(i, 'intensity', 0, 100000)),
        count: opt(a.count, num(i, 'count', 1, 20)),
      };
    case 'move':
      return { op: 'move', target: target(), at: opt(a.at, (v) => checkPlace(v, i, 'at')), face: opt(a.face, facing(i)), scale: opt(a.scale, num(i, 'scale', 0.01, 100)) };
    case 'remove':
      return { op: 'remove', target: target() };
    case 'path': {
      const to = Array.isArray(a.to) ? a.to : a.to === undefined ? fail(i, 'to is missing') : [a.to];
      if (!to.length || to.length > MAX_POINTS) fail(i, `to must list 1 to ${MAX_POINTS} places`);
      return {
        op: 'path',
        target: target(),
        to: to.map((p, k) => checkPlace(p, i, `to[${k}]`)),
        clip: opt(a.clip, str(i, 'clip')),
        speed: opt(a.speed, num(i, 'speed', 0.05, 100)),
        loop: opt(a.loop, bool(i, 'loop')),
        append: opt(a.append, bool(i, 'append')),
      };
    }
    case 'circle':
      return {
        op: 'circle',
        target: target(),
        around: opt(a.around, (v) => checkPlace(v, i, 'around')),
        radius: opt(a.radius, num(i, 'radius', 0.2, 100)),
        clip: opt(a.clip, str(i, 'clip')),
        speed: opt(a.speed, num(i, 'speed', 0.05, 100)),
      };
    case 'clip':
      return { op: 'clip', target: target(), clip: str(i, 'clip')(a.clip) };
    case 'camera':
      return {
        op: 'camera',
        at: opt(a.at, (v) => checkVec3(v, i, 'at')),
        lookAt: opt(a.lookAt, (v) => checkPlace(v, i, 'lookAt')),
        focal: opt(a.focal, num(i, 'focal', 1, 1000)),
        frame: opt(a.frame, (v) => (Array.isArray(v) && v.length && v.every((s) => isStr(s)) ? (v as string[]).map((s) => s.trim()) : str(i, 'frame')(v))),
        size: opt(a.size, oneOf(i, 'size', SIZES)),
        angle: opt(a.angle, oneOf(i, 'angle', ANGLES)),
        side: opt(a.side, oneOf(i, 'side', SIDES)),
        over: opt(a.over, str(i, 'over')),
      };
    case 'cameraMove':
      return {
        op: 'cameraMove',
        move: oneOf(i, 'move', MOVES)(a.move),
        duration: opt(a.duration, num(i, 'duration', 0.1, 120)),
        amount: opt(a.amount, num(i, 'amount', -LIMIT, LIMIT)),
        target: opt(a.target, str(i, 'target')),
        focal: opt(a.focal, num(i, 'focal', 1, 1000)),
      };
    case 'shot': {
      if (!Array.isArray(a.keys) || !a.keys.length || a.keys.length > MAX_POINTS) fail(i, `keys must list 1 to ${MAX_POINTS} keyframes`);
      return {
        op: 'shot',
        keys: a.keys.map((k, n) => {
          if (!isObj(k)) fail(i, `keys[${n}] must be an object`);
          return {
            time: num(i, `keys[${n}].time`, 0, 120)(k.time),
            at: checkVec3(k.at, i, `keys[${n}].at`),
            lookAt: checkPlace(k.lookAt, i, `keys[${n}].lookAt`),
            focal: opt(k.focal, num(i, `keys[${n}].focal`, 1, 1000)),
          };
        }),
      };
    }
    default:
      return fail(i, `unknown op ${JSON.stringify(a.op)}`);
  }
}

/** Validates an untrusted plan (from a chatbot reply). Accepts a bare actions array too. */
export function parsePlan(input: unknown): ScenePlan {
  const actions = Array.isArray(input) ? input : isObj(input) && Array.isArray(input.actions) ? input.actions : null;
  if (!actions) throw new PlanFormatError('Expected a JSON object with an "actions" list.');
  if (isObj(input) && input.format !== undefined && input.format !== PLAN_FORMAT) throw new PlanFormatError(`Unknown format ${JSON.stringify(input.format)}.`);
  if (isObj(input) && typeof input.version === 'number' && input.version > PLAN_VERSION) throw new PlanFormatError(`Plan version ${input.version} is newer than this app supports (${PLAN_VERSION}).`);
  if (actions.length > MAX_ACTIONS) throw new PlanFormatError(`Too many actions (at most ${MAX_ACTIONS}).`);
  return { format: PLAN_FORMAT, version: PLAN_VERSION, actions: actions.map(checkAction) };
}

/**
 * Finds the plan in a chatbot reply: a ```json fenced block, or the first {...} or [...] span that parses.
 * Throws PlanFormatError when there is none.
 */
export function extractPlan(reply: string): ScenePlan {
  const candidates: string[] = [];
  for (const m of reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(m[1]);
  const first = reply.search(/[{[]/);
  if (first >= 0) {
    const close = reply[first] === '{' ? '}' : ']';
    candidates.push(reply.slice(first, reply.lastIndexOf(close) + 1));
  }
  let lastError: unknown = null;
  for (const c of candidates) {
    let json: unknown;
    try {
      json = JSON.parse(c);
    } catch (err) {
      lastError = err;
      continue;
    }
    return parsePlan(json);
  }
  throw new PlanFormatError(lastError ? `The reply's JSON does not parse: ${(lastError as Error).message}` : 'No JSON plan found in the reply.');
}

export function plan(actions: PlanAction[]): ScenePlan {
  return { format: PLAN_FORMAT, version: PLAN_VERSION, actions };
}
