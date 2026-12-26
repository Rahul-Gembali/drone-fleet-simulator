import * as THREE from 'three';

const { clamp, smoothstep } = THREE.MathUtils;
const size = 256;
const tau = Math.PI * 2;
type Finish = 'tile' | 'plaster' | 'carbon' | 'alloy' | 'asphalt' | 'glass' | 'paint';

function dataMap(bytes: Uint8Array, color = false) {
  const map = new THREE.DataTexture(bytes, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  if (color) map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  return map;
}

// Generate aligned color, height and microsurface maps, with wrapped
// derivatives at the tile boundaries. Color is sRGB, material data is linear.
export function finishMaps(kind: Finish) {
  const heights = new Float32Array(size * size);
  const base = new Uint8Array(4 * heights.length);
  const normal = new Uint8Array(base.length);
  const roughness = new Uint8Array(base.length);
  let seed = 59327;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const streaks = Float32Array.from({ length: size }, random);
  for (let i = 0; i < heights.length; i++) {
    const x = i % size, y = Math.floor(i / size);
    const u = x / size, v = y / size;
    const grit = random();
    const mottling = Math.sin(tau * (3 * u + v)) * Math.cos(tau * (4 * v - u)) * 0.5
      + Math.sin(tau * (9 * u + 7 * v)) * 0.25;
    let h = grit * 0.13, light = 0.94 + grit * 0.09, r = 0.8 + grit * 0.14;
    if (kind === 'tile') {
      const row = Math.floor(v * 8), t = (v * 8) % 1;
      const s = (u * 16 + (row % 2) / 2) % 1;
      const joint = smoothstep(Math.min(s, 1 - s), 0, 0.12) * smoothstep(t, 0, 0.11);
      const ridge = Math.sin(s * Math.PI);
      h = joint * (0.6 * ridge + 0.44 * (1 - t)) + grit * 0.06;
      light = 0.52 + joint * (0.32 + 0.12 * ridge + 0.05 * Math.sin(row * 37 + Math.floor(u * 16))) + grit * 0.06;
      r = 0.82 - 0.16 * ridge + 0.1 * grit;
    } else if (kind === 'carbon') {
      const a = x + y, b = x - y + size;
      const over = (Math.floor(a / 16) + Math.floor(b / 16)) % 2;
      const yarn = over ? a : b;
      const arch = Math.sin(Math.PI * (yarn % 16) / 16);
      const strand = Math.cos(yarn * Math.PI / 2);
      h = 0.28 * arch + 0.035 * strand;
      light = 0.48 + 0.27 * arch + 0.12 * over + 0.06 * strand;
      r = 0.48 - 0.19 * arch + 0.06 * strand;
    } else if (kind === 'alloy') {
      h = streaks[y] * 0.065 + grit * 0.025;
      light = 0.92 + streaks[y] * 0.095 + grit * 0.035;
      r = 0.33 + streaks[y] * 0.21 + grit * 0.05;
    } else if (kind === 'asphalt') {
      const tracks = Math.exp(-Math.pow((Math.abs(u - 0.5) - 0.22) * 18, 2));
      h = grit * 0.28 + 0.07 * mottling;
      light = 0.86 + 0.21 * grit + 0.07 * mottling - 0.08 * tracks;
      r = 0.91 - 0.22 * tracks + 0.15 * grit;
    } else if (kind === 'glass' || kind === 'paint') {
      h = kind === 'glass' ? 0.04 * mottling : 0.022 * grit;
      light = 1;
      r = kind === 'glass' ? 0.115 + 0.045 * mottling : 0.295 + 0.08 * grit;
    } else {
      h += 0.09 * mottling;
      light += 0.065 * mottling;
    }
    heights[i] = h;
    const offset = i * 4;
    base.fill(Math.round(clamp(light, 0, 1) * 255), offset, offset + 3);
    roughness[offset + 1] = Math.round(clamp(r, 0, 1) * 255);
    base[offset + 3] = roughness[offset + 3] = 255;
  }
  for (let i = 0; i < heights.length; i++) {
    const x = i % size, row = i - x;
    const dx = heights[row + (x + size - 1) % size] - heights[row + (x + 1) % size];
    const dy = heights[(i + heights.length - size) % heights.length] - heights[(i + size) % heights.length];
    const k = 127.5 / Math.hypot(dx, dy, 1);
    normal.set([Math.round(127.5 + dx * k), Math.round(127.5 + dy * k), Math.round(127.5 + k), 255], i * 4);
  }
  const maps = { map: dataMap(base, true), normalMap: dataMap(normal), roughnessMap: dataMap(roughness) };
  if (kind === 'carbon') for (const map of Object.values(maps)) map.repeat.set(3, 5);
  return maps;
}

// Linear HDR panorama. Three prefilters this for roughness-dependent image
// based lighting. Sun direction matches the cascaded directional lights.
export function daylightSky() {
  const w = 512, h = 256;
  const pixels = new Uint16Array(w * h * 4);
  const sun = new THREE.Vector3(-0.52, 1, 0.46).normalize();
  const horizon = new THREE.Color('#E1ECEF'), zenith = new THREE.Color('#397FC6');
  const earth = new THREE.Color('#746F50'), sky = new THREE.Color();
  for (let j = 0; j < h; j++) {
    const lat = ((j + 0.5) / h - 0.5) * Math.PI;
    const y = Math.sin(lat);
    for (let i = 0; i < w; i++) {
      const lon = ((i + 0.5) / w - 0.5) * tau;
      const x = Math.cos(lat) * Math.cos(lon), z = Math.cos(lat) * Math.sin(lon);
      const alignment = Math.max(0, x * sun.x + y * sun.y + z * sun.z);
      const glow = 0.6 * alignment ** 14 + 11 * alignment ** 650 + 48 * alignment ** 4800;
      sky.copy(horizon).lerp(y > 0 ? zenith : earth, Math.pow(Math.abs(y), 0.47));
      const cloud = Math.sin(9 * x + 7 * z + 17 * y) + Math.sin(19 * z - 12 * y)
        + 0.5 * Math.sin(39 * x + 45 * y) + 0.21 * Math.sin(90 * z + 97 * y);
      sky.lerp(horizon, smoothstep(cloud, 0.65, 2.4) * smoothstep(y, 0.02, 0.26) * 0.74);
      const at = 4 * (j * w + i);
      pixels[at] = THREE.DataUtils.toHalfFloat(sky.r + glow);
      pixels[at + 1] = THREE.DataUtils.toHalfFloat(sky.g + glow * 0.90);
      pixels[at + 2] = THREE.DataUtils.toHalfFloat(sky.b + glow * 0.72);
      pixels[at + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const skyMap = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  skyMap.mapping = THREE.EquirectangularReflectionMapping;
  skyMap.colorSpace = THREE.LinearSRGBColorSpace;
  skyMap.magFilter = skyMap.minFilter = THREE.LinearFilter;
  skyMap.needsUpdate = true;
  return skyMap;
}

export function createFinishLibrary(shared: THREE.Texture[]) {
  const cache = new Map<Finish, ReturnType<typeof finishMaps>>();
  return (material: THREE.MeshStandardMaterial, kind: Finish) => {
    if (!kind || material.normalMap) return;
    let maps = cache.get(kind);
    if (!maps) {
      maps = finishMaps(kind);
      cache.set(kind, maps);
      shared.push(...Object.values(maps));
    }
    material.map ??= maps.map;
    material.normalMap = maps.normalMap;
    material.roughnessMap = maps.roughnessMap;
    material.roughness = 1;
    if (kind === 'alloy') material.metalness = 0.88;
    if (kind === 'glass') material.envMapIntensity = 1.4;
    if (material instanceof THREE.MeshPhysicalMaterial) {
      material.clearcoat = kind === 'glass' ? 0.85 : 0.52;
      material.clearcoatRoughness = kind === 'glass' ? 0.08 : 0.19;
    }
  };
}

// Keep the lower sky exactly the same output color as fully fogged terrain.
// The sky follows the camera, so the edge of the finite map stays hidden
// when looking across the horizon or turning the drone's nose camera.
export function skyDome(panorama: THREE.Texture) {
  const material = new THREE.ShaderMaterial({
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), panorama: { value: panorama } },
    side: THREE.BackSide, depthWrite: false, fog: true,
    vertexShader: /* glsl */ `
      varying vec3 vSky;
      void main() {
        vSky = position;
        vec4 projected = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = projected.xyww;
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      varying vec3 vSky;
      uniform vec3 fogColor;
      uniform sampler2D panorama;
      void main() {
        vec3 ray = normalize(vSky);
        gl_FragColor = vec4(texture2D(panorama, equirectUv(ray)).rgb, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor.rgb = mix(fogColor, gl_FragColor.rgb, smoothstep(0.0, 0.21, ray.y));
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), material);
  dome.frustumCulled = false;
  dome.renderOrder = -100;
  dome.raycast = () => {};
  return dome;
}
