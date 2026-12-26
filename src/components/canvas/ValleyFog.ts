import * as THREE from 'three';

// A small, tileable 3D noise volume. Linear sampling makes the fog continuous
// in world space rather than a collection of camera-facing mist planes.
export function createFogNoise(size = 32) {
  const data = new Uint8Array(size ** 3);
  let seed = 0x7ea9c15;
  for (let i = 0; i < data.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    data[i] = seed & 255;
  }
  const texture = new THREE.Data3DTexture(data, size, size, size);
  texture.format = THREE.RedFormat;
  texture.type = THREE.UnsignedByteType;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

const vertexPars = /* glsl */ `
#ifdef USE_FOG
varying vec3 vValleyFogWorld;
#endif
`;
const vertexFog = /* glsl */ `
#ifdef USE_FOG
  // Reconstruct from the actual projected position (including instances,
  // billboards and skinning), using the camera of this render pass.
  vValleyFogWorld = cameraPosition + mvPosition.xyz * mat3(viewMatrix);
#endif
`;

const fragmentPars = /* glsl */ `
#ifdef USE_FOG
varying vec3 vValleyFogWorld;
uniform highp sampler3D valleyFogNoise;
uniform float valleyFogEnabled;
uniform float valleyFogTime;

float valleyFogOpacity() {
  if (valleyFogEnabled < 0.5) return 0.0;
  vec3 ray = vValleyFogWorld - cameraPosition;
  float surfaceDistance = length(ray);
  if (surfaceDistance < 0.001) return 0.0;
  vec3 direction = ray / surfaceDistance;

  // Integrate only the part of the eye ray inside the low atmospheric slab
  // and in front of the visible surface. This also works in the reflected view.
  float start = 0.0;
  float end = surfaceDistance;
  if (abs(direction.y) < 0.0001) {
    if (cameraPosition.y < -3.0 || cameraPosition.y > 13.0) return 0.0;
  } else {
    float a = (-3.0 - cameraPosition.y) / direction.y;
    float b = (13.0 - cameraPosition.y) / direction.y;
    start = max(start, min(a, b));
    end = min(end, max(a, b));
  }
  if (end <= start) return 0.0;
  float stepLength = (end - start) / float(VALLEY_FOG_STEPS);
  float opticalDepth = 0.0;
  vec3 wind = vec3(valleyFogTime * 0.035, 0.0, valleyFogTime * 0.019);
  for (int i = 0; i < VALLEY_FOG_STEPS; ++i) {
    vec3 p = cameraPosition + direction * (start + (float(i) + 0.5) * stepLength);
    float height = exp(-max(p.y, 0.0) * 0.22) * (1.0 - smoothstep(8.0, 13.0, p.y));
    // Preserve route/marker contrast on the central mission table, with
    // denser banks around the foothills and ocean.
    float edge = smoothstep(0.72, 1.65, max(abs(p.x) / 19.0, abs(p.z) / 13.0));
    vec3 uvw = (p + wind) * vec3(0.013, 0.021, 0.013);
    float broad = texture(valleyFogNoise, uvw).r;
    float detail = texture(valleyFogNoise, uvw * 2.07 + vec3(0.27)).r;
    float density = smoothstep(0.17, 0.78, broad * 0.78 + detail * 0.22);
    opticalDepth += height * mix(0.009, 0.23, edge) * mix(0.16, 1.3, density) * stepLength;
  }
  // Beer–Lambert transmittance: actual path length and varying density
  // determine extinction, not simply the fragment's camera distance.
  return 1.0 - exp(-opticalDepth);
}
#endif
`;

const fragmentFog = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
  #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  float volume = valleyFogOpacity();
  fogFactor = 1.0 - (1.0 - fogFactor) * (1.0 - volume);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
#endif
`;

export function createValleyFog(mobile: boolean) {
  const noise = createFogNoise();
  const enabled = { value: 0 };
  const time = { value: 0 };
  const configured = new WeakSet<THREE.Material>();
  const sampleCount = mobile ? 6 : 10;

  function setup(material: THREE.Material) {
    if (configured.has(material)) return;
    configured.add(material);
    if (!(material as THREE.MeshBasicMaterial).fog || material instanceof THREE.ShaderMaterial) return;
    // Preserve cascaded shadows, custom water reflection, lighting and any
    // other existing compiler hooks. Only replace Three's fog stage.
    const compile = material.onBeforeCompile.bind(material);
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key + '|valley-volume-' + sampleCount;
    material.onBeforeCompile = (shader, renderer) => {
      compile(shader, renderer);
      Object.assign(shader.uniforms, {
        valleyFogEnabled: enabled, valleyFogTime: time, valleyFogNoise: { value: noise },
      });
      shader.vertexShader = shader.vertexShader
        .replace('#include <fog_pars_vertex>', '#include <fog_pars_vertex>\n' + vertexPars)
        .replace('#include <fog_vertex>', '#include <fog_vertex>\n' + vertexFog);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <fog_pars_fragment>', '#include <fog_pars_fragment>\n#define VALLEY_FOG_STEPS ' + sampleCount + '\n' + fragmentPars)
        .replace('#include <fog_fragment>', fragmentFog);
    };
    material.needsUpdate = true;
  }

  return {
    setup,
    apply(scene: THREE.Scene) {
      scene.traverse(object => {
        const material = (object as THREE.Mesh).material;
        if (Array.isArray(material)) material.forEach(setup);
        else if (material) setup(material);
      });
    },
    update(active: boolean, dt: number) {
      enabled.value = active ? 1 : 0;
      if (active) time.value += dt;
    },
    dispose() { noise.dispose(); },
  };
}
