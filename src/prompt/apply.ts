/**
 * Carries out a ScenePlan on a SceneDoc (mutating it). Pure: no Three.js and no Editor, so callers apply it to a
 * clone and commit the result as one undo step. Actions that can't be carried out are skipped with a warning.
 */

import { spawnObject, type Spawnable } from '../app/spawn';
import { clampFocal, horizontalFovDeg, verticalFovDeg } from '../camera/lens';
import { nextIdColor } from '../model/idColors';
import { lookRotation, multiplyQuat, quatFromYaw, rotateVec } from '../model/math';
import { objectPoseAt, yawBetween } from '../model/motion';
import {
  addWaypoint,
  CAMERA_ID,
  clearWaypoints,
  clipSpeed,
  createId,
  defaultActorSettings,
  editPath,
  isBasicClip,
  isTravelClip,
  type AssetRef,
  type CameraKey,
  type Quat,
  type SceneDoc,
  type SceneObject,
  type Vec3,
} from '../model/scene';
import type { CameraMoveKind, Facing, Place, PlanAction, ScenePlan, ShotAngle, ShotSize, Side } from './plan';

export interface PlanContext {
  /** Catalog lookup by key, title or a common word ("sofa", "woman"). */
  findItem(query: string): Spawnable | undefined;
  /** An actor's own clips beyond the basic ones (Mesh2Motion sets, animated models). */
  clipsOf?(asset: AssetRef): readonly string[];
  /** The selected object, for "it", "the selection". */
  selectedId?: string | null;
}

export interface PlanResult {
  /** Something in the document changed. */
  changed: boolean;
  /** Short lines describing what was done. */
  notes: string[];
  /** Actions that were skipped, and why. */
  warnings: string[];
  /** The object the plan last touched, to select afterwards. */
  lastId: string | null;
}

/** Default length of a camera move (s). */
export const MOVE_SECONDS = 4;
/** Where walkers stop short of an object they walk to (m). */
const ARRIVE_GAP = 0.9;
/** Default gap when placing something next to an object (m). */
const NEAR_GAP = 1.2;
/** Clearance kept between automatically placed objects (m). */
const SPACING = 1.2;
const STAGE_DEPTH = 4;
const PRONOUNS = new Set(['it', 'him', 'her', 'them', 'he', 'she', 'they', 'this', 'that', 'selected', 'selection', 'the selection']);
const STAGE_AREAS = new Set(['left', 'right', 'center', 'centre', 'middle', 'background', 'foreground', 'stage', 'origin', 'offscreen left', 'offscreen right']);

/** Visible frame height (m) and a typical focal length per shot size. */
const SHOT_SIZES: Record<ShotSize, { height: number; focal: number; lookY: number }> = {
  'extreme-wide': { height: 20, focal: 18, lookY: 1.2 },
  wide: { height: 6, focal: 24, lookY: 1.1 },
  full: { height: 2.3, focal: 35, lookY: 0.95 },
  medium: { height: 1.1, focal: 40, lookY: 1.3 },
  close: { height: 0.5, focal: 65, lookY: 1.55 },
  'extreme-close': { height: 0.2, focal: 100, lookY: 1.6 },
};

interface Pose {
  p: Vec3;
  q: Quat;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const round = (v: Vec3): Vec3 => [r3(v[0]), r3(v[1]), r3(v[2])];
const add3 = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
const floorDist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
/** Horizontal unit vector, or `fallback` for (near-)vertical vectors. */
function flat(v: Vec3, fallback: Vec3 = [0, 0, -1]): Vec3 {
  const l = Math.hypot(v[0], v[2]);
  return l < 1e-6 ? fallback : [v[0] / l, 0, v[2] / l];
}
const deg = (d: number) => (d * Math.PI) / 180;
const norm = (s: string) => s.trim().toLowerCase().replace(/^(the|a|an)\s+/, '');

class PlanError extends Error {}

/** Applies `plan` to `doc` in place. */
export function applyPlan(doc: SceneDoc, plan: ScenePlan, ctx: PlanContext): PlanResult {
  const run = new PlanRun(doc, ctx);
  plan.actions.forEach((a, i) => {
    try {
      run.action(a);
    } catch (err) {
      if (!(err instanceof PlanError)) throw err;
      run.result.warnings.push(`Step ${i + 1} (${a.op}): ${err.message}`);
    }
  });
  return run.result;
}

class PlanRun {
  readonly result: PlanResult = { changed: false, notes: [], warnings: [], lastId: null };
  /** Camera path being built by cameraMove actions (null until the first move). */
  private shot: CameraKey[] | null = null;

