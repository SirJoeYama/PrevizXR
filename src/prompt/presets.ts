import type { PlanAction } from './plan';

/**
 * Ready-made sets for the offline parser ("build a street scene"). Laid out around the origin for the default
 * camera (at z = 4, looking toward -Z): [x, z] floor points or [x, y, z]; `face` in degrees (0 faces the camera).
 */
type Entry = [item: string, at: [number, number] | [number, number, number], face?: number];

const SETS: Record<string, Entry[]> = {
  'living room': [
    ['primitive-wall', [0, -3.2]],
    ['couch', [0, -2.2]],
    ['table', [0, -0.9]],
    ['lamp', [-1.7, -2.5]],
    ['bookcase', [2.6, -2.6], -45],
    ['house-plant', [-2.6, -2.6]],
    ['fireplace', [-3.2, -0.6], 90],
    ['chair', [1.8, -0.5], -70],
    ['light-point', [0, 2.6, -1]],
  ],
  office: [
    ['primitive-wall', [0, -3.2]],
    ['desk', [0, -1.6]],
    ['chair', [0, -2.3]],
    ['monitor', [0, 0.76, -1.75]],
    ['chair', [-0.7, -0.5], 180],
    ['chair', [0.7, -0.5], 180],
    ['bookcase', [-2.3, -2.8]],
    ['house-plant', [2.3, -2.7]],
    ['door', [3.2, -2.9]],
    ['light-point', [0, 2.6, -1.2]],
  ],
  bedroom: [
    ['primitive-wall', [0, -3.4]],
    ['bed', [0, -2]],
    ['lamp', [-1.5, -2.9]],
    ['credenza', [2.2, -2.9]],
    ['window', [0, 1.1, -3.3]],
    ['house-plant', [-2.4, -2.8]],
    ['door', [3.2, -1], -90],
    ['light-point', [0, 2.5, -1.5]],
  ],
  street: [
    ['apartment-building', [-9, -16]],
    ['apartment-building', [9, -18]],
    ['house', [0, -15]],
    ['street-lamp', [-4.5, -3.5]],
    ['street-lamp', [4.5, -3.5]],
    ['car', [-2.5, -0.5], 90],
    ['taxi', [3, -6.5], -90],
    ['fire-hydrant', [1.6, -3.3]],
    ['trash-can', [-1.6, -3.4]],
    ['bench', [0, -3.8]],
    ['traffic-light', [6.5, -3.5]],
    ['mailbox', [-3.2, -3.5]],
    ['telephone-pole', [-7.5, -4]],
    ['light-directional', [0, 8, 2]],
  ],
  park: [
    ['tree', [-4.5, -6]],
    ['tree', [5, -8]],
    ['pine-tree', [-9, -13]],
    ['pine-tree', [8, -14]],
    ['bench', [0, -2.6]],
    ['boulder', [3.2, -3]],
    ['street-lamp', [-2.2, -3.2]],
    ['trash-can', [1.5, -2.8]],
    ['house-plant', [-1.2, -4.5]],
    ['light-directional', [0, 8, 2]],
  ],
  forest: [
    ['pine-tree', [-3, -5]],
    ['pine-tree', [3.5, -6]],
    ['tree', [-6, -9]],
    ['pine-tree', [0.5, -10]],
    ['tree', [7, -11]],
    ['pine-tree', [-9, -14]],
    ['pine-tree', [10, -16]],
    ['boulder', [1.8, -2.5]],
    ['boulder', [-2.2, -1.5]],
    ['light-directional', [0, 8, 2]],
  ],
  'parking lot': [
    ['car', [-3, -3]],
    ['van', [0, -3]],
    ['police-car', [3, -3]],
    ['truck', [-4, -9], 90],
    ['dumpster', [5.5, -6], -90],
    ['street-lamp', [-6, -5]],
    ['street-lamp', [6, -1]],
    ['fence', [0, -12]],
    ['light-directional', [0, 8, 2]],
  ],
  diner: [
    ['primitive-wall', [0, -3.4]],
    ['table', [-1.6, -1.8]],
    ['chair', [-1.6, -2.5]],
    ['chair', [-1.6, -1.1], 180],
    ['table', [1.6, -1.8]],
    ['chair', [1.6, -2.5]],
    ['chair', [1.6, -1.1], 180],
    ['stool', [-0.6, 0.4], 180],
    ['stool', [0.6, 0.4], 180],
    ['window', [0, 1.1, -3.3]],
    ['light-point', [0, 2.6, -1.5]],
  ],
};

/** Words that pick a set. */
const ALIASES: Record<string, string> = {
  'living room': 'living room',
  livingroom: 'living room',
  lounge: 'living room',
  apartment: 'living room',
  'apartment interior': 'living room',
  office: 'office',
  study: 'office',
  bedroom: 'bedroom',
  street: 'street',
  city: 'street',
  'city street': 'street',
  downtown: 'street',
  road: 'street',
  park: 'park',
  forest: 'forest',
  woods: 'forest',
  'parking lot': 'parking lot',
  'car park': 'parking lot',
  garage: 'parking lot',
  diner: 'diner',
  cafe: 'diner',
  café: 'diner',
  restaurant: 'diner',
  bar: 'diner',
};

export const SET_NAMES = Object.keys(SETS);

/** The set a phrase names ("a city street", "the woods"), or null. */
export function findSet(phrase: string): string | null {
  const p = phrase.toLowerCase().trim();
  for (const alias of Object.keys(ALIASES).sort((a, b) => b.length - a.length)) {
    if (new RegExp(`\\b${alias}\\b`).test(p)) return ALIASES[alias];
  }
  return null;
}

/** Add actions that build a set. */
export function setActions(name: string): PlanAction[] {
  return (SETS[name] ?? []).map(([item, at, face]) => ({ op: 'add', item, at, face: face ?? 0 }));
}
