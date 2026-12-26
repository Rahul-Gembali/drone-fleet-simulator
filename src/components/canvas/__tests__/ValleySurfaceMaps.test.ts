import { describe, expect, it } from 'vitest';
import { createValleySurfaceMaps } from '../ValleySurfaceMaps';

describe('valley surface maps', () => {
  it('generates varied linear roughness and unit-length tangent normals', () => {
    const maps = createValleySurfaceMaps();
    for (const { normalMap, roughnessMap } of [maps.water, maps.ground]) {
      const normals = normalMap.image.data;
      const roughness = roughnessMap.image.data;
      let min = 255, max = 0, maxError = 0, maxSlope = 0;
      for (let i = 0; i < normals.length; i += 4) {
        const x = normals[i] / 127.5 - 1, y = normals[i + 1] / 127.5 - 1;
        const z = normals[i + 2] / 127.5 - 1;
        maxError = Math.max(maxError, Math.abs(1 - Math.hypot(x, y, z)));
        maxSlope = Math.max(maxSlope, Math.abs(x), Math.abs(y));
        min = Math.min(min, roughness[i + 1]);
        max = Math.max(max, roughness[i + 1]);
      }
      expect(maxError).toBeLessThan(0.007);
      expect(maxSlope).toBeGreaterThan(0.1);
      expect(max - min).toBeGreaterThan(50);
    }
    maps.dispose();
  });

  it('keeps all water layers aligned as the current changes and leaves the terrain fixed', () => {
    const maps = createValleySurfaceMaps();
    for (const eastWest of [false, true]) {
      const previous = maps.water.map.offset.clone();
      maps.advance(1, eastWest);
      const delta = maps.water.map.offset.clone().sub(previous);
      expect(Math.abs(delta.x) > Math.abs(delta.y)).toBe(eastWest);
      expect(maps.water.normalMap.offset).toEqual(maps.water.map.offset);
      expect(maps.water.roughnessMap.offset).toEqual(maps.water.map.offset);
    }
    for (const map of Object.values(maps.ground)) expect(map.offset.length()).toBe(0);
    maps.dispose();
  });
});