  constructor(
    private readonly doc: SceneDoc,
    private readonly ctx: PlanContext,
  ) {
    this.result.lastId = ctx.selectedId && ctx.selectedId !== CAMERA_ID ? ctx.selectedId : null;
  }

  action(a: PlanAction): void {
    switch (a.op) {
      case 'clear':
        this.doc.objects = [];
        this.doc.camera.keyframes = [];
        this.shot = null;
        this.result.lastId = null;
        this.note('Cleared the scene');
        return;
      case 'add':
        return this.add(a);
      case 'move': {
        const obj = this.target(a.target);
        if (a.at !== undefined) {
          const p = this.place(a.at, obj.transform.position, obj);
          obj.transform.position = round([p[0], obj.actor ? 0 : a.at instanceof Array && a.at.length === 3 ? p[1] : obj.transform.position[1], p[2]]);
        }
        if (a.face !== undefined) obj.transform.rotation = quatFromYaw(this.yawToward(obj.transform.position, a.face));
        if (a.scale !== undefined) obj.transform.scale = [a.scale, a.scale, a.scale];
        this.touch(obj, `Moved ${obj.name}`);
        return;
      }
      case 'remove': {
        const obj = this.target(a.target);
        this.doc.objects = this.doc.objects.filter((o) => o !== obj);
        if (this.result.lastId === obj.id) this.result.lastId = null;
        this.note(`Removed ${obj.name}`);
        return;
      }
      case 'path':
        return this.path(a);
      case 'circle':
        return this.circle(a);
      case 'clip': {
        const obj = this.target(a.target);
        if (!obj.actor) throw new PlanError(`${obj.name} is not a character`);
        obj.actor.clip = this.clipFor(obj, a.clip);
        this.touch(obj, `${obj.name} plays ${obj.actor.clip}`);
        return;
      }
      case 'camera':
        return this.camera(a);
      case 'cameraMove':
        return this.cameraMove(a.move, a);
      case 'shot': {
        const keys = [...a.keys].sort((x, y) => x.time - y.time);
        let focal = this.doc.camera.lens.focalLength;
        this.shot = keys.map((k) => {
          focal = k.focal !== undefined ? clampFocal(k.focal) : focal;
          return { time: k.time, position: round(k.at), rotation: lookRotation(k.at, this.lookPoint(k.lookAt)), focalLength: focal };
        });
        this.commitShot();
        this.note(`Camera path with ${keys.length} keys`);
        return;
      }
      case 'clearShot':
        this.doc.camera.keyframes = [];
        this.shot = null;
        this.note('Removed the camera path');
        return;
    }
  }

  // ── Objects ────────────────────────────────────────────────────────────────

  private add(a: Extract<PlanAction, { op: 'add' }>): void {
    const item = this.ctx.findItem(a.item);
    if (!item) throw new PlanError(`no catalog item matches "${a.item}"`);
    const count = Math.round(a.count ?? 1);
    for (let n = 0; n < count; n++) {
      let p: Vec3;
      // Explicit coordinates are kept; stage areas and "next to" find the nearest free spot.
      if (a.at === undefined) p = this.freeSpot(this.stage().center);
      else if (Array.isArray(a.at)) p = count > 1 ? this.freeSpot(this.place(a.at, null, null)) : this.place(a.at, null, null);
      else p = this.freeSpot(this.place(a.at, null, null));
      const yaw = this.yawToward(p, a.face ?? 'camera');
      const name = a.name && count > 1 ? `${a.name} ${n + 1}` : a.name;
      const obj = spawnObject(item, [p[0], item.kind === 'actor' ? 0 : p[1], p[2]], yaw, this.doc.objects, name);
      if (item.kind === 'light' && Array.isArray(a.at) && a.at.length === 3) obj.transform.position[1] = a.at[1];
      obj.transform.position = round(obj.transform.position);
      if (a.scale !== undefined) obj.transform.scale = [a.scale, a.scale, a.scale];
      if (obj.light) {
        if (a.color) obj.light.color = a.color;
        if (a.intensity !== undefined) obj.light.intensity = a.intensity;
      }
      const full: SceneObject = { ...obj, id: createId(), color: nextIdColor(this.doc.objects.map((o) => o.color)) };
      if (full.kind === 'actor') full.actor = defaultActorSettings();
      this.doc.objects.push(full);
      if (a.clip && full.actor) full.actor.clip = this.clipFor(full, a.clip);
      this.touch(full, `Added ${full.name}`);
    }
  }

