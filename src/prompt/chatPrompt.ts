/**
 * Builds the text a user pastes into any chatbot (Claude.ai, ChatGPT, …) to get a scene plan back without an API key:
 * the request, the current scene, the catalog and the plan format. The reply goes through extractPlan + applyPlan.
 */

import type { CatalogItem } from '../assets/catalog';
import { rotateVec } from '../model/math';
import { pathOf, type AssetRef, type SceneDoc } from '../model/scene';
import { PLAN_FORMAT, PLAN_VERSION } from './plan';

export interface ChatPromptOptions {
  items: readonly CatalogItem[];
  /** An actor's own clips beyond the basic ones. */
  clipsOf?: (asset: AssetRef) => readonly string[];
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const yawDeg = (q: readonly number[]) => {
  const f = rotateVec(q as [number, number, number, number], [0, 0, 1]);
  return Math.round((Math.atan2(f[0], f[2]) * 180) / Math.PI);
};

function itemKey(asset: AssetRef, items: readonly CatalogItem[]): string {
  const hit = items.find((i) => i.asset.source === asset.source && 'id' in i.asset && 'id' in asset && i.asset.id === asset.id);
  return hit?.key ?? ('title' in asset ? asset.title : asset.source);
}

/** One line per object: name, item, position, facing, clip and path. */
export function describeScene(doc: Readonly<SceneDoc>, opts: ChatPromptOptions): string {
  const lines: string[] = [];
  if (!doc.objects.length) lines.push('(the scene is empty)');
  for (const o of doc.objects) {
    const p = o.transform.position;
    let line = `- "${o.name}": ${o.kind}, item ${itemKey(o.asset, opts.items)}, at [${r1(p[0])}, ${r1(p[2])}]${p[1] > 0.05 ? ` height ${r1(p[1])}` : ''}, facing ${yawDeg(o.transform.rotation)}°`;
    if (o.actor) {
      line += `, clip ${o.actor.clip}`;
      const own = opts.clipsOf?.(o.asset) ?? [];
      if (own.length) line += ` (own clips: ${own.slice(0, 40).join(', ')}${own.length > 40 ? ', …' : ''})`;
    }
    const path = pathOf(o);
    if (path?.waypoints.length) line += `, path through ${path.waypoints.map((w) => `[${r1(w[0])}, ${r1(w[2])}]`).join(' ')} at ${path.speed} m/s${path.loop ? ' (loops)' : ''}`;
    lines.push(line);
  }
  const cam = doc.camera;
  const c = cam.transform.position;
  const f = rotateVec(cam.transform.rotation, [0, 0, -1]);
  lines.push(
    `- Camera at [${r1(c[0])}, ${r1(c[1])}, ${r1(c[2])}] looking along [${r1(f[0])}, ${r1(f[1])}, ${r1(f[2])}], ${cam.lens.focalLength} mm lens, ${cam.lens.sensor} sensor, ${cam.lens.aspect}` +
      (cam.keyframes.length ? `, camera path with ${cam.keyframes.length} keys over ${r1(cam.keyframes[cam.keyframes.length - 1].time)} s` : ', no camera path'),
  );
  return lines.join('\n');
}

function catalogText(items: readonly CatalogItem[]): string {
  const groups = new Map<string, string[]>();
  for (const i of items) {
    // Mesh2Motion props are weapons and tools; list them under their own heading.
    const group = i.kind === 'actor' ? (i.category === 'animals' ? 'Animals (actors)' : 'Characters (actors)') : i.kind === 'light' ? 'Lights' : i.key.startsWith('m2m-prop/') ? 'Hand props (weapons, tools)' : 'Props and set pieces';
    const list = groups.get(group) ?? [];
    list.push(i.key === i.title.toLowerCase() ? i.key : `${i.key} (${i.title})`);
    groups.set(group, list);
  }
  return [...groups].map(([g, list]) => `${g}: ${list.join(', ')}`).join('\n');
}

/** The full prompt for a chatbot. */
export function buildChatPrompt(request: string, doc: Readonly<SceneDoc>, opts: ChatPromptOptions): string {
  return `You are a previsualization assistant for PrevizXR, a 3D blocking tool for film. Turn my request into a scene plan: a JSON object that PrevizXR applies to the scene.

MY REQUEST
${request.trim() || '(describe the set, the characters and their movement, and the camera)'}

COORDINATES
Metres, +Y up, floor at y = 0. Floor points are [x, z]; full points [x, y, z]. The default camera stands at [0, 1.6, 4] looking toward -Z, so for it +X is screen right and -Z is away from the camera. Facing ("face") is degrees: 0 faces +Z (toward the default camera), 90 faces +X, 180 faces -Z; or give an object's name or "camera".

CURRENT SCENE
${describeScene(doc, opts)}

CATALOG (use these keys for "item")
${catalogText(opts.items)}
Characters understand the clips idle, walk, run and sit; some have more clips (listed with the object).

PLAN FORMAT
{ "format": "${PLAN_FORMAT}", "version": ${PLAN_VERSION}, "actions": [ ...actions, applied in order... ] }

A Place is [x, z], [x, y, z], an object's name (means next to it; as a walk destination, just short of it), a stage area ("left", "right", "center", "background", "foreground", "offscreen left", "offscreen right", relative to the camera's view), or { "near": "Name", "side": "left"|"right"|"front"|"behind", "dist": metres } (sides as seen from the camera).

Actions:
- { "op": "clear" }  remove every object and the camera path (use only when I ask for a new scene)
- { "op": "add", "item": key, "name"?: text, "at"?: Place, "face"?: Facing, "scale"?: number, "clip"?: clip, "count"?: number, "color"?: "#rrggbb", "intensity"?: number }  without "at" it goes to a free spot in front of the camera; give characters names
- { "op": "move", "target": name, "at"?: Place, "face"?: Facing, "scale"?: number }
- { "op": "remove", "target": name }
- { "op": "path", "target": name, "to": [Place, ...], "clip"?: "walk"|"run"|…, "speed"?: m/s, "loop"?: bool, "append"?: bool }  the object travels from where it stands through the places at constant speed (walk 1.3 m/s, run 3.5 m/s); characters face the way they move and go idle on arrival
- { "op": "circle", "target": name, "around"?: Place, "radius"?: metres, "clip"?: clip }
- { "op": "clip", "target": name, "clip": clip }  one clip per character for the whole shot
- { "op": "camera", "frame"?: name or [names], "size"?: "extreme-wide"|"wide"|"full"|"medium"|"close"|"extreme-close", "angle"?: "eye"|"low"|"high"|"overhead", "side"?: "left"|"right"|"front"|"behind", "over"?: name (over-the-shoulder), "at"?: [x, y, z], "lookAt"?: Place, "focal"?: mm }  places a static camera (removes the camera path)
- { "op": "cameraMove", "move": "dolly"|"truck"|"pedestal"|"pan"|"tilt"|"zoom"|"orbit"|"follow"|"dolly-zoom", "duration"?: seconds (default 4), "amount"?: number, "target"?: name, "focal"?: mm }  the first move starts a camera path at the camera's current pose (so put a "camera" action first to set the opening frame); each later move continues from where the previous ended. amount: dolly + in / - out (m), truck + right (m), pedestal + up (m), pan + right (deg), tilt + up (deg), zoom + in (mm), orbit + to the right (deg around the target). follow keeps the camera's offset to a moving target for its whole path.
- { "op": "shot", "keys": [ { "time": s, "at": [x, y, z], "lookAt": Place, "focal"?: mm }, ... ] }  explicit camera keyframes (replaces the camera path)
- { "op": "clearShot" }

RULES
- Use only catalog keys for "item", and the exact names of objects (existing ones, or ones you add with "name").
- Keep shots under 30 seconds. Keep characters at least 1 m apart unless they interact.
- Reply with ONLY the JSON in one \`\`\`json code block, no other text.

EXAMPLE
\`\`\`json
{"format":"${PLAN_FORMAT}","version":${PLAN_VERSION},"actions":[
 {"op":"add","item":"bench","at":[0,-2]},
 {"op":"add","item":"woman","name":"Maya","at":[-3,-1],"face":90},
 {"op":"path","target":"Maya","to":["Bench"],"clip":"walk"},
 {"op":"camera","frame":"Maya","size":"wide"},
 {"op":"cameraMove","move":"dolly","target":"Maya","amount":2,"duration":5}
]}
\`\`\``;
}
