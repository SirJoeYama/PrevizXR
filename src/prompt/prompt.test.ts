import { describe, expect, it } from 'vitest';
import { rotateVec } from '../model/math';
import { createScene, type SceneDoc } from '../model/scene';
import { applyPlan, type PlanContext } from './apply';
import { findCatalogItem } from './catalogSearch';
import { parseCommands, splitClauses } from './parser';
import { extractPlan, parsePlan, PlanFormatError } from './plan';

const ctx: PlanContext = { findItem: (q) => findCatalogItem(q), clipsOf: () => ['Dance', 'Wave_Hand', 'Jump'] };

/** Parses and applies a prompt the way the app does. */
function run(doc: SceneDoc, text: string) {
  const objectNames = () => doc.objects.map((o) => o.name.toLowerCase());
  const parsed = parseCommands(text, {
    isObject: (p) => {
      const n = p.toLowerCase();
      return objectNames().some((o) => o === n || o.startsWith(n) || o.replace(/\s+\d+$/, '') === n) || n === 'man' || n === 'woman';
    },
    isItem: (p) => !!findCatalogItem(p),
  });
  const result = applyPlan(doc, parsed.plan, ctx);
  return { ...parsed, result };
}

const obj = (doc: SceneDoc, name: string) => doc.objects.find((o) => o.name === name)!;
const forward = (doc: SceneDoc) => rotateVec(doc.camera.transform.rotation, [0, 0, -1]);

describe('catalog search', () => {
  it('finds items by key, title, synonym and plural', () => {
    expect(findCatalogItem('chair')?.key).toBe('chair');
    expect(findCatalogItem('chairs')?.key).toBe('chair');
    expect(findCatalogItem('sofa')?.key).toBe('couch');
    expect(findCatalogItem('Street lamp')?.key).toBe('street-lamp');
    expect(findCatalogItem('a red sports car')?.key).toBe('car');
    expect(findCatalogItem('spotlight')?.key).toBe('light-spot');
    expect(findCatalogItem('trees')?.key).toBe('tree');
    expect(findCatalogItem('flux capacitor')).toBeUndefined();
  });
});

describe('splitClauses', () => {
  it('splits sentences and "then"', () => {
    expect(splitClauses('Add a man. He walks to the door, then sits; push in')).toEqual(['Add a man', 'He walks to the door', 'sits', 'push in']);
  });
});

describe('plan validation', () => {
  it('accepts a valid plan and a bare action list', () => {
    expect(parsePlan({ format: 'previzxr.plan', version: 1, actions: [{ op: 'add', item: 'chair', at: [1, 2] }] }).actions).toHaveLength(1);
    expect(parsePlan([{ op: 'clear' }]).actions[0]).toEqual({ op: 'clear' });
  });
  it('rejects bad actions with the step number', () => {
    expect(() => parsePlan({ actions: [{ op: 'clear' }, { op: 'add' }] })).toThrow(/Action 2: item/);
    expect(() => parsePlan({ actions: [{ op: 'explode' }] })).toThrow(PlanFormatError);
    expect(() => parsePlan({ actions: [{ op: 'add', item: 'chair', at: [1e9, 0] }] })).toThrow(/at must be/);
  });
  it('extracts the JSON from a chatty reply', () => {
    const reply = 'Sure! Here is the plan:\n```json\n{"format":"previzxr.plan","version":1,"actions":[{"op":"add","item":"tree"}]}\n```\nEnjoy.';
    expect(extractPlan(reply).actions[0]).toMatchObject({ op: 'add', item: 'tree' });
    expect(extractPlan('{"actions":[{"op":"clear"}]}').actions).toHaveLength(1);
    expect(() => extractPlan('no json here')).toThrow(/No JSON/);
  });
});