  private path(a: Extract<PlanAction, { op: 'path' }>): void {
    const obj = this.target(a.target);
    const path = editPath(obj);
    if (!a.append) clearWaypoints(obj);
    let prev: Vec3 = path.waypoints.length ? path.waypoints[path.waypoints.length - 1] : obj.transform.position;
    for (const to of a.to) {
      const p = this.place(to, prev, obj, true);
      if (floorDist(p, prev) < 0.05) continue;
      addWaypoint(obj, p[0], p[2]);
      prev = p;
    }
    if (!path.waypoints.length) throw new PlanError(`${obj.name} is already there`);
    if (a.loop !== undefined) path.loop = a.loop;
    this.setTravel(obj, a.clip, a.speed);
    this.touch(obj, `${obj.name} ${obj.actor ? obj.actor.clip + 's' : 'moves'} through ${path.waypoints.length} point${path.waypoints.length > 1 ? 's' : ''}`);
  }

  private circle(a: Extract<PlanAction, { op: 'circle' }>): void {
    const obj = this.target(a.target);
    const start = obj.transform.position;
    const centre = a.around !== undefined ? this.lookPoint(a.around) : add3(start, [0, 0, -(a.radius ?? 2)]);
    const offset = flat(sub3(start, centre), [0, 0, 1]);
    const radius = a.radius ?? (floorDist(start, centre) > 0.3 ? floorDist(start, centre) : 2);
    const angle0 = Math.atan2(offset[0], offset[2]);
    const at = (k: number): Vec3 => [centre[0] + Math.sin(angle0 + k) * radius, 0, centre[2] + Math.cos(angle0 + k) * radius];
    const first = at(0);
    obj.transform.position = round([first[0], obj.actor ? 0 : start[1], first[2]]);
    clearWaypoints(obj);
    const steps = 8;
    for (let k = 1; k < steps; k++) {
      const p = at((k / steps) * Math.PI * 2);
      addWaypoint(obj, p[0], p[2]);
    }
    editPath(obj).loop = true;
    this.setTravel(obj, a.clip, a.speed);
    this.touch(obj, `${obj.name} circles (${radius.toFixed(1)} m radius)`);
  }

  /** Clip and speed for an object that has just been given a path. */
  private setTravel(obj: SceneObject, clip: string | undefined, speed: number | undefined): void {
    const path = editPath(obj);
    if (obj.actor) {
      let chosen: string | null = null;
      if (clip) {
        try {
          chosen = this.clipFor(obj, clip);
        } catch (err) {
          if (!(err instanceof PlanError)) throw err;
          this.result.warnings.push(`${err.message}; walking instead`);
        }
      }
      if (chosen) obj.actor.clip = chosen;
      else if (!isTravelClip(obj.actor.clip)) obj.actor.clip = 'walk';
      path.speed = speed ?? clipSpeed(obj.actor.clip) ?? path.speed;
    } else if (speed !== undefined) {
      path.speed = speed;
    }
  }

  /** A clip the actor can play: a basic clip, or the closest of its own clips. */
  private clipFor(obj: SceneObject, clip: string): string {
    const c = clip.trim();
    const lower = c.toLowerCase();
    if (isBasicClip(lower)) return lower;
    const own = this.ctx.clipsOf?.(obj.asset) ?? [];
    const exact = own.find((n) => n === c) ?? own.find((n) => n.toLowerCase() === lower);
    if (exact) return exact;
    // "dances" finds "Dance", "waving" finds "Wave_Hand".
    const stems = lower.split(/[\s_-]+/).filter(Boolean).map((w) => (w.length > 4 ? w.replace(/(ing|es|s|e)$/, '') : w));
    const loose = own.find((n) => stems.every((w) => n.toLowerCase().includes(w)));
    if (loose) return loose;
    if (/sit/.test(lower)) return 'sit';
    if (/run|sprint|jog|dash/.test(lower)) return 'run';
    if (/walk|stroll|step|pace/.test(lower)) return 'walk';
    if (/idle|stand|wait|still/.test(lower)) return 'idle';
    throw new PlanError(`${obj.name} has no clip like "${clip}"${own.length ? ` (it has ${own.slice(0, 8).join(', ')}${own.length > 8 ? '…' : ''})` : ''}`);
  }

