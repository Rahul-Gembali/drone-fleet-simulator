import { expect, it } from 'vitest';
import * as THREE from 'three';
import { createFinishLibrary, daylightSky, finishMaps } from '../ValleyMaterials';
import { turnView } from '../ValleyCamera';

it('turns the camera from sky to ground without changing orbit radius or flipping', () => {
  const direction = new THREE.Vector3(0, 0, -8);
  turnView(direction, 0, -260, 500);
  expect(direction.y).toBeGreaterThan(7.8);
  turnView(direction, 30, 900, 500);
  expect(direction.y).toBeLessThan(-7.8);
  expect(direction.length()).toBeCloseTo(8);
  expect(Math.hypot(direction.x, direction.z)).toBeGreaterThan(0);
});

it('shares finish textures and keeps existing facade and road colors', () => {
  const shared: THREE.Texture[] = [];
  const apply = createFinishLibrary(shared);
  const facade = new THREE.Texture();
  const glass = new THREE.MeshPhysicalMaterial({ map: facade });
  const windows = new THREE.MeshPhysicalMaterial();
  apply(glass, 'glass');
  apply(windows, 'glass');
  expect(glass.map).toBe(facade);
  expect(glass.clearcoat).toBeGreaterThan(0.5);
  expect(windows.normalMap).toBe(glass.normalMap);
  expect(shared).toHaveLength(3);
  const metal = new THREE.MeshStandardMaterial();
  apply(metal, 'alloy');
  expect(metal.metalness).toBeGreaterThan(0.8);
  expect(metal.roughnessMap).not.toBe(glass.roughnessMap);
  for (const map of shared) map.dispose();
});

it('encodes color and material data separately and keeps normals normalized', () => {
  for (const finish of ['carbon', 'tile', 'asphalt', 'plaster', 'paint', 'alloy', 'glass'] as const) {
    const maps = finishMaps(finish);
    expect(maps.map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(maps.roughnessMap.colorSpace).toBe(THREE.NoColorSpace);
    const bytes = maps.normalMap.image.data;
    const gloss = maps.roughnessMap.image.data;
    let error = 0, low = 255, high = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const length = Math.hypot(bytes[i] / 127.5 - 1, bytes[i + 1] / 127.5 - 1, bytes[i + 2] / 127.5 - 1);
      error = Math.max(error, Math.abs(length - 1));
      low = Math.min(low, gloss[i + 1]);
      high = Math.max(high, gloss[i + 1]);
    }
    expect(error).toBeLessThan(0.007);
    expect(high).toBeGreaterThan(low);
    for (const map of Object.values(maps)) map.dispose();
  }
});

it('supplies HDR sunlight to the environment map', () => {
  const sky = daylightSky();
  expect(sky.mapping).toBe(THREE.EquirectangularReflectionMapping);
  expect(sky.image.data.some(value => THREE.DataUtils.fromHalfFloat(value) > 5)).toBe(true);
  sky.dispose();
});
