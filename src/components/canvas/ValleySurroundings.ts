import * as THREE from 'three';
import type { ValleySurfaceMaps } from './ValleySurfaceMaps';
import { createGroundOcclusion, WATER_LEVEL } from './ValleyLighting';
import { buildRoads } from './ValleyRoads';
import { GRID_COLS, GRID_ROWS } from '../../config/constants';

const halfWidth = GRID_COLS / 2;
const halfDepth = GRID_ROWS / 2;
const { smoothstep, lerp } = THREE.MathUtils;

interface Shoreline {
  eastWest: boolean;
  coastal: boolean;
  left: (along: number) => number;
  right: (along: number) => number;
}

function hash(x: number, z: number) {
  const value = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

// Continuous value noise keeps the ridge silhouettes stable across scenario edits.
function noise(x: number, z: number) {
  const i = Math.floor(x), j = Math.floor(z);
  const u = smoothstep(x - i, 0, 1), v = smoothstep(z - j, 0, 1);
  return lerp(lerp(hash(i, j), hash(i + 1, j), u),
    lerp(hash(i, j + 1), hash(i + 1, j + 1), u), v);
}

function distanceFromCity(x: number, z: number) {
  return Math.hypot(Math.max(0, Math.abs(x) - halfWidth), Math.max(0, Math.abs(z) - halfDepth));
}

function makeHeightField(basin: Shoreline) {
  const limit = basin.eastWest ? halfWidth : halfDepth;
  const ends = [-limit, limit].map(u => ({ left: basin.left(u), right: basin.right(u) }));
  return (x: number, z: number) => {
    const along = basin.eastWest ? x : z;
    const across = basin.eastWest ? z : x;
    const end = ends[along < 0 ? 0 : 1];
    const run = Math.max(0, Math.abs(along) - limit);
    const bend = (Math.sin(run * 0.31) * 2.4 + Math.sin(run * 0.13) * 5) * smoothstep(run, 0, 9);
    const bank = Math.max(end.left + bend - across, basin.coastal ? -Infinity : across - end.right - bend);
    const channel = Math.abs(along) >= limit || (basin.coastal && x >= halfWidth) ? bank : 20;
    if (channel <= 0) return -0.18 + Math.max(-1, channel * 1.7);

    const edge = distanceFromCity(x, z);
    // A low shelf at the town edge opens out to rolling, wooded foothills.
    const foothills = noise(x * 0.105, z * 0.105);
    const ridges = noise(x * 0.063 + 3.4, z * 0.071);
    const elevation = smoothstep(edge, 0, 6) * (0.1 + 0.45 * foothills)
      + smoothstep(edge, 2.5, 12.5) * (0.5 + 4.4 * ridges ** 2 + 0.66 * foothills);
    // Ease out the relief before the mesh coarsens so distant roads stay on the surface.
    const relief = lerp(elevation, 0.75, smoothstep(edge, 16, 22));
    return -0.18 + 0.17 * smoothstep(channel, 0, 0.35) + relief * smoothstep(channel, 0, 7);
  };
}

type HeightField = ReturnType<typeof makeHeightField>;

// Sample finely near the editable grid, then progressively coarsen the distant ridges.
function coordinates(extent: number) {
  const axis = [0];
  for (let i = 1; i <= extent * 3; i++) axis.push(i / 3);
  for (let i = 1; i <= 60; i++) axis.push(extent + i / 3);
  for (let i = 1; i <= 26; i++) axis.push(extent + 20 + i * (0.6 + i * 0.11));
  return [...axis.slice(1).reverse().map(v => -v), ...axis];
}

function buildHills(height: HeightField, ground: ValleySurfaceMaps['ground']) {
  const uv: number[] = [];
  const xs = coordinates(halfWidth), zs = coordinates(halfDepth);
  const xyz: number[] = [], triangles: number[] = [], colors: number[] = [];
  const meadow = new THREE.Color('#A8B86C'), spruce = new THREE.Color('#466E52');
  const grass = new THREE.Color('#BFC78A'), beach = new THREE.Color('#D3C6A3');
  const color = new THREE.Color();
  for (let j = 0; j < zs.length; j++) {
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i], z = zs[j], y = height(x, z);
      const edge = distanceFromCity(x, z);
      xyz.push(x, y, z);
      uv.push(x / GRID_COLS + 0.5, 0.5 - z / GRID_ROWS);
      const patches = noise(0.31 * x, 0.31 * z);
      color.copy(meadow).lerp(spruce, smoothstep(patches + y * 0.05, 0.25, 0.97))
        .lerp(grass, 1 - smoothstep(edge, 0, 2.5))
        .lerp(beach, 1 - smoothstep(y, -0.15, 0.02))
        .multiplyScalar(0.9 + hash(i, j) * 0.17);
      colors.push(color.r, color.g, color.b);
      if (!i || !j) continue;
      if (xs[i - 1] >= -halfWidth && x <= halfWidth && zs[j - 1] >= -halfDepth && z <= halfDepth) continue;
      const b = j * xs.length + i, a = b - xs.length;
      triangles.push(a - 1, b - 1, b, b, a, a - 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(triangles);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, ...ground }));
  mesh.receiveShadow = true;
  return mesh;
}