  // ── Camera ─────────────────────────────────────────────────────────────────

  private camera(a: Extract<PlanAction, { op: 'camera' }>): void {
    const cam = this.doc.camera;
    if (a.focal !== undefined) cam.lens.focalLength = clampFocal(a.focal);
    let label = a.focal !== undefined ? `Lens: ${cam.lens.focalLength} mm` : '';
    const moves = a.frame !== undefined || a.size !== undefined || a.angle !== undefined || a.side !== undefined || a.over !== undefined || a.at !== undefined || a.lookAt !== undefined;
    if (a.over !== undefined) {
      const over = this.target(a.over);
      const subject = a.frame === undefined ? this.defaultSubjects().find((o) => o !== over) : this.target([a.frame].flat()[0]);
      if (!subject || subject === over) throw new PlanError('an over-the-shoulder shot needs a subject other than the shoulder');
      const pose = this.overShoulder(over, subject, a.side, a.focal);
      cam.transform.position = pose.p;
      cam.transform.rotation = pose.q;
      label = `Camera: over ${over.name}'s shoulder on ${subject.name}, ${cam.lens.focalLength} mm`;
    } else if (a.frame !== undefined || a.size !== undefined || a.angle !== undefined || a.side !== undefined) {
      const subjects = a.frame === undefined ? this.defaultSubjects() : (Array.isArray(a.frame) ? a.frame : [a.frame]).map((n) => this.target(n));
      const pose = this.frame(subjects, a.size ?? 'medium', a.angle ?? 'eye', a.side, a.focal);
      cam.transform.position = pose.p;
      cam.transform.rotation = pose.q;
      label = `Camera: ${a.angle && a.angle !== 'eye' ? a.angle + ' angle ' : ''}${a.size ?? 'medium'} shot of ${subjects.map((o) => o.name).join(' and ')}, ${cam.lens.focalLength} mm`;
    }
    if (a.at !== undefined) cam.transform.position = round(a.at);
    if (a.lookAt !== undefined) cam.transform.rotation = lookRotation(cam.transform.position, this.lookPoint(a.lookAt));
    if ((a.at !== undefined || a.lookAt !== undefined) && !label.startsWith('Camera')) label = 'Placed the camera';
    cam.transform.scale = [1, 1, 1];
    if (moves) {
      if (cam.keyframes.length) this.note('Removed the camera path (the camera is static)');
      cam.keyframes = [];
      this.shot = null;
    }
    this.changed();
    if (label) this.note(label);
  }

  /** Behind `over`, offset to one side, looking past its shoulder at `subject`'s face. */
  private overShoulder(over: SceneObject, subject: SceneObject, side: Side | undefined, focal: number | undefined): Pose {
    this.doc.camera.lens.focalLength = clampFocal(focal ?? 50);
    const a = this.subjectPoint(over, 1.5);
    const b = this.subjectPoint(subject, 1.55);
    const back = flat(sub3(a, b), [0, 0, 1]);
    const right: Vec3 = [back[2], 0, -back[0]]; // the viewer's right, looking along -back
    const s = side === 'left' ? -1 : 1;
    const p = round([a[0] + back[0] * 0.9 + right[0] * 0.45 * s, a[1] + 0.12, a[2] + back[2] * 0.9 + right[2] * 0.45 * s]);
    return { p, q: lookRotation(p, b) };
  }

