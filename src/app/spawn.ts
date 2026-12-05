import type { CatalogItem } from '../assets/catalog';
import { uniqueName, type Editor, type NewObject } from '../model/Editor';
import { identityTransform, LIGHT_SPAWN_INTENSITY, type SceneObject, type Vec3 } from '../model/scene';

export type Spawnable = Pick<CatalogItem, 'title' | 'kind' | 'asset'>;

export const LIGHT_HEIGHT = 2.6;
/** Picture planes float with their bottom edge at this height, so a 1 m image is centred near eye level. */
const IMAGE_BASE_HEIGHT = 1.0;

/**
 * A new scene object for a catalog item at a floor position, facing `yaw` (radians about +Y), named uniquely
 * among `objects` (from `name`, or the item's title). Pure: the caller adds it to the document.
 */
export function spawnObject(item: Spawnable, at: Vec3, yaw: number, objects: ReadonlyArray<Pick<SceneObject, 'name'>>, name?: string): NewObject {
  const transform = identityTransform();
  const y = item.kind === 'light' ? LIGHT_HEIGHT : item.asset.source === 'image' && at[1] === 0 ? IMAGE_BASE_HEIGHT : at[1];
  transform.position = [at[0], y, at[2]];
  transform.rotation = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
  return {
    kind: item.kind,
    name: uniqueName(name ?? item.title, objects),
    asset: item.asset,
    transform,
    light: item.asset.source === 'light' ? { color: '#ffffff', intensity: LIGHT_SPAWN_INTENSITY[item.asset.id] } : undefined,
    hiddenInRenders: item.asset.source === 'image' ? true : undefined,
  };
}

/** Adds a catalog item to the scene at a floor position, facing `yaw` (radians about +Y). Returns its id. */
export function spawn(editor: Editor, item: Spawnable, at: Vec3, yaw = 0): string {
  return editor.add(spawnObject(item, at, yaw, editor.doc.objects)).id;
}