// Uneven bough tips and shadowed inner branches break up the silhouette.
// Each crown is instanced across the valley, including the town's pine trees.
export function pineCrown() {
  const geometry = new THREE.ConeGeometry(0.5, 1, 14, 2);
  const positions = geometry.attributes.position;
  const colors = new Float32Array(positions.count * 3);
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
    const angle = Math.atan2(x, z);
    const tip = Math.cos(7 * angle) > 0;
    const falloff = 0.5 - y;
    const radius = (tip ? 1.05 : 0.69) + Math.sin(angle * 3) * 0.09;
    const rise = (tip ? 0.03 : 0.19) + 0.037 * Math.cos(5 * angle);
    if (Math.hypot(x, z) > 0.01) positions.setXYZ(i, x * radius, y + falloff * rise, z * radius);
    const light = 1.15 - falloff * 0.32 + (tip ? 0.15 : -0.18);
    colors.set([light, light, light * 0.94], i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function buildForest(height: HeightField, occlude: ReturnType<typeof createGroundOcclusion>['occlude'],
    occupied: (x: number, z: number) => boolean) {
  const trees: THREE.Matrix4[] = [];
  const colors: THREE.Color[] = [];
  const needles = new THREE.Color('#19483C'), tips = new THREE.Color('#759852');
  const pose = new THREE.Object3D();
  for (let i = 0; i < 12400; i++) {
    const x = (hash(i, 7) - 0.5) * 84, z = (hash(i, 9) - 0.5) * 72;
    const edge = distanceFromCity(x, z);
    if (edge < 0.42 || edge > 22 || occupied(x, z)) continue;
    const y = height(x, z);
    if (y < -0.02 || noise(x * 0.26, z * 0.26) < 0.34 + hash(i, 5) * 0.21) continue;
    const h = 0.42 + hash(i, 12) * 1.27;
    occlude(x, z, h * 0.44, h * 0.5);
    const color = needles.clone().lerp(tips, hash(i, 3) * 0.77);
    pose.rotation.y = i * 0.7;
    for (const tier of [0, 1]) {
      const w = h * (tier ? 0.42 : 0.58);
      pose.position.set(x, y + h * (tier ? 0.66 : 0.27), z);
      pose.scale.set(w, h * (tier ? 0.72 : 0.92), w);
      pose.updateMatrix();
      trees.push(pose.matrix.clone());
      colors.push(color.clone().multiplyScalar(tier ? 1.22 : 0.86));
    }
  }
  const forest = new THREE.InstancedMesh(pineCrown(),
    new THREE.MeshStandardMaterial({ vertexColors: true }), trees.length);
  trees.forEach((matrix, index) => {
    forest.setMatrixAt(index, matrix);
    forest.setColorAt(index, colors[index]);
  });
  forest.userData.foliage = true;
  forest.castShadow = forest.receiveShadow = true;
  return forest;
}

export function buildSurroundings(group: THREE.Group, basin: Shoreline, maps: ValleySurfaceMaps, cityHeight: HeightField) {
  const height = makeHeightField(basin);
  const roads = buildRoads(group, height, cityHeight, basin.coastal);
  const ao = createGroundOcclusion();
  for (const lot of roads.lots) ao.occlude(lot.x, lot.z, 0.84, 0.6);
  const ground = { ...maps.ground, aoMap: ao.map };
  group.add(buildHills(height, ground), buildForest(height, ao.occlude, roads.occupied));

  // The surrounding water meets the simulation's river at the same level and UV scale.
  const water = new THREE.MeshStandardMaterial({
    color: '#7FB8CA', ...maps.water,
    emissive: '#367B8C', emissiveIntensity: 0.33,
  });
  for (const [x, z, w, d] of [[0, -62, 236, 100], [0, 62, 236, 100], [-68, 0, 100, 24], [68, 0, 100, 24]]) {
    const plane = new THREE.PlaneGeometry(w, d);
    plane.rotateX(-Math.PI / 2);
    plane.translate(x, WATER_LEVEL, z);
    const { position, uv } = plane.attributes;
    for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i) / 4, -position.getZ(i) / 4);
    group.add(new THREE.Mesh(plane, water));
  }
  return { ...roads, height };
}