  /** Camera pose framing `subjects` at a shot size and angle. Sets the lens's focal length. */
  private frame(subjects: SceneObject[], size: ShotSize, angle: ShotAngle, side: Side | undefined, focal: number | undefined): Pose {
    const cam = this.doc.camera;
    const spec = SHOT_SIZES[size];
    cam.lens.focalLength = clampFocal(focal ?? spec.focal);
    const { sensor, aspect, focalLength } = cam.lens;
    const pts = subjects.map((o) => this.subjectPoint(o, spec.lookY));
    const centre: Vec3 = [0, 0, 0];
    for (const p of pts) for (let i = 0; i < 3; i++) centre[i] += p[i] / pts.length;
    const spread = pts.reduce((m, p) => Math.max(m, floorDist(p, centre) * 2), 0);
    const vHalf = Math.tan(deg(verticalFovDeg(focalLength, sensor, aspect)) / 2);
    const hHalf = Math.tan(deg(horizontalFovDeg(focalLength, sensor, aspect)) / 2);
    const dist = Math.max(spec.height / 2 / vHalf, spread ? (spread * 1.4) / 2 / hHalf : 0, 0.4);

    // Direction from the subject toward the camera.
    let dir = flat(sub3(cam.transform.position, centre), [0, 0, 1]);
    const lead = subjects.length === 1 ? subjects[0] : null;
    if (side) {
      const front = lead ? flat(rotateVec(lead.transform.rotation, [0, 0, 1]), dir) : dir;
      const right: Vec3 = [dir[2], 0, -dir[0]]; // screen-right of the current view
      dir = side === 'front' ? front : side === 'behind' ? [-front[0], 0, -front[2]] : side === 'left' ? [-right[0], 0, -right[2]] : right;
    }
    let height = size === 'wide' || size === 'extreme-wide' ? Math.max(1.6, centre[1]) : centre[1];
    if (angle === 'low') height = 0.35;
    if (angle === 'high') height = centre[1] + dist * 0.7;
    if (angle === 'overhead') {
      const p = round(add3(add3(centre, [0, dist, 0]), dir, 0.05));
      return { p, q: lookRotation(p, centre) };
    }
    const dy = height - centre[1];
    const horiz = Math.abs(dy) < dist ? Math.sqrt(dist * dist - dy * dy) : dist * 0.5;
    const p = round([centre[0] + dir[0] * horiz, height, centre[2] + dir[2] * horiz]);
    return { p, q: lookRotation(p, centre) };
  }

