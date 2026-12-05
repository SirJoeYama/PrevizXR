import { ADD_ITEMS, type CatalogItem } from '../assets/catalog';

/** Everyday words for catalog items (keys of ADD_ITEMS). */
const SYNONYMS: Record<string, string> = {
  person: 'man',
  guy: 'man',
  male: 'man',
  boy: 'man',
  actor: 'man',
  character: 'man',
  businessman: 'man-in-suit',
  'business man': 'man-in-suit',
  'man in a suit': 'man-in-suit',
  suit: 'man-in-suit',
  girl: 'woman',
  lady: 'woman',
  female: 'woman',
  actress: 'woman',
  sofa: 'couch',
  settee: 'couch',
  bookshelf: 'bookcase',
  shelf: 'bookcase',
  shelves: 'bookcase',
  plant: 'house-plant',
  'potted plant': 'house-plant',
  tv: 'monitor',
  television: 'monitor',
  screen: 'monitor',
  computer: 'monitor',
  'office chair': 'chair',
  seat: 'chair',
  'dining table': 'table',
  'coffee table': 'table',
  stairs: 'staircase',
  'street light': 'street-lamp',
  streetlight: 'street-lamp',
  'lamp post': 'street-lamp',
  lamppost: 'street-lamp',
  'traffic signal': 'traffic-light',
  hydrant: 'fire-hydrant',
  bin: 'trash-can',
  'trash bin': 'trash-can',
  'garbage can': 'trash-can',
  'post box': 'mailbox',
  pole: 'telephone-pole',
  'power pole': 'telephone-pole',
  'cop car': 'police-car',
  police: 'police-car',
  cab: 'taxi',
  bike: 'bicycle',
  motorbike: 'motorcycle',
  lorry: 'truck',
  rock: 'boulder',
  stone: 'boulder',
  building: 'apartment-building',
  apartment: 'apartment-building',
  'apartment block': 'apartment-building',
  cube: 'primitive-box',
  box: 'primitive-box',
  crate: 'primitive-box',
  block: 'primitive-box',
  wall: 'primitive-wall',
  column: 'primitive-cylinder',
  pillar: 'primitive-cylinder',
  cylinder: 'primitive-cylinder',
  doorway: 'primitive-door',
  'door frame': 'primitive-door',
  light: 'light-point',
  'point light': 'light-point',
  bulb: 'light-point',
  spotlight: 'light-spot',
  'spot light': 'light-spot',
  spot: 'light-spot',
  sun: 'light-directional',
  sunlight: 'light-directional',
  'directional light': 'light-directional',
  'key light': 'light-spot',
  'fill light': 'light-point',
  puppy: 'dog',
  pony: 'horse',
  dinosaur: 'm2m-kaiju/t-rex',
  't rex': 'm2m-kaiju/t-rex',
  trex: 'm2m-kaiju/t-rex',
  cat: 'm2m-fox/cat',
  kitten: 'm2m-fox/cat',
  eagle: 'm2m-bird/eagle',
  bird: 'm2m-bird/seagull',
  gull: 'm2m-bird/seagull',
  zombie: 'm2m-human/zombie',
  doctor: 'm2m-human/doctor_m',
  cop: 'm2m-human/police_male',
  policeman: 'm2m-human/police_male',
  policewoman: 'm2m-human/police_female',
  'police officer': 'm2m-human/police_male',
  soldier: 'm2m-human/swat_male',
  swat: 'm2m-human/swat_male',
  killer: 'm2m-human/killer_4',
  monster: 'm2m-human/monster',
  dragon: 'm2m-dragon/dragon',
  spider: 'm2m-spider/spider',
  snake: 'm2m-snake/snake',
  shark: 'm2m-fish/shark',
  whale: 'm2m-fish/whale',
  fox: 'm2m-fox/fox',
  panda: 'm2m-fox/panda',
  lizard: 'm2m-kaiju/lizard',
};

const byKey = new Map(ADD_ITEMS.map((i) => [i.key, i]));

function clean(q: string): string {
  return q
    .trim()
    .toLowerCase()
    .replace(/^(the|a|an|some)\s+/, '')
    .replace(/[^a-z0-9#\s/-]/g, '')
    .replace(/\s+/g, ' ');
}

function singular(w: string): string[] {
  if (w.endsWith('ies')) return [w.slice(0, -3) + 'y'];
  if (/(ches|shes|xes|ses)$/.test(w)) return [w.slice(0, -2), w.slice(0, -1)];
  if (w === 'people' || w === 'men') return ['man'];
  if (w === 'women') return ['woman'];
  if (w.endsWith('s') && !w.endsWith('ss')) return [w.slice(0, -1)];
  return [];
}

/** The catalog item a word or phrase refers to (key, title or a common word), or undefined. */
export function findCatalogItem(query: string, items: readonly CatalogItem[] = ADD_ITEMS): CatalogItem | undefined {
  const q = clean(query);
  if (!q) return undefined;
  const forms = [q, ...singular(q)];
  const lookup = items === ADD_ITEMS ? byKey : new Map(items.map((i) => [i.key, i]));
  for (const f of forms) {
    const direct = lookup.get(f) ?? lookup.get(f.replace(/\s+/g, '-'));
    if (direct) return direct;
    const syn = SYNONYMS[f];
    if (syn && lookup.get(syn)) return lookup.get(syn);
  }
  const title = (i: CatalogItem) => i.title.toLowerCase();
  for (const f of forms) {
    const hit =
      items.find((i) => title(i) === f) ??
      items.find((i) => title(i).replace(/[()#]/g, '').replace(/\s+/g, ' ').trim() === f) ??
      items.find((i) => title(i).startsWith(f + ' ') || title(i).startsWith(f + ' (')) ??
      items.find((i) => new RegExp(`\\b${f.replace(/[^a-z0-9 ]/g, '')}\\b`).test(title(i)));
    if (hit) return hit;
  }
  // Last word ("a red sports car" → "car").
  const words = q.split(' ');
  if (words.length > 1) return findCatalogItem(words.slice(1).join(' '), items);
  return undefined;
}
