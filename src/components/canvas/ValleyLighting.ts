import * as THREE from 'three';
import type { CSM } from 'three/examples/jsm/csm/CSM.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { GRID_COLS, GRID_ROWS } from '../../config/constants';
import type { ValleySurfaceMaps } from './ValleySurfaceMaps';

export const WATER_LEVEL = -0.17;

// Bake ground AO from the solid angle of nearby crowns and structures. A disk
// proxy for each footprint avoids another full scene pass on mobile GPUs.
export function createGroundOcclusion() {
  const size = 1024, density = 12;
  const data = new Uint8Array(size * size).fill(255);
  const map = new THREE.DataTexture(data, size, size, THREE.RedFormat);
  map.repeat.set(GRID_COLS * density / size, GRID_ROWS * density / size);
  map.offset.set(0.5 - map.repeat.x / 2, 0.5 - map.repeat.y / 2);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;

  function occlude(x: number, z: number, radius: number, height: number) {
    const cx = size / 2 + x * density, cy = size / 2 - z * density;
    const r = radius * density, reach = r * 2.2;
    const h2 = (height * density) ** 2;
    const xEnd = Math.min(size - 2, Math.ceil(cx + reach));
    const yEnd = Math.min(size - 2, Math.ceil(cy + reach));
    for (let j = Math.max(1, Math.floor(cy - reach)); j <= yEnd; j++) {
      for (let i = Math.max(1, Math.floor(cx - reach)); i <= xEnd; i++) {
        const d2 = (i + 0.5 - cx) ** 2 + (j + 0.5 - cy) ** 2;
        if (d2 >= reach * reach) continue;
        const blocked = r * r * h2 / ((d2 + h2) * (d2 + h2 + r * r));
        const index = j * size + i;
        data[index] = Math.max(44, Math.round(data[index] * (1 - blocked * (1 - d2 / (reach * reach)))));
      }
    }
  }
  return { map, occlude };
}

const waterShader = /* glsl */ `
  vec3 worldN = inverseTransformDirection(normal, viewMatrix);
  vec2 wave = worldN.xz;
  vec2 uv = vReflection.xy / max(vReflection.w, 0.0001);
  uv += wave * 0.028;
  vec3 reflection = texture2D(valleyMirror, clamp(uv, 0.001, 0.999)).rgb;
  float ndv = saturate(dot(normal, normalize(vViewPosition)));
  float fresnel = pow(1.0 - ndv, 5.0);
  // Cross two refracted wave fields, concentrating light along their folds.
  vec2 p = vWaterXZ * 5.5 + wave * 0.65;
  vec2 a = p + 1.15 * sin(p.yx * 1.25 + flowTime * vec2(0.74, -0.82));
  vec2 b = a + 0.6 * cos(a.yx * 1.73 - flowTime * 0.53);
  float fold = abs(sin(b.x) + cos(b.y) + 0.25 * sin(a.x + a.y));
  float caustic = 1.0 - smoothstep(0.015, 0.11 + fwidth(fold) * 0.45, fold);
  float fade = 1.0 - smoothstep(0.24, 1.45, fwidth(p.x) + fwidth(p.y));
  float shallow = 0.32;
  #ifdef USE_COLOR
    shallow += 0.68 * smoothstep(0.21, 0.4, vColor.r);
  #endif
  outgoingLight += vec3(0.5, 0.95, 0.84) * caustic * fade * shallow * 0.44;
  outgoingLight = mix(outgoingLight, reflection, (0.18 + 0.67 * fresnel) * (1.0 - roughnessFactor * 0.45));
  outgoingLight += vec3(0.12, 0.24, 0.28) * fresnel;
`;

const foliageShader = /* glsl */ `
  #if NUM_DIR_LIGHTS > 0
    // Thin foliage transmits warm, forward-scattered sunlight on its back side.
    vec3 sun = directionalLights[0].direction;
    float back = saturate(0.25 - dot(normal, sun));
    float forwardScatter = pow(saturate(dot(normalize(vViewPosition), -normalize(sun + normal * 0.35))), 3.0);
    float thickness = abs(dot(normal, normalize(vViewPosition)));
    vec3 transmittance = exp(-vec3(1.25, 0.85, 2.5) * thickness);
    outgoingLight += diffuseColor.rgb * directionalLights[0].color * transmittance
      * back * (0.34 + forwardScatter * 1.35);
  #endif
`;