  private cameraMove(move: CameraMoveKind, a: Extract<PlanAction, { op: 'cameraMove' }>): void {
    const cam = this.doc.camera;
    if (!this.shot) this.shot = [{ time: 0, position: [...cam.transform.position], rotation: [...cam.transform.rotation], focalLength: cam.lens.focalLength }];
    const last = this.shot[this.shot.length - 1];
    const t0 = last.time;
    const dur = a.duration ?? MOVE_SECONDS;
    const fwd = rotateVec(last.rotation, [0, 0, -1]);
    const right = flat(rotateVec(last.rotation, [1, 0, 0]), [1, 0, 0]);
    // "push in on it" with nothing selected pushes straight ahead.
    const subject = a.target && !(PRONOUNS.has(norm(a.target)) && !this.result.lastId && move !== 'follow') ? this.target(a.target) : null;
    const focus = subject ? this.subjectPoint(subject) : add3(last.position, fwd, STAGE_DEPTH);
    const key = (time: number, p: Vec3, q: Quat, focal = last.focalLength): CameraKey => ({ time: Math.round(time * 100) / 100, position: round(p), rotation: q, focalLength: clampFocal(focal) });
    const push = (k: CameraKey) => this.shot!.push(k);
    let label: string = move;

    switch (move) {
      case 'dolly': {
        const toFocus = sub3(focus, last.position);
        const d = len3(toFocus);
        const amount = a.amount ?? (subject ? d * 0.45 : 1.5);
        const dir = subject ? ([toFocus[0] / d, toFocus[1] / d, toFocus[2] / d] as Vec3) : flat(fwd);
        const p = add3(last.position, dir, subject ? Math.min(amount, d - 0.4) : amount);
        push(key(t0 + dur, p, subject ? lookRotation(p, focus) : last.rotation));
        label = amount >= 0 ? 'dolly in' : 'dolly out';
        break;
      }
      case 'truck': {
        const p = add3(last.position, right, a.amount ?? 2);
        push(key(t0 + dur, p, subject ? lookRotation(p, focus) : last.rotation));
        label = `truck ${(a.amount ?? 2) >= 0 ? 'right' : 'left'}`;
        break;
      }
      case 'pedestal': {
        const p = add3(last.position, [0, 1, 0], a.amount ?? 1.5);
        if (p[1] < 0.1) p[1] = 0.1;
        push(key(t0 + dur, p, subject ? lookRotation(p, focus) : last.rotation));
        label = (a.amount ?? 1.5) >= 0 ? 'crane up' : 'crane down';
        break;
      }
      case 'pan': {
        const q = subject ? lookRotation(last.position, focus) : multiplyQuat(quatFromYaw(-deg(a.amount ?? 30)), last.rotation);
        push(key(t0 + dur, last.position, q));
        label = subject ? `pan to ${subject.name}` : `pan ${(a.amount ?? 30) >= 0 ? 'right' : 'left'}`;
        break;
      }
      case 'tilt': {
        const t = deg(a.amount ?? 15);
        push(key(t0 + dur, last.position, multiplyQuat(last.rotation, [Math.sin(t / 2), 0, 0, Math.cos(t / 2)])));
        label = `tilt ${(a.amount ?? 15) >= 0 ? 'up' : 'down'}`;
        break;
      }
      case 'zoom': {
        const focal = a.focal ?? last.focalLength + (a.amount ?? 25);
        push(key(t0 + dur, last.position, last.rotation, focal));
        label = `zoom to ${clampFocal(focal)} mm`;
        break;
      }
      case 'orbit': {
        const total = deg(a.amount ?? 90);
        const steps = Math.max(1, Math.ceil(Math.abs(total) / deg(30)));
        const off = sub3(last.position, focus);
        for (let s = 1; s <= steps; s++) {
          const th = (total * s) / steps;
          const p: Vec3 = [focus[0] + off[0] * Math.cos(th) + off[2] * Math.sin(th), last.position[1], focus[2] - off[0] * Math.sin(th) + off[2] * Math.cos(th)];
          push(key(t0 + (dur * s) / steps, p, lookRotation(p, focus)));
        }
        label = `orbit ${Math.round(a.amount ?? 90)}°${subject ? ` around ${subject.name}` : ''}`;
        break;
      }
      case 'dolly-zoom': {
        const toFocus = sub3(focus, last.position);
        const d0 = len3(toFocus);
        const d1 = a.focal !== undefined ? (d0 * a.focal) / last.focalLength : Math.max(0.5, d0 - (a.amount ?? d0 * 0.5));
        const p = add3(last.position, toFocus, (d0 - d1) / d0);
        push(key(t0 + dur, p, lookRotation(p, focus), (last.focalLength * d1) / d0));
        label = 'dolly zoom';
        break;
      }
      case 'follow': {
        if (!subject) throw new PlanError('follow needs a target');
        const off = sub3(last.position, this.subjectPoint(subject));
        const sampled = pathTimes(subject, a.duration);
        if (sampled.length < 2) throw new PlanError(`${subject.name} has no path to follow`);
        for (const t of sampled.slice(1)) {
          const look = this.subjectPoint(subject, undefined, objectPoseAt(subject, t).p);
          const p = add3(look, off);
          push(key(t0 + t, p, lookRotation(p, look)));
        }
        label = `follow ${subject.name}`;
        break;
      }
    }
    this.commitShot();
    this.note(`Camera: ${label} (${dur.toFixed(1)} s)`);
  }

  /** Writes the shot being built to the camera path and puts the camera at its first key. */
  private commitShot(): void {
    if (!this.shot) return;
    const cam = this.doc.camera;
    cam.keyframes = this.shot.map((k) => ({ ...k, position: [...k.position], rotation: [...k.rotation] }));
    const first = this.shot[0];
    cam.transform = { position: [...first.position], rotation: [...first.rotation], scale: [1, 1, 1] };
    cam.lens.focalLength = first.focalLength;
    this.changed();
  }

  // ── Places and names ───────────────────────────────────────────────────────

  /** The object a name refers to. */
  private target(name: string): SceneObject {
    const n = norm(name);
    if (PRONOUNS.has(n)) {
      const last = this.result.lastId ? this.doc.objects.find((o) => o.id === this.result.lastId) : undefined;
      if (last) return last;
      throw new PlanError(`"${name}" refers to nothing yet: name the object`);
    }
    const found = this.findObject(n);
    if (!found) throw new PlanError(`no object named "${name}"`);
    return found;
  }

