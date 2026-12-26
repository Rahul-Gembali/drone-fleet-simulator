import * as THREE from 'three';
import { GRID_COLS, GRID_ROWS } from '../../config/constants';

const SIZE = 256;
const { lerp, smoothstep, clamp } = THREE.MathUtils;

// Wrap the lattice itself so the slopes as well as the heights tile continuously.
function periodicNoise(cells: number, seed: number) {
  const lattice = new Float32Array(cells * cells);
  for (let i = 0; i < lattice.length; i++) {
    seed = (seed * 16807) % 2147483647;
    lattice[i] = 2 * seed / 2147483647 - 1;
  }
  return (u: number, v: number) => {
    const x = u * cells, y = v * cells;
    const i = Math.floor(x), j = Math.floor(y);
    const next = (i + 1) % cells, row = j * cells, above = ((j + 1) % cells) * cells;
    const t = smoothstep(x - i, 0, 1);
    return lerp(lerp(lattice[row + i], lattice[row + next], t),
      lerp(lattice[above + i], lattice[above + next], t), smoothstep(y - j, 0, 1));
  };
}

function texture(data: Uint8Array) {
  const map = new THREE.DataTexture(data, SIZE, SIZE);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

function createSurface(tint?: Uint8Array) {
  const water = !!tint;
  const coarse = periodicNoise(5, 1273);
  const medium = periodicNoise(19, 419);
  const fine = periodicNoise(83, 7199);
  const heights = new Float32Array(SIZE * SIZE);
  const roughness = new Uint8Array(heights.length * 4);
  const normals = new Uint8Array(roughness.length);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const u = x / SIZE, v = y / SIZE, i = y * SIZE + x;
    const drift = coarse(u, v), detail = medium(u, v), grain = fine(u, v);
    let h = drift + 0.56 * detail + 0.24 * grain;
    if (tint) {
      const phase = 2 * Math.PI * v;
      h = Math.sin(12 * phase + 4 * drift + 0.6 * detail)
        + 0.46 * Math.cos(21 * phase + 12 * Math.PI * u + 2 * detail) + 0.09 * grain;
      const brightness = Math.round(216 + 22 * h);
      tint.fill(brightness, 4 * i, 4 * i + 3);
      tint[4 * i + 3] = 255;
    }
    heights[i] = h;
    // Three.js samples the green channel for roughness, in linear space.
    const r = water ? 0.30 + 0.10 * drift + 0.06 * h : 0.86 + 0.16 * h;
    roughness[4 * i + 1] = Math.round(255 * clamp(r, 0, 1));
    roughness[4 * i + 3] = 255;
  }

  // Central differences in tangent space. DataTexture rows run in increasing V.
  const strength = water ? 0.30 : 0.63;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const dx = heights[y * SIZE + (x + SIZE - 1) % SIZE] - heights[y * SIZE + (x + 1) % SIZE];
    const dy = heights[((y + SIZE - 1) % SIZE) * SIZE + x] - heights[((y + 1) % SIZE) * SIZE + x];
    const scale = 127.5 / Math.hypot(strength * dx, strength * dy, 1);
    const offset = 4 * (y * SIZE + x);
    normals[offset] = Math.round(127.5 + strength * dx * scale);
    normals[offset + 1] = Math.round(127.5 + strength * dy * scale);
    normals[offset + 2] = Math.round(127.5 + scale);
    normals[offset + 3] = 255;
  }
  const normalMap = texture(normals), roughnessMap = texture(roughness);
  if (!water) {
    for (const map of [normalMap, roughnessMap]) map.repeat.set(GRID_COLS / 6, GRID_ROWS / 6);
  }
  return { normalMap, roughnessMap };
}

export function createValleySurfaceMaps() {
  const ground = createSurface();
  const tint = new Uint8Array(SIZE * SIZE * 4);
  const water = { ...createSurface(tint), map: texture(tint) };
  const flow = Object.values(water);
  const textures = [...flow, ...Object.values(ground)];
  return {
    ground, water, textures,
    advance(dt: number, eastWest: boolean) {
      for (const map of flow) {
        map.offset.x += dt * (eastWest ? 0.14 : 0.01);
        map.offset.y -= dt * (eastWest ? 0.02 : 0.14);
      }
    },
    dispose() {
      for (const map of textures) map.dispose();
    },
  };
}

export type ValleySurfaceMaps = ReturnType<typeof createValleySurfaceMaps>;
