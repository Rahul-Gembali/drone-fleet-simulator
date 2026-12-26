import { expect, it } from 'vitest';
import { Vector2 } from 'three';
import { GRID_COLS, GRID_ROWS } from '../../../config/constants';
import { createGroundOcclusion } from '../ValleyLighting';

it('places soft ambient occlusion at world coordinates on both sides of the grid boundary', () => {
  const { map, occlude } = createGroundOcclusion();
  map.updateMatrix();
  function sample(x: number, z: number) {
    const uv = new Vector2(0.5 + x / GRID_COLS, 0.5 - z / GRID_ROWS);
    map.transformUv(uv);
    const { width, height, data } = map.image;
    return data[Math.floor(uv.y * height) * width + Math.floor(uv.x * width)];
  }
  for (const x of [-5, GRID_COLS / 2 + 3]) {
    expect(sample(x, 4)).toBe(255);
    occlude(x, 4, 1, 0.75);
    expect(sample(x, 4)).toBeLessThan(sample(x + 0.8, 4));
    expect(sample(x + 0.8, 4)).toBeLessThan(255);
    expect(sample(x, -4)).toBe(255);
    expect(sample(x + 3, 4)).toBe(255);
  }
  map.dispose();
});

it('bounds overlapping canopy occlusion and keeps the distant terrain unoccluded', () => {
  const { map, occlude } = createGroundOcclusion();
  for (let n = 0; n < 20; n++) occlude(0, 0, 1, 0.1);
  const { width, height, data } = map.image;
  expect(data[(width * height + width) / 2]).toBeGreaterThan(0);
  occlude(-43, 43, 1.5, 0.8);
  expect(data[0]).toBe(255);
  map.dispose();
});
