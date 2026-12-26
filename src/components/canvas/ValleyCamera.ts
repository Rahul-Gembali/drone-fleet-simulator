import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type NavigationMode = 'orbit' | 'pan' | 'look';
const clamp = THREE.MathUtils.clamp;
const movement = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function turnView(direction: THREE.Vector3, dx: number, dy: number, height: number) {
  const spherical = new THREE.Spherical().setFromVector3(direction);
  const speed = 2.75 / Math.max(height, 1);
  spherical.theta -= dx * speed;
  spherical.phi = clamp(spherical.phi + dy * speed, 0.015, Math.PI - 0.015);
  return direction.setFromSpherical(spherical);
}

export function createNavigation(host: HTMLElement, camera: THREE.PerspectiveCamera,
    controls: OrbitControls, cancelAnimation: () => void, reset: () => void,
    canNavigate: () => boolean, pilot: () => boolean) {
  let mode: NavigationMode = 'orbit';
  const keys = new Set<string>();
  const direction = new THREE.Vector3(), motion = new THREE.Vector3();
  const right = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const pilotOffset = new THREE.Vector2();
  let drag: { x: number; y: number; id: number } | null = null;
  let pin: { node: HTMLElement; x: number; y: number; moved: boolean } | null = null;
  const events = new AbortController();
  const { signal } = events;

  function setMode(next: NavigationMode) {
    drag = null;
    if (mode === 'look' && next !== 'look') {
      // Re-anchor near the ground in front of the eye. A distant target left
      // above the horizon would fling the camera upward on the next orbit.
      camera.getWorldDirection(direction);
      direction.y = Math.min(-0.015, direction.y);
      direction.normalize();
      const distance = clamp(camera.position.y / -direction.y, 0.5, Math.max(5, camera.position.y * 3));
      controls.target.copy(camera.position).addScaledVector(direction, distance);
    }
    mode = next;
    controls.mouseButtons.LEFT = next === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = next === 'pan' ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    controls.touches.ONE = next === 'pan' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    controls.maxPolarAngle = next === 'look' ? Math.PI - 0.01 : Math.PI / 2;
    controls.screenSpacePanning = next === 'look';
    controls.zoomToCursor = next !== 'look';
  }
  setMode(mode);

  function translate(delta: THREE.Vector3) {
    camera.position.add(delta);
    controls.target.add(delta);
  }

  function zoom(amount: number) {
    if (pilot()) return;
    cancelAnimation();
    direction.subVectors(controls.target, camera.position);
    const distance = direction.length();
    if (mode === 'look') {
      translate(direction.normalize().multiplyScalar(amount * clamp(camera.position.y * 0.25, 0.4, 4)));
    } else {
      const radius = clamp(distance * Math.exp(-amount * 0.26), controls.minDistance, controls.maxDistance);
      camera.position.addScaledVector(direction.normalize(), distance - radius);
    }
    controls.update();
  }

  host.addEventListener('wheel', e => {
    if (mode !== 'look' || pilot() || !canNavigate()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    zoom(-clamp(e.deltaY * (e.deltaMode ? 0.25 : 0.01), -2, 2));
  }, { signal, capture: true, passive: false });

  // Free look rotates the line of sight around the eye, even over empty sky.
  host.addEventListener('pointerdown', e => {
    if (e.isPrimary) pin = null;
    if ((!pilot() && (mode !== 'look' || !canNavigate())) || e.button !== 0) return;
    if (!e.isPrimary) { e.stopImmediatePropagation(); return; }
    const node = (e.target as Element).closest('button');
    if (node) pin = { node, x: e.clientX, y: e.clientY, moved: false };
    e.stopImmediatePropagation();
    (node ?? host).setPointerCapture(e.pointerId);
    cancelAnimation();
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
  }, { signal, capture: true });

  // OrbitControls captures the pointer on its parent. Return capture to a
  // pressed label so taps keep working and drags bubble to the same controls.
  host.addEventListener('pointerdown', e => {
    const node = (e.target as Element).closest('button');
    if (node && e.isPrimary) {
      pin = { node, x: e.clientX, y: e.clientY, moved: false };
      node.setPointerCapture(e.pointerId);
    } else if (pin) pin.moved = true;
  }, { signal });

  host.addEventListener('pointermove', e => {
    if (pin && Math.hypot(e.clientX - pin.x, e.clientY - pin.y) > 6) pin.moved = true;
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (pilot()) {
      pilotOffset.x -= dx * 2.75 / host.clientHeight;
      pilotOffset.y = clamp(pilotOffset.y - dy * 2.75 / host.clientHeight, -1.25, 1.77);
    } else {
      direction.subVectors(controls.target, camera.position);
      controls.target.copy(camera.position).add(turnView(direction, dx, dy, host.clientHeight));
      camera.lookAt(controls.target);
    }
  }, { signal, capture: true });
  host.addEventListener('click', e => {
    if (e.detail && pin?.moved && pin.node.contains(e.target as Node)) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    pin = null;
  }, { signal, capture: true });
  const stopDrag = (e: PointerEvent) => {
    if (drag?.id === e.pointerId) {
      drag = null;
      e.stopImmediatePropagation();
    }
  };
  host.addEventListener('pointerup', stopDrag, { signal, capture: true });
  host.addEventListener('pointercancel', stopDrag, { signal, capture: true });
  window.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented ||
        (e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable=true], [role=dialog], [role=slider]') ||
        document.querySelector('[role=dialog][data-state=open]')) return;
    if (e.code === 'Home' && !e.repeat) { e.preventDefault(); reset(); return; }
    if (pilot() || !canNavigate() || !movement.has(e.code)) return;
    if (e.code.startsWith('Arrow') && (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    cancelAnimation();
    keys.add(e.code);
  }, { signal });
  window.addEventListener('keyup', e => keys.delete(e.code), { signal });
  window.addEventListener('blur', () => { keys.clear(); drag = null; pin = null; }, { signal });

  return {
    setMode, zoom, pilotOffset,
    get freeLook() { return mode === 'look'; },
    update(dt: number) {
      if (!keys.size || pilot() || !canNavigate()) return;
      const held = (a: string, b = a) => Number(keys.has(a) || keys.has(b));
      const distance = camera.position.distanceTo(controls.target);
      camera.getWorldDirection(direction);
      right.crossVectors(direction, up).normalize();
      if (mode !== 'look') direction.crossVectors(up, right).normalize();
      motion.copy(direction).multiplyScalar(held('KeyW', 'ArrowUp') - held('KeyS', 'ArrowDown'))
        .addScaledVector(right, held('KeyD', 'ArrowRight') - held('KeyA', 'ArrowLeft'));
      motion.y += held('KeyE') - held('KeyQ');
      const speed = mode === 'look' ? clamp(camera.position.y * 0.85, 1.6, 21) : clamp(distance * 0.48, 1.6, 35);
      translate(motion.normalize().multiplyScalar(dt * speed));
    },
    dispose() { events.abort(); },
  };
}