  private findObject(n: string): SceneObject | undefined {
    return findObjectByName(this.doc.objects, n);
  }

  /** The point to look at for a place: an object's chest or head, or the place itself. */
  private lookPoint(place: Place): Vec3 {
    if (typeof place === 'string') {
      const n = norm(place);
      if (n === 'camera') return [...this.doc.camera.transform.position];
      const obj = PRONOUNS.has(n) ? this.target(place) : this.findObject(n);
      if (obj) return this.subjectPoint(obj);
      if (!STAGE_AREAS.has(n)) throw new PlanError(`no object or place named "${place}"`);
    }
    const p = this.place(place, null, null);
    return Array.isArray(place) && place.length === 3 ? p : [p[0], Math.max(p[1], 1), p[2]];
  }

  /** Where to aim at an object: head height for characters (`lookY` overrides), the middle of props. */
  private subjectPoint(obj: SceneObject, lookY?: number, at: Vec3 = obj.transform.position): Vec3 {
    const s = obj.transform.scale[1];
    if (obj.kind === 'light') return [...at];
    const y = obj.kind === 'actor' ? (lookY ?? 1.45) * s : Math.min(lookY ?? 0.6, 0.6) * s;
    return [at[0], at[1] + y, at[2]];
  }

  /**
   * Resolves a place to a point. A bare object name means next to it (or, when `arrive` is set for a walker,
   * just short of it on the way from `from`).
   */
  private place(place: Place, from: Vec3 | null, self: SceneObject | null, arrive = false): Vec3 {
    if (Array.isArray(place)) return place.length === 2 ? [place[0], 0, place[1]] : [...place];
    const stage = this.stage();
    if (typeof place === 'string') {
      const n = norm(place);
      if (n === 'camera') {
        const c = this.doc.camera.transform.position;
        return [c[0], 0, c[2]];
      }
      const obj = PRONOUNS.has(n) ? this.target(place) : this.findObject(n);
      if (obj && obj !== self) {
        const p = obj.transform.position;
        if (arrive && from) {
          const d = floorDist(from, p);
          const dir = flat(sub3(p, from));
          return d > ARRIVE_GAP ? [p[0] - dir[0] * ARRIVE_GAP, 0, p[2] - dir[2] * ARRIVE_GAP] : [from[0], 0, from[2]];
        }
        return this.place({ near: obj.name, side: 'right' }, from, self);
      }
      switch (n) {
        case 'left':
          return add3(stage.center, stage.right, -2);
        case 'right':
          return add3(stage.center, stage.right, 2);
        case 'offscreen left':
          return add3(stage.center, stage.right, -7);
        case 'offscreen right':
          return add3(stage.center, stage.right, 7);
        case 'background':
          return add3(stage.center, stage.forward, 3);
        case 'foreground':
          return add3(stage.center, stage.forward, -1.5);
        case 'center':
        case 'centre':
        case 'middle':
        case 'stage':
          return stage.center;
        case 'origin':
          return [0, 0, 0];
      }
      throw new PlanError(`no object or place named "${place}"`);
    }
    const obj = this.target(place.near);
    const p = obj.transform.position;
    const gap = place.dist ?? NEAR_GAP;
    const toCam = flat(sub3(this.doc.camera.transform.position, p), [0, 0, 1]);
    const right: Vec3 = [toCam[2], 0, -toCam[0]]; // screen-right, seen from the camera
    const dir = { left: [-right[0], 0, -right[2]] as Vec3, right, front: toCam, behind: [-toCam[0], 0, -toCam[2]] as Vec3 }[place.side ?? 'right'];
    return [p[0] + dir[0] * gap, 0, p[2] + dir[2] * gap];
  }

  /** The floor area in front of the camera: its centre and screen-right / forward directions. */
  private stage(): { center: Vec3; right: Vec3; forward: Vec3 } {
    const { position, rotation } = this.doc.camera.transform;
    const forward = flat(rotateVec(rotation, [0, 0, -1]));
    const right: Vec3 = [-forward[2], 0, forward[0]];
    return { center: [position[0] + forward[0] * STAGE_DEPTH, 0, position[2] + forward[2] * STAGE_DEPTH], right, forward };
  }