describe('sets and objects', () => {
  it('builds a preset set', () => {
    const doc = createScene();
    const { result } = run(doc, 'build a street scene');
    expect(result.warnings).toEqual([]);
    expect(doc.objects.length).toBeGreaterThan(8);
    expect(doc.objects.some((o) => o.name.startsWith('Street lamp'))).toBe(true);
  });

  it('adds named and counted items, spaced apart', () => {
    const doc = createScene();
    const { unparsed, result } = run(doc, 'add a woman named Anna, two chairs and a table in the background');
    expect(unparsed).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(doc.objects.map((o) => o.name)).toEqual(['Anna', 'Chair', 'Chair 2', 'Table']);
    const [, a, b] = doc.objects;
    expect(Math.hypot(a.transform.position[0] - b.transform.position[0], a.transform.position[2] - b.transform.position[2])).toBeGreaterThanOrEqual(1.19);
    expect(obj(doc, 'Anna').kind).toBe('actor');
  });

  it('places next to and faces objects', () => {
    const doc = createScene();
    run(doc, 'add a car at 0 -2. put a man named Bob next to the car facing the camera');
    const bob = obj(doc, 'Bob');
    const car = obj(doc, 'Car');
    expect(Math.hypot(bob.transform.position[0] - car.transform.position[0], bob.transform.position[2] - car.transform.position[2])).toBeCloseTo(1.2, 1);
    // Bob is screen-right of the car (the default camera looks down -Z, so screen-right is +X).
    expect(bob.transform.position[0]).toBeGreaterThan(car.transform.position[0]);
  });

  it('removes and clears', () => {
    const doc = createScene();
    run(doc, 'add a tree and a boulder');
    run(doc, 'remove the tree');
    expect(doc.objects.map((o) => o.name)).toEqual(['Boulder']);
    run(doc, 'clear the scene');
    expect(doc.objects).toEqual([]);
  });

  it('warns about unknown items and names without failing the rest', () => {
    const doc = createScene();
    const r = applyPlan(doc, parsePlan([{ op: 'add', item: 'flux capacitor' }, { op: 'add', item: 'tree' }, { op: 'remove', target: 'Nobody' }]), ctx);
    expect(doc.objects).toHaveLength(1);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/Step 1.*flux capacitor/);
  });
});

describe('character movement', () => {
  it('walks to an object, stopping short', () => {
    const doc = createScene();
    run(doc, 'add a door at 4 -3. add a man named Bob at 0 0');
    const { result } = run(doc, 'Bob walks to the door');
    expect(result.warnings).toEqual([]);
    const bob = obj(doc, 'Bob');
    expect(bob.actor!.clip).toBe('walk');
    expect(bob.actor!.waypoints).toHaveLength(1);
    const w = bob.actor!.waypoints[0];
    expect(Math.hypot(w[0] - 4, w[2] + 3)).toBeCloseTo(0.9, 1);
  });

  it('runs through several places and sets a run speed', () => {
    const doc = createScene();
    run(doc, 'add a tree at -3 -3 and a boulder at 3 -3 and a woman named Anna at 0 1');
    run(doc, 'Anna runs to the tree and the boulder');
    const anna = obj(doc, 'Anna');
    expect(anna.actor!.clip).toBe('run');
    expect(anna.actor!.speed).toBe(3.5);
    expect(anna.actor!.waypoints).toHaveLength(2);
  });

  it('walks in camera-relative directions and circles', () => {
    const doc = createScene();
    run(doc, 'add a man named Bob at 0 0');
    run(doc, 'Bob walks left 2 meters');
    expect(obj(doc, 'Bob').actor!.waypoints[0][0]).toBeCloseTo(-2);
    run(doc, 'Bob walks in a circle');
    expect(obj(doc, 'Bob').actor!.loop).toBe(true);
    expect(obj(doc, 'Bob').actor!.waypoints.length).toBe(7);
  });

  it('enters from the left and exits right', () => {
    const doc = createScene();
    run(doc, 'add a man named Bob');
    run(doc, 'Bob enters from the left');
    const bob = obj(doc, 'Bob');
    expect(bob.transform.position[0]).toBeLessThan(-5);
    expect(bob.actor!.waypoints).toHaveLength(1);
  });

  it('sits, stands and plays library clips; pronouns follow the last subject', () => {
    const doc = createScene();
    run(doc, 'add a couch at 0 -2 and a man named Bob at 2 0');
    run(doc, 'Bob sits on the couch');
    expect(obj(doc, 'Bob').actor!.clip).toBe('sit');
    run(doc, 'Bob dances');
    expect(obj(doc, 'Bob').actor!.clip).toBe('Dance');
    const { result } = run(doc, 'Bob waves');
    expect(result.warnings).toEqual([]);
    expect(obj(doc, 'Bob').actor!.clip).toBe('Wave_Hand');
    run(doc, 'Bob stands still');
    expect(obj(doc, 'Bob').actor!.clip).toBe('idle');
    run(doc, 'Bob walks to the couch, then he sits');
    expect(obj(doc, 'Bob').actor!.clip).toBe('sit');
  });
});

