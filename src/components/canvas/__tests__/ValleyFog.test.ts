import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createFogNoise, createValleyFog } from '../ValleyFog';

it('creates reproducible, repeating trilinear 3D noise', () => {
  const a = createFogNoise(8);
  const b = createFogNoise(8);
  expect(a.image.data).toEqual(b.image.data);
  expect(new Set(a.image.data).size).toBeGreaterThan(100);
  expect(a.image.data.length).toBe(512);
  expect([a.wrapS, a.wrapT, a.wrapR]).toEqual(Array(3).fill(THREE.RepeatWrapping));
  expect(a.minFilter).toBe(THREE.LinearFilter);
  a.dispose();
  b.dispose();
});

it('preserves custom material hooks and shares active/time uniforms across passes', () => {
  const fog = createValleyFog(true);
  const material = new THREE.MeshStandardMaterial();
  const original = vi.fn();
  material.onBeforeCompile = original;
  material.customProgramCacheKey = () => 'water';
  fog.setup(material);
  const compile = material.onBeforeCompile;
  fog.setup(material);
  expect(material.onBeforeCompile).toBe(compile);
  const shader = {
    uniforms: {},
    vertexShader: '#include <fog_pars_vertex>\n#include <fog_vertex>',
    fragmentShader: '#include <fog_pars_fragment>\n#include <fog_fragment>',
  } as Parameters<typeof material.onBeforeCompile>[0];
  compile(shader, {} as THREE.WebGLRenderer);
  expect(original).toHaveBeenCalledOnce();
  expect(material.customProgramCacheKey()).toBe('water|valley-volume-6');
  expect(shader.fragmentShader).toContain('texture(valleyFogNoise');
  expect(shader.vertexShader).toContain('mvPosition.xyz');
  fog.update(true, 0.25);
  expect(shader.uniforms.valleyFogEnabled.value).toBe(1);
  expect(shader.uniforms.valleyFogTime.value).toBe(0.25);
  fog.update(false, 0.25);
  expect(shader.uniforms.valleyFogEnabled.value).toBe(0);
  expect(shader.uniforms.valleyFogTime.value).toBe(0.25);
  material.dispose();
  fog.dispose();
});