  /** The nearest floor point to `seed` at least SPACING from every object (on a spiral). */
  private freeSpot(seed: Vec3): Vec3 {
    const taken = this.doc.objects.filter((o) => o.kind !== 'light').map((o) => o.transform.position);
    const free = (p: Vec3) => taken.every((q) => floorDist(p, q) >= SPACING);
    if (free(seed)) return [seed[0], 0, seed[2]];
    for (let k = 1; k < 200; k++) {
      const a = k * 2.4; // golden-angle spiral
      const r = SPACING * 0.6 * Math.sqrt(k);
      const p: Vec3 = [seed[0] + Math.cos(a) * r, 0, seed[2] + Math.sin(a) * r];
      if (free(p)) return p;
    }
    return [seed[0], 0, seed[2]];
  }

  private yawToward(p: Vec3, face: Facing): number {
    if (typeof face === 'number') return deg(face);
    const n = norm(face);
    if (n === 'camera') return yawBetween(p, this.doc.camera.transform.position);
    if (n === 'away' || n === 'away from camera') return yawBetween(p, this.doc.camera.transform.position) + Math.PI;
    const dirs: Record<string, number> = { north: 180, south: 0, east: 90, west: -90 };
    if (n in dirs) return deg(dirs[n]);
    const obj = this.target(face);
    return yawBetween(p, obj.transform.position);
  }

  /** What a shot frames when no subject is named: the last object touched, else every character. */
  private defaultSubjects(): SceneObject[] {
    const last = this.result.lastId ? this.doc.objects.find((o) => o.id === this.result.lastId) : undefined;
    if (last) return [last];
    const actors = this.doc.objects.filter((o) => o.kind === 'actor');
    if (actors.length) return actors;
    if (this.doc.objects.length) return this.doc.objects.filter((o) => o.kind !== 'light');
    throw new PlanError('the scene is empty: nothing to frame');
  }

  private touch(obj: SceneObject, note: string): void {
    this.result.lastId = obj.id;
    this.changed();
    this.note(note);
  }

  private changed(): void {
    this.result.changed = true;
  }

  private note(s: string): void {
    this.result.notes.push(s);
    this.result.changed = true;
  }
}

/**
 * The object a name refers to: exact name, then (newest first) the name without its number ("chair" → "Chair 2"),
 * a name prefix, the asset's title or id, a whole word of the name, and finally the singular ("chairs").
 */
export function findObjectByName<T extends Pick<SceneObject, 'name' | 'asset'>>(objects: readonly T[], phrase: string): T | undefined {
  const n = norm(phrase);
  if (!n) return undefined;
  const lower = (o: T) => o.name.toLowerCase();
  const title = (o: T) => ('title' in o.asset ? o.asset.title : o.asset.source === 'bundled' || o.asset.source === 'primitive' || o.asset.source === 'light' ? o.asset.id : '').toLowerCase();
  const word = new RegExp(`\b${escapeRegExp(n)}\b`);
  const recent = [...objects].reverse();
  return (
    objects.find((o) => lower(o) === n) ??
    recent.find((o) => lower(o).replace(/\s+\d+$/, '') === n) ??
    recent.find((o) => lower(o).startsWith(n)) ??
    recent.find((o) => title(o) === n || title(o).replace(/-/g, ' ') === n) ??
    recent.find((o) => word.test(lower(o))) ??
    (n.length > 3 && n.endsWith('s') ? findObjectByName(objects, n.slice(0, -1)) : undefined)
  );
}

/** Times (0, 0.5, 1, … s) until the object stops moving along its path, or up to `limit` seconds. */
function pathTimes(obj: SceneObject, limit?: number): number[] {
  const path = obj.actor ?? obj.motion;
  if (!path?.waypoints.length || path.speed <= 0) return [0];
  let length = 0;
  let prev = obj.transform.position;
  for (const w of path.waypoints) {
    length += floorDist(prev, w) + Math.abs(prev[1] - w[1]);
    prev = w;
  }
  const end = Math.min(limit ?? (length * 1.15) / path.speed, 60);
  const step = 1;
  const times: number[] = [];
  for (let t = 0; t < end; t += step) times.push(Math.round(t * 100) / 100);
  times.push(Math.round(end * 100) / 100);
  return times;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