describe('camera', () => {
  it('frames a close-up on an actor from the camera side', () => {
    const doc = createScene();
    run(doc, 'add a man named Bob at 0 0');
    const { result } = run(doc, 'close-up on Bob');
    expect(result.warnings).toEqual([]);
    const cam = doc.camera.transform.position;
    expect(cam[2]).toBeGreaterThan(0); // stays on the camera's side (+Z)
    expect(Math.hypot(cam[0], cam[2])).toBeLessThan(2.5);
    expect(doc.camera.lens.focalLength).toBe(65);
    const f = forward(doc);
    expect(f[2]).toBeLessThan(-0.9); // looking at Bob
  });

  it('shoots low angle and over the shoulder', () => {
    const doc = createScene();
    run(doc, 'add a man named Bob at -1 0 and a woman named Anna at 1 -1');
    run(doc, 'low angle wide shot of Anna');
    expect(doc.camera.transform.position[1]).toBeLessThan(0.5);
    expect(forward(doc)[1]).toBeGreaterThan(0); // looking up
    run(doc, "over Bob's shoulder on Anna");
    const p = doc.camera.transform.position;
    // Behind Bob, as seen from Anna.
    expect(p[0]).toBeLessThan(-1);
  });

  it('builds chained camera moves as keyframes', () => {
    const doc = createScene();
    run(doc, 'add a man named Bob at 0 0');
    const { result, unparsed } = run(doc, 'slow push in on Bob over 6 seconds, then pan left 20 degrees');
    expect(unparsed).toEqual([]);
    expect(result.warnings).toEqual([]);
    const keys = doc.camera.keyframes;
    expect(keys.map((k) => k.time)).toEqual([0, 6, 10]);
    expect(keys[1].position[2]).toBeLessThan(keys[0].position[2]);
  });

  it('orbits a subject, cranes, trucks and zooms', () => {
    const doc = createScene();
    run(doc, 'add a table named Table at 0 0');
    run(doc, 'orbit around the table 180 degrees');
    const keys = doc.camera.keyframes;
    expect(keys.length).toBe(7);
    const last = keys[keys.length - 1].position;
    expect(last[2]).toBeLessThan(-3); // on the far side
    run(doc, 'crane up 2m');
    expect(doc.camera.keyframes[1].position[1]).toBeCloseTo(3.6);
    run(doc, 'truck right');
    expect(doc.camera.keyframes[1].position[0]).toBeCloseTo(2);
    run(doc, 'zoom in to 85mm');
    expect(doc.camera.keyframes[1].focalLength).toBe(85);
  });

  it('follows a walking actor', () => {
    const doc = createScene();
    run(doc, 'add a man named Bob at 0 0');
    run(doc, 'Bob walks right 4 meters');
    const { result } = run(doc, 'follow Bob');
    expect(result.warnings).toEqual([]);
    const keys = doc.camera.keyframes;
    expect(keys.length).toBeGreaterThan(2);
    expect(keys[keys.length - 1].position[0]).toBeGreaterThan(3);
  });

  it('sets the lens and clears the path', () => {
    const doc = createScene();
    run(doc, 'push in');
    expect(doc.camera.keyframes).toHaveLength(2);
    run(doc, 'use an 85mm lens');
    expect(doc.camera.lens.focalLength).toBe(85);
    expect(doc.camera.keyframes).toHaveLength(2);
    run(doc, 'remove the camera path');
    expect(doc.camera.keyframes).toHaveLength(0);
  });
});

describe('one prompt, many steps', () => {
  it('knows objects added earlier in the same prompt', () => {
    const doc = createScene();
    const parsed = parseCommands('Build a street scene. Add a woman named Maya on the left. Maya walks to the bench. Wide shot of Maya, then slow push in on Maya over 6 seconds', {
      isObject: () => false,
      isItem: (p) => !!findCatalogItem(p),
    });
    expect(parsed.unparsed).toEqual([]);
    const r = applyPlan(doc, parsed.plan, ctx);
    expect(r.warnings).toEqual([]);
    expect(doc.objects.filter((o) => o.name.startsWith('Bench'))).toHaveLength(1);
    expect(obj(doc, 'Maya').actor!.waypoints).toHaveLength(1);
    expect(r.notes).toContain('Camera: wide shot of Maya, 24 mm');
    expect(doc.camera.keyframes.map((k) => k.time)).toEqual([0, 6]);
  });
});

describe('unparsed input', () => {
  it('reports clauses it does not understand', () => {
    const doc = createScene();
    const { unparsed } = run(doc, 'make it feel lonely');
    expect(unparsed).toEqual(['make it feel lonely']);
  });
});