const rimShader = /* glsl */ `
  float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.5);
  outgoingLight += rim * vec3(0.32, 0.56, 0.73);
`;

export function createValleyLighting(renderer: THREE.WebGLRenderer, maps: ValleySurfaceMaps, shadows: CSM) {
  const mobile = window.innerWidth < 640;
  // The helper is never added to the scene. All water meshes share this one
  // mirrored camera and oblique clipping plane, even across the map boundary.
  const size = mobile ? 256 : 512;
  const mirror = new Reflector(new THREE.PlaneGeometry(), {
    textureWidth: size, textureHeight: size, multisample: 0, clipBias: 0.001,
  });
  mirror.rotation.x = -Math.PI / 2;
  mirror.position.y = WATER_LEVEL;
  mirror.updateMatrixWorld();
  const target = mirror.getRenderTarget();
  if (!renderer.extensions.has('EXT_color_buffer_float')) target.texture.type = THREE.UnsignedByteType;
  const projection = (mirror.material as THREE.ShaderMaterial).uniforms.textureMatrix;
  const time = { value: 0 };
  const waterMeshes = new Set<THREE.Mesh>();
  let lastReflection = -Infinity;
  const previousView = new THREE.Matrix4();
  const previousProjection = new THREE.Matrix4();

  function setup(mesh: THREE.Mesh, material: THREE.MeshStandardMaterial, drone: boolean) {
    const water = material.normalMap === maps.water.normalMap;
    if (water) waterMeshes.add(mesh);
    if (shadows.shaders.has(material)) return;
    shadows.setupMaterial(material);
    const kind = water ? 'water' : drone ? 'drone' : mesh.userData.foliage ? 'foliage' : '';
    if (!kind) return;
    // CSM installs its own compiler hook. Keep it active for every variant.
    const compile = material.onBeforeCompile.bind(material);
    material.customProgramCacheKey = () => 'valley-' + kind;
    material.onBeforeCompile = (shader, gl) => {
      compile(shader, gl);
      if (water) {
        Object.assign(shader.uniforms, {
          valleyMirror: { value: target.texture }, reflectionMatrix: projection, flowTime: time,
        });
        const varyings = 'varying vec4 vReflection; varying vec2 vWaterXZ;\n';
        shader.vertexShader = varyings + 'uniform mat4 reflectionMatrix;\n' + shader.vertexShader.replace(
          '#include <project_vertex>', `
          #include <project_vertex>
          vWaterXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
          vReflection = reflectionMatrix * vec4(vWaterXZ.x, -vWaterXZ.y, 0.0, 1.0);`);
        shader.fragmentShader = varyings + 'uniform sampler2D valleyMirror; uniform float flowTime;\n' + shader.fragmentShader;
      }
      const effect = water ? waterShader : drone ? rimShader : foliageShader;
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', effect + '\n#include <opaque_fragment>');
    };
  }

  function reflect(scene: THREE.Scene, camera: THREE.PerspectiveCamera, hidden: THREE.Object3D[],
      now: number, dt: number) {
    time.value += dt;
    const moved = !camera.matrixWorld.equals(previousView) || !camera.projectionMatrix.equals(previousProjection);
    if (!moved && now - lastReflection < (mobile ? 150 : 90)) return;
    if (camera.position.y <= WATER_LEVEL) return;
    previousView.copy(camera.matrixWorld);
    previousProjection.copy(camera.projectionMatrix);
    lastReflection = now;
    const restore: THREE.Object3D[] = [];
    for (const object of [...waterMeshes, ...hidden]) {
      if (object.visible) {
        restore.push(object);
        object.visible = false;
      }
    }
    try {
      mirror.onBeforeRender(renderer, scene, camera, mirror.geometry, mirror.material as THREE.Material, null!);
    } finally {
      for (const object of restore) object.visible = true;
    }
  }

  return {
    setup, reflect,
    rebuild() {
      for (const mesh of waterMeshes) if (!mesh.parent) waterMeshes.delete(mesh);
      lastReflection = -Infinity;
    },
    dispose() { mirror.geometry.dispose(); mirror.dispose(); waterMeshes.clear(); },
  };
}
