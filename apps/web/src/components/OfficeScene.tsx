import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Maximize2, Minus, Plus, RotateCcw } from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Worker, WorkerStatus } from '@amp/office-contracts';
import { createOfficeLayout, getWorkerPlacement, type DeskPosition, type WorkerPlacement, type OfficeLayout, type OfficeCameraPreset, type OfficeZoneId } from './scene-layout';
import { approximateWorkspace } from '../workspaces';

export interface OfficeSceneProps {
  workers: Worker[];
  selectedWorkerId: string | null;
  onSelectWorker: (id: string) => void;
  theme: string;
  focusWorkerId?: string | null;
  focusToken?: number;
}

type StandardMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
interface CharacterView {
  id: string;
  avatar: THREE.Group;
  desk: DeskPosition;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  legs: StandardMesh[];
  shoes: StandardMesh[];
  screen: THREE.MeshStandardMaterial;
  lamp: THREE.MeshStandardMaterial;
  selection: THREE.Mesh;
  halo: THREE.Mesh;
  marker: StandardMesh;
  labelPosition: THREE.Vector3;
  phase: number;
  previousStatus: WorkerStatus | null;
  placement: WorkerPlacement;
  waypoints: THREE.Vector3[];
  standing: number;
}
type CameraTarget = OfficeCameraPreset | OfficeZoneId;
interface ViewControls { zoom: (factor: number) => void; reset: () => void; focus: (preset: CameraTarget) => void; focusWorker: (id: string) => void; invalidate: () => void; }

const statusColors: Record<WorkerStatus, string> = {
  idle: '#8d9a98', working: '#27ac86', waiting_approval: '#dca64c', paused: '#8e9aba', error: '#df6e73',
};
const statusNames: Record<WorkerStatus, string> = {
  idle: 'Available · away', working: 'Working', waiting_approval: 'Needs approval', paused: 'Paused · away', error: 'Needs attention',
};
const shirts = ['#8e85d6', '#72a6ad', '#ce8d78', '#91ac80', '#c9a55d', '#809ac6', '#c58fa8'];

function accentFor(theme: string): string {
  if (/^#[0-9a-f]{6}$/i.test(theme)) return theme;
  if (/blue|ocean|sky/i.test(theme)) return '#6b94bb';
  if (/green|mint|sage|emerald/i.test(theme)) return '#75a493';
  if (/orange|amber|warm/i.test(theme)) return '#cb986c';
  if (/sand|walnut/i.test(theme)) return '#b99c78';
  if (/rose|pink/i.test(theme)) return '#bd8d9c';
  return '#9485bf';
}

function validColor(value: string, fallback: string): string { return /^#[0-9a-f]{6}$/i.test(value) ? value : fallback; }
function material(color: THREE.ColorRepresentation, options: THREE.MeshStandardMaterialParameters = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.82, metalness: 0.02, ...options });
}
function box(parent: THREE.Object3D, width: number, height: number, depth: number, color: THREE.ColorRepresentation, x: number, y: number, z: number, options?: THREE.MeshStandardMaterialParameters): StandardMesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material(color, options));
  mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh);
  return mesh;
}
function sphere(parent: THREE.Object3D, radius: number, color: THREE.ColorRepresentation, x: number, y: number, z: number): StandardMesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 14, 10), material(color));
  mesh.position.set(x, y, z); mesh.castShadow = true; parent.add(mesh); return mesh;
}
function cylinder(parent: THREE.Object3D, radiusTop: number, radiusBottom: number, height: number, color: THREE.ColorRepresentation, x: number, y: number, z: number, radialSegments = 12): StandardMesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radialSegments), material(color));
  mesh.position.set(x, y, z); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
}
function plant(parent: THREE.Object3D, x: number, z: number, scale = 1) {
  const group = new THREE.Group(); group.position.set(x, 0, z); group.scale.setScalar(scale); parent.add(group);
  cylinder(group, 0.23, 0.17, 0.4, '#d1a28b', 0, 0.2, 0);
  cylinder(group, 0.205, 0.205, 0.035, '#665947', 0, 0.4, 0);
  cylinder(group, 0.025, 0.025, 0.68, '#64846c', 0, 0.76, 0, 6);
  for (let index = 0; index < 7; index++) {
    const angle = index * 2.4;
    const leaf = sphere(group, 0.18, index % 2 ? '#789d82' : '#90ac87', Math.cos(angle) * 0.17, 0.72 + index * 0.08, Math.sin(angle) * 0.17);
    leaf.scale.set(0.7, 1.4, 0.9); leaf.rotation.z = Math.cos(angle) * 0.65;
  }
}
function smallPlant(parent: THREE.Object3D, x: number, y: number, z: number) {
  const pot = cylinder(parent, 0.10, 0.08, 0.16, '#e0ddd0', x, y + 0.08, z);
  pot.castShadow = false;
  const leaves = sphere(parent, 0.12, '#82a385', x, y + 0.23, z); leaves.scale.set(0.85, 1.25, 0.85);
}
function chair(parent: THREE.Object3D, x: number, z: number, color: string, rotation = 0) {
  const group = new THREE.Group(); group.position.set(x, 0, z); group.rotation.y = rotation; parent.add(group);
  cylinder(group, 0.24, 0.30, 0.055, '#64717b', 0, 0.10, 0, 12);
  cylinder(group, 0.035, 0.035, 0.43, '#79858a', 0, 0.32, 0, 8);
  box(group, 0.60, 0.11, 0.56, color, 0, 0.57, 0);
  const back = box(group, 0.58, 0.63, 0.11, color, 0, 0.94, 0.25); back.rotation.x = -0.07;
  for (const side of [-1, 1]) {
    box(group, 0.055, 0.24, 0.055, '#79858a', side * 0.31, 0.74, 0.04);
    box(group, 0.12, 0.05, 0.32, color, side * 0.31, 0.88, 0.01);
  }
  return group;
}
function mug(parent: THREE.Object3D, x: number, y: number, z: number, color = '#f1ede4') {
  cylinder(parent, 0.075, 0.065, 0.14, color, x, y + 0.07, z);
  cylinder(parent, 0.055, 0.055, 0.006, '#7e6553', x, y + 0.144, z);
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.043, 0.014, 6, 10), material(color)); handle.position.set(x + 0.073, y + 0.075, z); parent.add(handle);
}
function glassWall(parent: THREE.Object3D, x1: number, z1: number, x2: number, z2: number, height = 2.55) {
  const length = Math.hypot(x2 - x1, z2 - z1);
  if (length < 0.05) return;
  const angle = -Math.atan2(z2 - z1, x2 - x1), x = (x1 + x2) / 2, z = (z1 + z2) / 2;
  const glass = box(parent, length, height, 0.028, '#c9dde0', x, height / 2 + 0.05, z,
    { transparent: true, opacity: 0.10, roughness: 0.15, depthWrite: false, side: THREE.DoubleSide });
  glass.rotation.y = angle; glass.castShadow = false;
  for (const y of [0.13, height + 0.045]) {
    const rail = box(parent, length + 0.035, 0.055, 0.065, '#394347', x, y, z); rail.rotation.y = angle;
  }
  const sections = Math.max(1, Math.ceil(length / 1.9));
  for (let index = 0; index <= sections; index++) {
    const t = index / sections;
    box(parent, 0.055, height + 0.08, 0.055, '#394347', x1 + (x2 - x1) * t, height / 2 + 0.05, z1 + (z2 - z1) * t);
  }
  const stripe = box(parent, length, 0.075, 0.031, '#e1ece9', x, 1.09, z, { transparent: true, opacity: 0.36, depthWrite: false });
  stripe.rotation.y = angle; stripe.castShadow = false;
}
function woodZone(parent: THREE.Object3D, x: number, z: number, width: number, depth: number) {
  box(parent, width, 0.025, depth, '#d4bea1', x, 0.070, z);
  const count = Math.floor(depth / 0.37);
  for (let index = 1; index < count; index++) box(parent, width, 0.005, 0.009, '#cbb496', x, 0.086, z - depth / 2 + index * 0.37);
  box(parent, width, 0.025, 0.045, '#bbb7ad', x, 0.090, z + depth / 2);
}
function sofa(parent: THREE.Object3D, x: number, z: number, width: number, color: string, rotation = 0) {
  const group = new THREE.Group(); group.position.set(x, 0, z); group.rotation.y = rotation; parent.add(group);
  box(group, width, 0.42, 0.93, color, 0, 0.41, 0);
  box(group, width, 0.62, 0.16, color, 0, 0.81, -0.41);
  for (const side of [-1, 1]) {
    box(group, 0.15, 0.33, 0.93, color, side * (width / 2 - 0.065), 0.70, 0);
    for (const dz of [-0.31, 0.31]) box(group, 0.055, 0.21, 0.055, '#4c5557', side * (width / 2 - 0.24), 0.13, dz);
  }
  const seats = Math.max(2, Math.round(width / 0.85));
  for (let index = 0; index < seats; index++) box(group, (width - 0.33) / seats - 0.035, 0.12, 0.73, '#b9c2bf', -width / 2 + 0.165 + (index + 0.5) * (width - 0.33) / seats, 0.66, 0.015);
}
function cafeTable(parent: THREE.Object3D, x: number, z: number) {
  cylinder(parent, 0.66, 0.66, 0.09, '#e9e7df', x, 1.02, z, 20);
  cylinder(parent, 0.07, 0.24, 0.95, '#4c5759', x, 0.51, z);
  chair(parent, x - 1.02, z, '#4a5658', -Math.PI / 2); chair(parent, x + 1.02, z, '#4a5658', Math.PI / 2);
  mug(parent, x + 0.18, 1.07, z + 0.14); smallPlant(parent, x - 0.19, 1.07, z - 0.12);
}
function tree(parent: THREE.Object3D, x: number, z: number, scale = 1) {
  const group = new THREE.Group(); group.position.set(x, -0.23, z); group.scale.setScalar(scale); parent.add(group);
  cylinder(group, 0.10, 0.16, 1.9, '#9b8971', 0, 0.95, 0, 7);
  for (const [dx, dy, dz, radius, color] of [
    [-0.38, 2.25, 0.05, 0.73, '#8daf97'], [0.40, 2.35, 0.09, 0.78, '#9fbea0'],
    [-0.05, 2.88, -0.10, 0.81, '#adcaac'], [0.00, 2.28, -0.39, 0.65, '#94b79a'],
  ] as const) {
    const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 1), material(color, { flatShading: true }));
    crown.position.set(dx, dy, dz); crown.castShadow = true; group.add(crown);
  }
}
function receptionSign(parent: THREE.Object3D, x: number, y: number, z: number) {
  const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 80;
  const context = canvas.getContext('2d'); if (!context) return;
  context.fillStyle = '#b89e81'; context.fillRect(0, 0, 512, 80);
  context.fillStyle = '#fafaf4'; context.textAlign = 'center'; context.font = '500 29px system-ui'; context.fillText('R E C E P T I O N', 256, 51);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.85, 0.29), new THREE.MeshStandardMaterial({ map: texture, roughness: 1 }));
  sign.position.set(x, y, z); parent.add(sign);
}
function createRoom(scene: THREE.Scene, layout: OfficeLayout, accent: string) {
  const { width, depth } = layout, back = -depth / 2, front = depth / 2;
  const room = new THREE.Group(); scene.add(room);
  // A white tiled plate, not a small decorated room. Only the social zones use wood.
  box(room, width + 4.8, 0.055, depth + 4.8, '#dce9df', 0, -0.28, 0);
  box(room, width + 0.35, 0.25, depth + 0.35, '#c4ccca', 0, -0.13, 0);
  box(room, width, 0.08, depth, '#f0f1ed', 0, 0, 0);
  const tile = 1.8, nx = Math.ceil(width / tile), nz = Math.ceil(depth / tile);
  const tiles = new THREE.InstancedMesh(new THREE.BoxGeometry(tile - 0.014, 0.017, tile - 0.014), material('#f4f5f1'), nx * nz);
  const dummy = new THREE.Object3D(); const colors = ['#f2f3ef', '#f5f5f1', '#eeefec', '#f0f2ee'];
  for (let row = 0; row < nz; row++) for (let column = 0; column < nx; column++) {
    const w = Math.min(tile, width - column * tile), d = Math.min(tile, depth - row * tile);
    dummy.position.set(-width / 2 + column * tile + w / 2, 0.047, back + row * tile + d / 2); dummy.scale.set(w / tile, 1, d / tile); dummy.updateMatrix();
    const index = row * nx + column; tiles.setMatrixAt(index, dummy.matrix); tiles.setColorAt(index, new THREE.Color(colors[(row * 3 + column) % colors.length]));
  }
  tiles.receiveShadow = true; room.add(tiles);
  const teamZone = layout.zones.find((zone) => zone.id === 'team');
  if (teamZone) {
    const tint = new THREE.Color(accent).lerp(new THREE.Color('#ffffff'), 0.92);
    box(room, teamZone.width + 0.5, 0.007, teamZone.depth + 0.7, tint, teamZone.x, 0.061, teamZone.z + 0.5);
  }
  box(room, width, 0.18, 0.16, '#fafbf7', 0, 0.15, back + 0.02);
  box(room, 0.16, 0.18, depth, '#fafbf7', -width / 2 + 0.02, 0.15, 0);
  glassWall(room, -width / 2 + 0.02, back + 0.03, width / 2 - 0.02, back + 0.03, 2.85);
  glassWall(room, -width / 2 + 0.03, back + 0.03, -width / 2 + 0.03, front - 0.15, 2.85);

  // Manager cabin: warm floor, open doorway, visitor chairs, slim black glass frames.
  woodZone(room, -12.05, back + 3.9, 6.6, 6.8);
  glassWall(room, -8.75, back + 0.5, -8.75, back + 7.3);
  glassWall(room, -15.35, back + 7.3, -10.26, back + 7.3);
  glassWall(room, -8.84, back + 7.3, -8.75, back + 7.3);
  box(room, 1.42, 0.055, 0.065, '#394347', -9.55, 2.60, back + 7.3);
  box(room, 3.9, 0.72, 0.62, '#b9a184', -12.05, 0.42, back + 0.98);
  box(room, 3.96, 0.07, 0.69, '#eee8da', -12.05, 0.82, back + 0.98);
  for (let index = 0; index < 8; index++) box(room, 0.16, 0.28 + index % 3 * 0.06, 0.23, ['#cbd0c4', '#71858b', accent, '#d2b792'][index % 4] ?? accent, -13.25 + index * 0.20, 1.00, back + 0.98);
  chair(room, -12.90, back + 1.95, '#526063', Math.PI); chair(room, -11.20, back + 1.95, '#526063', Math.PI);
  plant(room, -14.65, back + 6.35, 1.1);

  // Relaxation area behind the work floor. The empty furniture never implies a meeting.
  box(room, 14.3, 0.023, 6.15, '#b4c4a4', -0.2, 0.067, back + 3.5);
  sofa(room, -3.8, back + 2.05, 4.1, '#9eaead');
  sofa(room, 0.0, back + 1.9, 2.45, '#9eaead');
  cylinder(room, 0.86, 0.86, 0.08, '#eee9dc', -2.1, 0.55, back + 4.25, 22);
  cylinder(room, 0.10, 0.23, 0.48, '#677878', -2.1, 0.27, back + 4.25);
  mug(room, -1.88, 0.60, back + 4.3); smallPlant(room, -2.3, 0.60, back + 4.1);
  for (const [x, z, color] of [[3.4, back + 2.5, '#d7c69b'], [5.0, back + 4.2, '#b9aab5'], [1.7, back + 4.65, '#a9bdc3']] as const) {
    const beanbag = sphere(room, 0.63, color, x, 0.39, z); beanbag.scale.set(1.1, 0.68, 0.98);
  }
  plant(room, 6.45, back + 1.35, 1.15);
  box(room, 14.3, 0.05, 0.08, '#a3b197', -0.2, 0.10, back + 6.57);

  // Pantry, café tables, light oak cabinets and a water cooler.
  woodZone(room, 12.1, back + 3.7, 6.3, 6.6);
  glassWall(room, 8.85, back + 0.4, 8.85, back + 5.8);
  box(room, 5.7, 0.98, 0.72, '#c9b397', 12.0, 0.55, back + 0.98);
  box(room, 5.86, 0.07, 0.84, '#f5f3ec', 12.0, 1.07, back + 0.98);
  for (let index = 0; index < 6; index++) box(room, 0.022, 0.73, 0.015, '#b7a084', 9.65 + index * 0.92, 0.56, back + 1.35);
  box(room, 0.55, 0.59, 0.48, '#3d4b50', 10.25, 1.40, back + 0.98);
  mug(room, 10.65, 1.11, back + 1.09); mug(room, 11.1, 1.11, back + 1.09);
  box(room, 0.58, 1.15, 0.58, '#eef1ed', 14.6, 0.63, back + 5.9);
  cylinder(room, 0.21, 0.19, 0.50, '#b9d3df', 14.6, 1.47, back + 5.9);
  cafeTable(room, 11.55, back + 3.7); cafeTable(room, 11.55, back + 6.0);
  plant(room, 15.0, back + 1.0, 1.05);

  // Front-left lounge with a clear free area for idle and paused workers.
  woodZone(room, -12.05, front - 4.25, 6.6, 6.8);
  sofa(room, -14.75, front - 3.95, 3.7, '#a9b3b4', Math.PI / 2);
  sofa(room, -12.35, front - 1.05, 3.7, '#a9b3b4', Math.PI);
  box(room, 2.1, 0.09, 1.25, '#e3d6bf', -12.0, 0.56, front - 3.7);
  for (const dx of [-0.73, 0.73]) for (const dz of [-0.37, 0.37]) box(room, 0.055, 0.48, 0.055, '#546060', -12 + dx, 0.29, front - 3.7 + dz);
  mug(room, -11.7, 0.61, front - 3.6); smallPlant(room, -12.3, 0.61, front - 3.9);
  plant(room, -15.0, front - 0.95, 1.18);

  // Glass focus room, with an unoccupied round table.
  const roomBack = front - 7.65, roomFront = front - 0.85;
  glassWall(room, -7.25, roomBack, -0.25, roomBack);
  glassWall(room, -7.25, roomBack, -7.25, roomFront);
  glassWall(room, -0.25, roomBack, -0.25, front - 3.25);
  glassWall(room, -7.25, roomFront, -2.2, roomFront);
  cylinder(room, 1.38, 1.38, 0.12, '#ebe8dd', -3.75, 1.04, front - 4.1, 28);
  cylinder(room, 0.13, 0.40, 0.98, '#536163', -3.75, 0.51, front - 4.1);
  for (let index = 0; index < 4; index++) {
    const angle = index * Math.PI / 2;
    chair(room, -3.75 + Math.sin(angle) * 1.8, front - 4.1 + Math.cos(angle) * 1.8, '#3d494c', angle);
  }
  plant(room, -6.5, roomBack + 0.75, 1.0);

  // The large meeting room is deliberately empty until real collaboration exists.
  glassWall(room, 2.4, roomBack, 14.9, roomBack);
  glassWall(room, 2.4, roomBack, 2.4, front - 3.2);
  glassWall(room, 14.9, roomBack, 14.9, roomFront);
  glassWall(room, 4.5, roomFront, 14.9, roomFront);
  box(room, 7.65, 0.13, 2.25, '#e8e2d3', 8.65, 1.05, front - 4.1);
  for (const dx of [-3.3, 3.3]) box(room, 0.14, 0.98, 1.35, '#455356', 8.65 + dx, 0.53, front - 4.1);
  for (const dx of [-2.8, -0.95, 0.95, 2.8]) {
    chair(room, 8.65 + dx, front - 2.45, '#39464a'); chair(room, 8.65 + dx, front - 5.75, '#39464a', Math.PI);
  }
  chair(room, 4.4, front - 4.1, '#39464a', -Math.PI / 2); chair(room, 12.9, front - 4.1, '#39464a', Math.PI / 2);
  box(room, 3.0, 1.4, 0.075, '#3d494d', 8.65, 1.85, roomBack + 0.10);
  box(room, 2.8, 1.2, 0.015, '#b6c6c9', 8.65, 1.85, roomBack + 0.15);
  smallPlant(room, 8.65, 1.13, front - 4.1); plant(room, 14.0, front - 1.7, 1.08);

  // A clean reception counter marks the entrance between the two front rooms.
  box(room, 2.25, 1.18, 0.78, '#b89e81', 1.15, 0.64, front - 1.7);
  box(room, 2.38, 0.09, 0.9, '#f4f4ee', 1.15, 1.27, front - 1.7);
  receptionSign(room, 1.15, 0.83, front - 1.303);
  box(room, 0.59, 0.38, 0.055, '#45535a', 1.4, 1.49, front - 1.75);
  box(room, 3.1, 0.02, 1.2, '#d5ddd7', 1.15, 0.07, front - 0.3);
  plant(room, -0.05, front - 0.6, 0.85);

  // Perimeter greenery lives outside the working floor.
  tree(room, -width / 2 - 1.45, back + 1.8, 1.1);
  tree(room, width / 2 + 1.45, back + 2.0, 1.16);
  tree(room, width / 2 + 1.5, front - 3.5, 1.12);
  for (const x of [-13.3, -9.8, 8.7, 12.3]) {
    box(room, 2.0, 0.42, 0.72, '#c5d0c7', x, -0.015, front + 1.15);
    for (const offset of [-0.55, 0, 0.55]) {
      const bush = sphere(room, 0.42, offset ? '#a2bca0' : '#90b298', x + offset, 0.36, front + 1.15); bush.scale.set(1, 0.70, 0.8);
    }
  }
}

function createDeskFurniture(station: THREE.Group, isManager: boolean, accent: string, index: number, status: WorkerStatus | null) {
  const deskWidth = isManager ? 3.08 : 3.30;
  const selection = new THREE.Mesh(new THREE.BoxGeometry(deskWidth + 0.13, 0.018, 2.78), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.46 }));
  selection.position.set(0, 0.068, 0.48); selection.visible = false; station.add(selection);
  box(station, deskWidth, 0.105, 1.12, isManager ? '#b99b79' : '#e9e5da', 0, 1.08, 0);
  box(station, deskWidth - 0.10, 0.025, 0.035, accent, 0, 1.147, -0.50);
  for (const side of [-1, 1]) {
    box(station, 0.075, 1.00, 0.075, '#455154', side * (deskWidth / 2 - 0.18), 0.55, -0.37);
    box(station, 0.075, 1.00, 0.075, '#455154', side * (deskWidth / 2 - 0.18), 0.55, 0.37);
    box(station, 0.075, 0.075, 0.82, '#455154', side * (deskWidth / 2 - 0.18), 0.12, 0);
  }
  box(station, 0.71, 0.025, 0.22, '#d8dcd6', 0, 1.151, 0.30);
  for (let line = 0; line < 3; line++) box(station, 0.57, 0.003, 0.008, '#adb9b5', 0, 1.165, 0.24 + line * 0.045);
  box(station, 0.105, 0.027, 0.16, '#e5e8e1', 0.47, 1.15, 0.29);
  box(station, 0.33, 0.025, 0.23, '#47575a', 0, 1.145, -0.17);
  box(station, 0.055, 0.18, 0.065, '#47575a', 0, 1.25, -0.20);
  box(station, 0.91, 0.56, 0.055, '#303c41', 0, 1.54, -0.22);
  const screen = box(station, 0.80, 0.45, 0.008, status ? '#c3d2d3' : '#536469', 0, 1.54, -0.188, { emissive: '#b0c9cd', emissiveIntensity: status === 'working' ? 0.15 : 0.025 }).material;
  if (status) for (let line = 0; line < 3; line++) box(station, line % 2 ? 0.42 : 0.56, 0.014, 0.005, '#e5eeea', -0.02, 1.67 - line * 0.09, -0.18);
  if (index % 4 === 0 || isManager) smallPlant(station, -deskWidth / 2 + 0.32, 1.14, -0.23);
  if (isManager) {
    mug(station, -1.02, 1.14, 0.25, '#eee9de');
    box(station, 0.40, 0.025, 0.31, '#a8b8ab', 1.02, 1.15, -0.11);
    cylinder(station, 0.13, 0.13, 0.035, '#bba77e', -0.90, 1.16, -0.25);
    cylinder(station, 0.018, 0.018, 0.47, '#bba77e', -0.90, 1.42, -0.25);
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.18, 14, 1, true), material('#c5b68e')); shade.position.set(-0.90, 1.69, -0.25); station.add(shade);
  }
  chair(station, 0, 0.98, isManager ? '#3d474a' : '#465357');
  const lamp = sphere(station, 0.055, status ? statusColors[status] : '#aab4b4', deskWidth / 2 - 0.12, 1.18, 0.38).material;
  lamp.emissive.set(status ? statusColors[status] : '#aab4b4'); lamp.emissiveIntensity = 0.10;
  return { screen, lamp, selection };
}

function createStation(scene: THREE.Scene, desk: DeskPosition, accent: string, index: number): CharacterView {
  const { worker, x, z } = desk;
  const station = new THREE.Group(); station.position.set(x, 0, z); scene.add(station);
  const shirt = validColor(worker.color, shirts[index % shirts.length] ?? accent);
  const { screen, lamp: statusLamp, selection } = createDeskFurniture(station, x < -8.7, accent, index, worker.status);
  const placement = getWorkerPlacement(desk, worker.status);
  const character = new THREE.Group(); character.position.set(placement.x, 0.025, placement.z); character.rotation.y = placement.rotation; scene.add(character);
  const skin = '#f7d835';
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.245, 0.30, 4, 14), material(skin)); torso.position.y = 1.04; torso.castShadow = true; character.add(torso);
  box(character, 0.465, 0.20, 0.42, shirt, 0, 0.80, 0);
  for (const side of [-1, 1]) box(character, 0.075, 0.27, 0.027, shirt, side * 0.135, 1.01, -0.225);
  const legs: StandardMesh[] = [], shoes: StandardMesh[] = [];
  for (const side of [-1, 1]) {
    legs.push(box(character, 0.14, 0.34, 0.16, '#397ed0', side * 0.14, 0.48, -0.15));
    shoes.push(box(character, 0.16, 0.09, 0.25, '#414a54', side * 0.14, 0.27, -0.22));
  }
  cylinder(character, 0.075, 0.075, 0.13, skin, 0, 1.36, 0);
  const head = new THREE.Group(); head.position.set(0, 1.61, -0.015); character.add(head);
  const face = new THREE.Mesh(new THREE.CapsuleGeometry(0.255, 0.11, 4, 14), material(skin)); face.scale.set(0.95, 1, 0.93); face.castShadow = true; head.add(face);
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.247, 0.028, 7, 20), material('#434d58')); band.rotation.x = Math.PI / 2; band.position.y = 0.01; head.add(band);
  for (const side of [-1, 1]) {
    const lens = sphere(head, 0.073, '#fafcfb', side * 0.098, 0.01, -0.267); lens.scale.z = 0.58;
    const frame = new THREE.Mesh(new THREE.TorusGeometry(0.088, 0.022, 7, 16), material('#aeb9c0', { metalness: 0.4, roughness: 0.4 })); frame.position.set(side * 0.098, 0.01, -0.267); head.add(frame);
    sphere(head, 0.028, '#303b45', side * 0.098, 0.008, -0.310);
    sphere(head, 0.009, '#ffffff', side * 0.098 - 0.009, 0.020, -0.331);
  }
  box(head, 0.065, 0.017, 0.017, '#5f6a72', 0, 0.01, -0.287);
  const strands = Math.abs(worker.avatar) % 3;
  for (let index = 0; index < strands; index++) {
    const strand = cylinder(head, 0.012, 0.014, 0.105, '#4b4540', (index - (strands - 1) / 2) * 0.07, 0.338, 0.015, 5); strand.rotation.z = (index - (strands - 1) / 2) * 0.4;
  }
  const leftArm = new THREE.Group(); leftArm.position.set(-0.27, 1.21, -0.04); character.add(leftArm);
  const rightArm = new THREE.Group(); rightArm.position.set(0.27, 1.21, -0.04); character.add(rightArm);
  for (const arm of [leftArm, rightArm]) {
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.19, 3, 8), material(shirt)); sleeve.position.set(0, -0.13, -0.03); sleeve.rotation.x = 0.55; arm.add(sleeve);
    const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.20, 3, 8), material(skin)); forearm.position.set(0, -0.24, -0.18); forearm.rotation.x = 1.04; arm.add(forearm);
    sphere(arm, 0.065, '#414a54', 0, -0.23, -0.34);
  }
  const halo = new THREE.Mesh(new THREE.RingGeometry(0.38, 0.43, 24), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.7, side: THREE.DoubleSide }));
  halo.rotation.x = -Math.PI / 2; halo.position.y = 0.075; halo.visible = false; character.add(halo);
  const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.105), material(statusColors[worker.status], { emissive: statusColors[worker.status], emissiveIntensity: 0.18 }));
  marker.position.set(0, 2.025, 0); marker.visible = false; character.add(marker);
  station.traverse((object) => { object.userData.workerId = worker.id; });
  character.traverse((object) => { object.userData.workerId = worker.id; });
  return { id: worker.id, avatar: character, desk, head, leftArm, rightArm, legs, shoes, screen, lamp: statusLamp, selection, halo, marker,
    labelPosition: new THREE.Vector3(placement.x, 2.27, placement.z), phase: index * 1.7, previousStatus: null,
    placement, waypoints: [], standing: placement.pose === 'standing' ? 1 : 0 };
}

/** Walk via the aisle when changing between a station and the shared break area. */
function motionPath(character: CharacterView, placement: WorkerPlacement, layout: OfficeLayout): THREE.Vector3[] {
  const current = character.avatar.position;
  const destination = new THREE.Vector3(placement.x, 0, placement.z);
  if (Math.hypot(current.x - destination.x, current.z - destination.z) < 0.03) return [];
  const laneX = layout.loungeLaneX;
  const inManagerCabin = character.desk.x < -8.7 && current.x < -8.65 && current.z < -layout.depth / 2 + 7.45;
  const fromLounge = current.x < laneX + 0.3 && !inManagerCabin;
  const point = (x: number, z: number) => new THREE.Vector3(x, 0, z);
  const exit = character.desk.exitPath.map((entry) => point(entry.x, entry.z));
  const points = placement.location === 'lounge'
    ? fromLounge
      ? [point(laneX, current.z), point(laneX, placement.z), destination]
      : [...exit, point(laneX, placement.z), destination]
    : fromLounge
      ? [point(laneX, current.z), ...exit.reverse(), destination]
      : [destination];
  return points.filter((entry, index) => {
    const previous = index ? points[index - 1] : current;
    return previous && Math.hypot(previous.x - entry.x, previous.z - entry.z) > 0.025;
  });
}

interface ScreenLabel { id: string; x: number; y: number; }
interface ScreenRect { left: number; top: number; right: number; bottom: number; }
function positionLabels(labels: ScreenLabel[], nodes: Map<string, HTMLButtonElement>, lines: Map<string, SVGLineElement>, width: number, height: number, selectedId: string | null, blocked: ScreenRect[]) {
  const occupied = [...blocked];
  labels.sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId) || a.y - b.y);
  for (const label of labels) {
    const node = nodes.get(label.id); if (!node) continue;
    const w = node.offsetWidth || 84, h = node.offsetHeight || 33;
    let chosenX = label.x, chosenY = label.y;
    let found = false;
    for (let radius = 0; radius < 9 && !found; radius++) {
      const offsets: { x: number; y: number }[] = [];
      for (let dx = -radius; dx <= radius; dx++) for (let dy = -radius; dy <= radius; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) === radius) offsets.push({ x: dx * (w + 5), y: dy * (h + 5) });
      }
      offsets.sort((a, b) => Math.abs(a.x) + Math.abs(a.y) * 1.1 - Math.abs(b.x) - Math.abs(b.y) * 1.1);
      for (const offset of offsets) {
        const x = THREE.MathUtils.clamp(label.x + offset.x, w / 2 + 8, width - w / 2 - 8);
        const y = THREE.MathUtils.clamp(label.y + offset.y, h + 82, height - 53);
        const rect = { left: x - w / 2, top: y - h, right: x + w / 2, bottom: y };
        if (occupied.some((other) => rect.left < other.right + 4 && rect.right > other.left - 4 && rect.top < other.bottom + 4 && rect.bottom > other.top - 4)) continue;
        chosenX = x; chosenY = y; occupied.push(rect); found = true; break;
      }
    }
    if (!found) {
      chosenX = THREE.MathUtils.clamp(label.x, w / 2 + 8, width - w / 2 - 8);
      chosenY = THREE.MathUtils.clamp(label.y, h + 82, height - 53);
    }
    node.style.transform = `translate3d(${chosenX}px,${chosenY}px,0) translate(-50%,-100%)`;
    node.style.visibility = 'visible';
    const line = lines.get(label.id);
    if (line) {
      line.setAttribute('x1', String(label.x)); line.setAttribute('y1', String(label.y + 7));
      line.setAttribute('x2', String(chosenX)); line.setAttribute('y2', String(chosenY));
      line.style.visibility = Math.hypot(chosenX - label.x, chosenY - label.y) > 12 ? 'visible' : 'hidden';
      line.style.opacity = label.id === selectedId ? '0.72' : '0.36';
    }
  }
}

function disposeScene(scene: THREE.Scene) {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
  scene.traverse((object) => {
    if (object instanceof THREE.DirectionalLight) object.shadow.dispose();
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    for (const entry of Array.isArray(object.material) ? object.material : [object.material]) materials.add(entry);
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((entry) => {
    const mapped = entry as THREE.MeshStandardMaterial;
    mapped.map?.dispose(); entry.dispose();
  });
}

export function OfficeScene({ workers, selectedWorkerId, onSelectWorker, theme, focusWorkerId = null, focusToken = 0 }: OfficeSceneProps) {
  const container = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const labelNodes = useRef(new Map<string, HTMLButtonElement>());
  const labelLines = useRef(new Map<string, SVGLineElement>());
  const zoneNodes = useRef(new Map<string, HTMLButtonElement>());
  const workerState = useRef(workers);
  const selected = useRef(selectedWorkerId);
  const onSelect = useRef(onSelectWorker);
  const pendingSelection = useRef<string | null>(null);
  const viewControls = useRef<ViewControls | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraTarget | 'worker'>('overview');
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const accent = accentFor(theme);
  const structuralKey = workers.map((worker) => `${worker.projectId}:${worker.id}:${worker.color}:${worker.avatar}:${worker.isManager}:${worker.workspace ?? ''}`).sort().join('|');
  const defaultLayout = useMemo(() => createOfficeLayout(workers), [structuralKey]); // Status updates keep camera and furniture intact.
  const priorityWorkerId = focusWorkerId && !defaultLayout.desks.some((desk) => desk.worker.id === focusWorkerId) ? focusWorkerId : null;
  const layout = useMemo(() => priorityWorkerId ? createOfficeLayout(workers, priorityWorkerId) : defaultLayout, [defaultLayout, priorityWorkerId]);
  const currentById = new Map(workers.map((worker) => [worker.id, worker]));
  const shownWorkers = layout.desks.map(({ worker }) => currentById.get(worker.id) ?? worker);
  const overflowWorkers = layout.overflow.map((worker) => currentById.get(worker.id) ?? worker);
  useEffect(() => { workerState.current = workers; selected.current = selectedWorkerId; onSelect.current = onSelectWorker; viewControls.current?.invalidate(); }, [workers, selectedWorkerId, onSelectWorker]);

  // The conversation drawer belongs to the app, outside this fullscreen element.
  const selectWorker = useCallback(async (id: string) => {
    pendingSelection.current = id;
    if (document.fullscreenElement === container.current) {
      try { await document.exitFullscreen(); }
      catch {
        if (document.fullscreenElement === container.current) {
          setSelectionNotice('Press Esc to leave full screen and open this worker.');
          return;
        }
      }
    }
    const choice = pendingSelection.current;
    pendingSelection.current = null;
    if (choice) { setSelectionNotice(null); onSelect.current(choice); }
  }, []);
  useEffect(() => {
    const finishSelection = () => {
      if (document.fullscreenElement === container.current || !pendingSelection.current) return;
      const choice = pendingSelection.current; pendingSelection.current = null;
      setSelectionNotice(null); onSelect.current(choice);
    };
    document.addEventListener('fullscreenchange', finishSelection);
    return () => { document.removeEventListener('fullscreenchange', finishSelection); pendingSelection.current = null; };
  }, []);

  useEffect(() => {
    const host = canvasHost.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch { setUnavailable(true); return; }
    setUnavailable(false);
    setCameraPreset('overview');
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = layout.desks.length < 18; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.setAttribute('aria-hidden', 'true'); renderer.domElement.style.touchAction = 'none'; host.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 220);
    const extent = layout.width + layout.depth + 4.8;
    const overviewPosition = new THREE.Vector3(extent * 0.67, extent * 1.02, extent * 0.79);
    camera.position.copy(overviewPosition);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.55, 0); controls.enablePan = false; controls.enableDamping = true; controls.dampingFactor = 0.09;
    controls.minPolarAngle = 0.40; controls.maxPolarAngle = 1.14; controls.minAzimuthAngle = 0.16; controls.maxAzimuthAngle = 1.39;
    controls.minZoom = 0.65; controls.maxZoom = 6.5; controls.zoomSpeed = 0.65;
    controls.update(); controls.saveState();
    scene.add(new THREE.HemisphereLight('#fffaf0', '#b5bcb5', 2.1));
    const sunlight = new THREE.DirectionalLight('#fff8e8', 3.2); sunlight.position.set(8, 17, 11); sunlight.castShadow = true;
    sunlight.shadow.mapSize.set(1024, 1024); sunlight.shadow.camera.left = -layout.width; sunlight.shadow.camera.right = layout.width;
    sunlight.shadow.camera.top = layout.depth; sunlight.shadow.camera.bottom = -layout.depth; sunlight.shadow.camera.near = 1; sunlight.shadow.camera.far = 60;
    sunlight.shadow.normalBias = 0.035; sunlight.shadow.bias = -0.0002; scene.add(sunlight);
    const bounce = new THREE.DirectionalLight('#dbeaf2', 0.8); bounce.position.set(-12, 7, -8); scene.add(bounce);
    createRoom(scene, layout, accent);
    for (const [index, desk] of layout.workstations.entries()) {
      if (layout.desks.some((assigned) => assigned.x === desk.x && assigned.z === desk.z)) continue;
      const furniture = new THREE.Group(); furniture.position.set(desk.x, 0, desk.z); scene.add(furniture);
      createDeskFurniture(furniture, false, accent, index, null);
    }
    const characters = layout.desks.map((desk, index) => createStation(scene, desk, accent, index));
    const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
    const projected = new THREE.Vector3(); let width = 1, height = 1, frame = 0, disposed = false, dirty = true, lastRender = 0;
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)'); let reducedMotion = motionPreference.matches;
    let cameraGoal: { position: THREE.Vector3; target: THREE.Vector3; zoom: number; workerId?: string } | null = null;
    const updateMotion = () => { reducedMotion = motionPreference.matches; dirty = true; };
    motionPreference.addEventListener('change', updateMotion);
    const resize = () => {
      const rect = host.getBoundingClientRect(); width = Math.max(rect.width, 1); height = Math.max(rect.height, 1);
      const aspect = width / height;
      const visibleHeight = Math.max(extent * 0.45 + 1.2, extent * 0.73 / aspect) * 1.04;
      camera.left = -visibleHeight * aspect / 2; camera.right = visibleHeight * aspect / 2;
      camera.top = visibleHeight / 2; camera.bottom = -visibleHeight / 2; camera.updateProjectionMatrix(); renderer.setSize(width, height, false); dirty = true;
    };
    const observer = new ResizeObserver(resize); observer.observe(host); resize();
    const markDirty = () => { dirty = true; }; controls.addEventListener('change', markDirty);
    const cancelFocus = () => { cameraGoal = null; }; controls.addEventListener('start', cancelFocus);
    const focus = (preset: CameraTarget) => {
      const zone = layout.zones.find((entry) => entry.id === preset);
      const target = preset === 'overview' ? new THREE.Vector3(0, 0.55, 0)
        : new THREE.Vector3(zone?.x ?? -0.3, 0.45, zone?.z ?? 0);
      const zoom = preset === 'overview' ? 1 : preset === 'team'
        ? Math.min(2.15, 1.25 + 8 / layout.workstations.length)
        : Math.min(5.8, Math.max(2.8, extent / 18));
      const offset = preset === 'overview' ? overviewPosition.clone().sub(new THREE.Vector3(0, 0.55, 0)) : camera.position.clone().sub(controls.target);
      const position = target.clone().add(offset);
      if (reducedMotion) { camera.position.copy(position); controls.target.copy(target); camera.zoom = zoom; camera.updateProjectionMatrix(); cameraGoal = null; }
      else cameraGoal = { position, target, zoom };
      dirty = true;
    };
    const focusWorker = (id: string) => {
      const character = characters.find((entry) => entry.id === id); if (!character) return;
      const target = new THREE.Vector3(character.avatar.position.x, 1.0, character.avatar.position.z);
      const position = target.clone().add(camera.position.clone().sub(controls.target));
      const zoom = THREE.MathUtils.clamp(extent / 15.5, 3.2, 6.3);
      if (reducedMotion) { camera.position.copy(position); controls.target.copy(target); camera.zoom = zoom; camera.updateProjectionMatrix(); cameraGoal = null; }
      else cameraGoal = { position, target, zoom, workerId: id };
      dirty = true;
    };
    viewControls.current = {
      zoom: (factor) => { cameraGoal = null; camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom); camera.updateProjectionMatrix(); dirty = true; },
      reset: () => { cameraGoal = null; controls.reset(); dirty = true; }, focus, focusWorker, invalidate: markDirty,
    };
    let pointerDown: { x: number; y: number } | null = null;
    const down = (event: PointerEvent) => { pointerDown = { x: event.clientX, y: event.clientY }; };
    const up = (event: PointerEvent) => {
      if (!pointerDown || Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > 6) { pointerDown = null; return; }
      pointerDown = null;
      const rect = renderer.domElement.getBoundingClientRect(); pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(scene.children, true).find((entry) => typeof entry.object.userData.workerId === 'string');
      if (hit) void selectWorker(hit.object.userData.workerId as string);
    };
    const contextLost = (event: Event) => { event.preventDefault(); disposed = true; cancelAnimationFrame(frame); setUnavailable(true); };
    renderer.domElement.addEventListener('pointerdown', down); renderer.domElement.addEventListener('pointerup', up); renderer.domElement.addEventListener('webglcontextlost', contextLost);
    const render = (time: number) => {
      if (disposed) return;
      frame = requestAnimationFrame(render);
      if (document.hidden || time - lastRender < 32) return;
      if (cameraGoal) {
        if (cameraGoal.workerId) {
          const character = characters.find((entry) => entry.id === cameraGoal?.workerId);
          if (character) {
            const offset = cameraGoal.position.clone().sub(cameraGoal.target);
            cameraGoal.target.set(character.avatar.position.x, 1.0, character.avatar.position.z);
            cameraGoal.position.copy(cameraGoal.target).add(offset);
          }
        }
        const factor = reducedMotion ? 1 : 0.14;
        camera.position.lerp(cameraGoal.position, factor); controls.target.lerp(cameraGoal.target, factor);
        camera.zoom = THREE.MathUtils.lerp(camera.zoom, cameraGoal.zoom, factor); camera.updateProjectionMatrix(); dirty = true;
        if (camera.position.distanceToSquared(cameraGoal.position) < 0.002 && Math.abs(camera.zoom - cameraGoal.zoom) < 0.002) {
          camera.position.copy(cameraGoal.position); controls.target.copy(cameraGoal.target); camera.zoom = cameraGoal.zoom; camera.updateProjectionMatrix(); cameraGoal = null;
        }
      }
      controls.update();
      if (!dirty && reducedMotion) return;
      const delta = Math.min(lastRender ? (time - lastRender) / 1000 : 0.033, 0.08);
      const labelsDirty = dirty;
      let anyMoving = false;
      lastRender = time; dirty = false;
      camera.updateMatrixWorld();
      const currentWorkers = new Map(workerState.current.map((worker) => [worker.id, worker]));
      const screenLabels: ScreenLabel[] = [];
      const roomLabels: ScreenRect[] = [];
      for (const zone of layout.zones) {
        const node = zoneNodes.current.get(zone.id); if (!node) continue;
        const z = zone.id === 'manager' ? -layout.depth / 2 + 7.1
          : zone.id === 'lounge' ? layout.depth / 2 - 7.25
          : zone.id === 'engagement' ? -layout.depth / 2 + 6.3
          : zone.id === 'pantry' ? -layout.depth / 2 + 7.0
          : zone.id === 'focus' || zone.id === 'meeting' ? layout.depth / 2 - 7.15
          : zone.id === 'team' ? -layout.depth / 2 + 7.7 : layout.depth / 2 - 0.10;
        projected.set(zone.x, 0.17, z).project(camera);
        const visible = projected.z > -1 && projected.z < 1 && Math.abs(projected.x) < 1.05 && Math.abs(projected.y) < 0.94;
        node.style.visibility = visible ? 'visible' : 'hidden';
        if (!visible) continue;
        const x = (projected.x * 0.5 + 0.5) * width, y = (-projected.y * 0.5 + 0.5) * height;
        node.style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
        const w = node.offsetWidth || 85, h = node.offsetHeight || 25;
        roomLabels.push({ left: x - w / 2, top: y - h / 2, right: x + w / 2, bottom: y + h / 2 });
      }
      for (const character of characters) {
        const worker = currentWorkers.get(character.id); if (!worker) continue;
        if (character.previousStatus !== worker.status) {
          const placement = getWorkerPlacement(character.desk, worker.status);
          character.waypoints = character.previousStatus === null ? [] : motionPath(character, placement, layout);
          character.placement = placement;
          if (character.previousStatus === null || reducedMotion) character.avatar.position.set(placement.x, 0.025, placement.z);
          character.lamp.color.set(statusColors[worker.status]); character.lamp.emissive.set(statusColors[worker.status]);
          character.screen.color.set(worker.status === 'working' ? '#b5d7d5' : worker.status === 'error' ? '#d3b3b0' : '#c7d3d0');
          character.marker.material.color.set(statusColors[worker.status]); character.marker.material.emissive.set(statusColors[worker.status]);
          character.previousStatus = worker.status;
        }
        if (reducedMotion && character.waypoints.length) {
          character.avatar.position.set(character.placement.x, 0.025, character.placement.z); character.waypoints = [];
        }
        let moving = false;
        const waypoint = character.waypoints[0];
        let desiredRotation = character.placement.rotation;
        if (waypoint) {
          const dx = waypoint.x - character.avatar.position.x, dz = waypoint.z - character.avatar.position.z;
          const distance = Math.hypot(dx, dz), step = Math.min(distance, delta * 4);
          if (distance > 0.01) {
            character.avatar.position.x += dx / distance * step; character.avatar.position.z += dz / distance * step;
            desiredRotation = Math.atan2(-dx, -dz); moving = true;
          }
          if (distance <= step + 0.01) character.waypoints.shift();
        }
        const rotationDifference = THREE.MathUtils.euclideanModulo(desiredRotation - character.avatar.rotation.y + Math.PI, Math.PI * 2) - Math.PI;
        anyMoving ||= moving;
        character.avatar.rotation.y += rotationDifference * (reducedMotion ? 1 : Math.min(1, delta * 10));
        const standingTarget = moving || character.placement.pose === 'standing' ? 1 : 0;
        character.standing = reducedMotion ? standingTarget : THREE.MathUtils.lerp(character.standing, standingTarget, Math.min(1, delta * 11));
        const working = worker.status === 'working' && !moving && character.waypoints.length === 0;
        const t = time / 1000 + character.phase;
        character.avatar.position.y = 0.025 + (moving && !reducedMotion ? Math.abs(Math.sin(t * 9)) * 0.035 : 0);
        character.head.rotation.z = (worker.status === 'paused' ? 0.09 : 0) + (reducedMotion ? 0 : Math.sin(t * (working ? 2.4 : 0.8)) * (working ? 0.035 : 0.013));
        character.head.position.y = 1.61 + (reducedMotion ? 0 : Math.sin(t * 1.2) * 0.009);
        const walkSwing = moving && !reducedMotion ? Math.sin(t * 9) * 0.17 : 0;
        character.leftArm.rotation.x = -0.8 * character.standing + (working && !reducedMotion ? Math.sin(t * 8) * 0.10 : walkSwing);
        character.rightArm.rotation.x = -0.8 * character.standing + (working && !reducedMotion ? Math.sin(t * 8 + 1.6) * 0.10 : -walkSwing);
        character.legs.forEach((leg, index) => {
          leg.scale.y = 1 + character.standing * 0.82; leg.position.y = 0.48 - character.standing * 0.08;
          leg.rotation.x = moving && !reducedMotion ? Math.sin(t * 9 + index * Math.PI) * 0.17 : 0;
        });
        character.shoes.forEach((shoe) => { shoe.position.y = 0.27 - character.standing * 0.175; shoe.position.z = -0.22 + character.standing * 0.16; });
        character.selection.visible = selected.current === worker.id;
        character.halo.visible = selected.current === worker.id;
        character.marker.visible = worker.status === 'waiting_approval' || worker.status === 'error';
        character.labelPosition.copy(character.avatar.position); character.labelPosition.y += 2.27;
        const label = labelNodes.current.get(worker.id);
        if (label) {
          projected.copy(character.labelPosition).project(camera);
          if (projected.z < -1 || projected.z > 1 || Math.abs(projected.x) > 1.08 || Math.abs(projected.y) > 1.08) { label.style.visibility = 'hidden'; const line = labelLines.current.get(worker.id); if (line) line.style.visibility = 'hidden'; }
          else screenLabels.push({ id: worker.id, x: (projected.x * 0.5 + 0.5) * width, y: (-projected.y * 0.5 + 0.5) * height });
        }
      }
      if (labelsDirty || anyMoving) positionLabels(screenLabels, labelNodes.current, labelLines.current, width, height, selected.current, roomLabels);
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(render);
    return () => {
      disposed = true; cancelAnimationFrame(frame); observer.disconnect(); motionPreference.removeEventListener('change', updateMotion);
      renderer.domElement.removeEventListener('pointerdown', down); renderer.domElement.removeEventListener('pointerup', up); renderer.domElement.removeEventListener('webglcontextlost', contextLost);
      controls.removeEventListener('change', markDirty); controls.removeEventListener('start', cancelFocus); controls.dispose(); viewControls.current = null;
      disposeScene(scene); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    };
  }, [layout, accent, selectWorker]);

  useEffect(() => {
    if (!focusWorkerId) return;
    setCameraPreset('worker'); viewControls.current?.focusWorker(focusWorkerId);
  }, [focusWorkerId, focusToken, layout, accent]);

  const focusRoom = (preset: CameraTarget) => { setCameraPreset(preset); viewControls.current?.focus(preset); };

  return <div className="office-scene-shell" ref={container} style={{ '--scene-accent': accent } as CSSProperties}>
    <style>{sceneStyles}</style>
    <div className={`office-scene-stage${unavailable ? ' is-fallback' : ''}`}>
      <div className="office-scene-canvas" ref={canvasHost} />
      {!unavailable && <>
        <div className="office-scene-presets" role="group" aria-label="Office camera views">{([
          ['overview', 'Overview'], ['team', 'Team floor'], ['manager', 'Manager'], ['lounge', 'Lounge'],
        ] as const).map(([preset, name]) => <button key={preset} type="button" aria-pressed={cameraPreset === preset} className={cameraPreset === preset ? 'is-active' : ''} onClick={() => focusRoom(preset)}>{name}</button>)}</div>
        <div className="office-scene-rooms" role="group" aria-label="Office rooms">{layout.zones.map((zone) => <button key={zone.id} type="button" ref={(node) => { if (node) zoneNodes.current.set(zone.id, node); else zoneNodes.current.delete(zone.id); }} className={`office-scene-zone${cameraPreset === zone.id ? ' is-active' : ''}`} onClick={() => focusRoom(zone.id)} aria-label={`Focus ${zone.label}`}>{zone.label}</button>)}</div>
        <div className="office-scene-labels" aria-label="Office workers">
          <svg className="office-scene-label-tethers" width="100%" height="100%" aria-hidden="true">{shownWorkers.map((worker) => <line key={worker.id} ref={(node) => { if (node) labelLines.current.set(worker.id, node); else labelLines.current.delete(worker.id); }} />)}</svg>
          {shownWorkers.map((worker) => <button key={worker.id}
            ref={(node) => { if (node) labelNodes.current.set(worker.id, node); else labelNodes.current.delete(worker.id); }}
            type="button" onClick={() => { void selectWorker(worker.id); }}
            className={`office-scene-label${selectedWorkerId === worker.id ? ' is-selected' : ''}${layout.desks.length > 14 && selectedWorkerId !== worker.id ? ' is-compact' : ''}`}
            aria-label={`Open ${worker.name}, workspace ${worker.workspace || 'unassigned'}${approximateWorkspace(worker.workspace) ? ', approximate position' : ''}, ${statusNames[worker.status]}`}
            aria-pressed={selectedWorkerId === worker.id}
            data-worker-location={worker.status === 'idle' || worker.status === 'paused' ? 'lounge' : worker.status === 'waiting_approval' ? 'review' : 'desk'}
            title={`${worker.name} · Workspace: ${worker.workspace || 'Unassigned desk'}${approximateWorkspace(worker.workspace) ? ' · approximate position' : ''} · ${statusNames[worker.status]}${worker.currentTask ? ` · ${worker.currentTask}` : ''}`}>
            <span className="office-scene-label-name">{worker.isManager && <span className="office-scene-manager-star" aria-hidden="true">✦</span>}{worker.name}</span>
            <span className="office-scene-label-workspace">{worker.workspace || 'Unassigned desk'}{approximateWorkspace(worker.workspace) ? ' · approximate' : ''}</span>
            <span className="office-scene-label-state"><i style={{ background: statusColors[worker.status] }} />{statusNames[worker.status]}</span>
          </button>)}
        </div>
        <div className="office-scene-navigation" aria-label="Office camera controls">
          <button type="button" aria-label="Zoom in on office" title="Zoom in" onClick={() => viewControls.current?.zoom(1.18)}><Plus size={15} /></button>
          <button type="button" aria-label="Zoom out of office" title="Zoom out" onClick={() => viewControls.current?.zoom(1 / 1.18)}><Minus size={15} /></button>
          <span />
          <button type="button" aria-label="Reset office camera" title="Reset view" onClick={() => { setCameraPreset('overview'); viewControls.current?.reset(); }}><RotateCcw size={14} /></button>
          <button type="button" aria-label="Expand office to full screen" title="Full screen" onClick={() => { void container.current?.requestFullscreen?.().catch(() => undefined); }}><Maximize2 size={14} /></button>
        </div>
      </>}
      {unavailable && <div className="office-scene-fallback">
        <div className="office-scene-fallback-heading"><strong>Your office team</strong><span>3D is unavailable on this device. Every worker is still one click away.</span></div>
        <div className="office-scene-fallback-grid">{shownWorkers.map((worker) => <button type="button" key={worker.id} onClick={() => { void selectWorker(worker.id); }} className={selectedWorkerId === worker.id ? 'is-selected' : ''}>
          <MiniDesk color={validColor(worker.color, accent)} status={worker.status} /><strong>{worker.name}</strong><span className="office-scene-label-workspace">{worker.workspace || 'Unassigned desk'}{approximateWorkspace(worker.workspace) ? ' · approximate' : ''}</span><span><i style={{ background: statusColors[worker.status] }} />{statusNames[worker.status]}</span>
        </button>)}</div>
      </div>}
      {!workers.length && !unavailable && <div className="office-scene-empty"><span>THE OFFICE IS READY</span><strong>A little room for big ideas.</strong><p>Add your first worker to give this office its team.</p></div>}
      {selectionNotice && <div className="office-scene-selection-notice" role="status">{selectionNotice}</div>}
    </div>
    {overflowWorkers.length > 0 && <div className="office-scene-overflow"><span>More of your team</span>{overflowWorkers.map((worker) => <button type="button" key={worker.id} onClick={() => { void selectWorker(worker.id); }}><i style={{ background: statusColors[worker.status] }} />{worker.name}</button>)}</div>}
  </div>;
}

function MiniDesk({ color, status }: { color: string; status: WorkerStatus }) {
  const away = status === 'idle' || status === 'paused';
  const standing = away || status === 'waiting_approval';
  return <svg width="104" height="78" viewBox="0 0 104 78" fill="none" aria-hidden="true">
    <ellipse cx="54" cy="66" rx="44" ry="9" fill="#d5d5c7" opacity=".5" />
    <path d="M12 42H76V48H12z" fill="#d2bea2" /><path d="M18 48H23V65H18zM66 48H71V65H66z" fill="#9ba59b" />
    <rect x="34" y="20" width="29" height="22" rx="2" fill="#53636c" /><rect x="37" y="23" width="23" height="16" rx="1" fill={status === 'working' ? '#b2d1d4' : '#ccd4d0'} />
    <rect x="37" y="44" width="22" height="4" rx="1" fill="#f3efe5" /><rect x="65" y="37" width="7" height="9" rx="2" fill="#f4eee0" />
    {standing ? <>
      <rect x="40" y="50" width="19" height="17" rx="4" fill="#acb8b6" /><path d="M43 67H56M49 67V73" stroke="#7e8e8d" strokeWidth="2" />
      <rect x="78" y="42" width="18" height="22" rx="7" fill={color} /><path d="M82 63V73M91 63V73" stroke="#397ed0" strokeWidth="5" strokeLinecap="round" />
      <rect x="78" y="21" width="18" height="22" rx="9" fill="#f7d835" /><path d="M78 30H96" stroke="#475464" strokeWidth="3" /><circle cx="83" cy="30" r="3.6" fill="#fff" stroke="#a7b3bc" strokeWidth="1.5" /><circle cx="91" cy="30" r="3.6" fill="#fff" stroke="#a7b3bc" strokeWidth="1.5" /><circle cx="83" cy="30" r="1.4" fill="#344054" /><circle cx="91" cy="30" r="1.4" fill="#344054" />
      {status === 'waiting_approval' && <path d="M87 7L91 12L87 17L83 12z" fill="#dca64c" />}
    </> : <>
      <rect x="38" y="47" width="22" height="24" rx="8" fill={color} /><rect x="39" y="32" width="20" height="24" rx="10" fill="#f7d835" /><path d="M39 42H59" stroke="#475464" strokeWidth="3" /><circle cx="45" cy="42" r="4" fill="#fff" stroke="#a7b3bc" strokeWidth="1.5" /><circle cx="53" cy="42" r="4" fill="#fff" stroke="#a7b3bc" strokeWidth="1.5" /><circle cx="45" cy="42" r="1.5" fill="#344054" /><circle cx="53" cy="42" r="1.5" fill="#344054" />
    </>}
    <path d="M27 39V31" stroke="#77947b" strokeWidth="3" /><ellipse cx="24" cy="31" rx="5" ry="3" fill="#89a184" transform="rotate(30 24 31)" /><ellipse cx="30" cy="28" rx="5" ry="3" fill="#9ab28d" transform="rotate(-35 30 28)" /><path d="M22 36H32L30 44H24z" fill="#e5dfd0" />
  </svg>;
}

const sceneStyles = `
.office-scene-shell{position:relative;width:100%;height:100%;min-height:420px;border:0;border-radius:0;overflow:hidden;background:#f1f4f8;isolation:isolate}
.office-scene-stage{position:relative;width:100%;height:calc(100dvh - 48px);min-height:420px;background:#f1f4f8;overflow:hidden}
.office-scene-shell:fullscreen{width:100vw;height:100dvh}.office-scene-shell:fullscreen .office-scene-stage{height:100dvh;min-height:100dvh}
.office-scene-canvas{position:absolute;inset:0}.office-scene-canvas canvas{display:block;width:100%;height:100%;outline:none}
.office-scene-presets{position:absolute;left:18px;bottom:16px;display:flex;align-items:center;gap:3px;padding:4px;background:#fffffff5;border:1px solid #dce2ea;border-radius:7px;box-shadow:0 2px 8px #3440540a;z-index:2}.office-scene-presets button{font-family:inherit;font-size:11px;line-height:1.3;font-weight:500;color:#667085;border:0;background:transparent;border-radius:4px;padding:7px 10px;cursor:pointer}.office-scene-presets button:hover{background:#f5f2fd;color:#6031dc}.office-scene-presets button.is-active{background:#f0eaff;color:#6031dc}.office-scene-presets button:focus-visible{outline:2px solid #6031dc;outline-offset:1px}
.office-scene-rooms{position:absolute;inset:0;pointer-events:none}.office-scene-zone{position:absolute;top:0;left:0;visibility:hidden;pointer-events:auto;white-space:nowrap;font:inherit;font-size:10px;font-weight:500;letter-spacing:.1px;color:#475467;padding:5px 10px;background:#ffffffed;border:1px solid #dde3eb;border-radius:5px;box-shadow:0 2px 6px #34405410;cursor:pointer;backdrop-filter:blur(5px);will-change:transform}.office-scene-zone:hover,.office-scene-zone.is-active{color:#6031dc;border-color:#cbb8f2;background:#fff}.office-scene-zone:focus-visible{outline:2px solid #6031dc;outline-offset:2px}
.office-scene-labels{position:absolute;inset:0;pointer-events:none}.office-scene-label{position:absolute;left:0;top:0;visibility:hidden;pointer-events:auto;display:flex;flex-direction:column;align-items:center;gap:3px;min-width:80px;max-width:150px;background:rgba(255,255,255,.95);border:1px solid #dde3eb;border-radius:6px;padding:6px 10px;box-shadow:0 2px 8px #3440540c;color:#344054;cursor:pointer;transition:background .18s,border-color .18s,box-shadow .18s;backdrop-filter:blur(7px);font-family:inherit;text-align:center;will-change:transform}
.office-scene-label-tethers{position:absolute;inset:0;overflow:visible;pointer-events:none}.office-scene-label-tethers line{stroke:#94a3b8;stroke-width:1;visibility:hidden}
.office-scene-label:hover{border-color:#a88ce8;box-shadow:0 3px 12px #34405414;background:#fff}.office-scene-label:focus-visible{outline:3px solid #6031dc;outline-offset:3px}.office-scene-label.is-selected{border-color:#6031dc;box-shadow:0 0 0 2px #6031dc15,0 4px 12px #34405412;background:#fff}
.office-scene-label-name{font-size:11px;line-height:1.2;font-weight:600;max-width:128px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.office-scene-manager-star{color:#6031dc;margin-right:4px;font-size:12px}.office-scene-label-workspace{font-size:9px;line-height:1.2;color:#667085;font-weight:400;max-width:128px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.office-scene-label-state{display:flex;align-items:center;gap:4px;font-size:9px;line-height:1.2;color:#475467;font-weight:400;white-space:nowrap}.office-scene-label-state i{width:4px;height:4px;border-radius:50%;flex:none}.office-scene-label.is-compact{min-width:0;max-width:95px;padding:4px 6px}.office-scene-label.is-compact .office-scene-label-state{display:none}.office-scene-label.is-compact .office-scene-label-name{font-size:9px;max-width:80px}.office-scene-label.is-compact .office-scene-label-workspace{font-size:8px;max-width:80px}
.office-scene-navigation{position:absolute;bottom:16px;right:18px;display:flex;align-items:center;gap:3px;background:#fffffff5;border:1px solid #dce2ea;border-radius:7px;padding:4px;box-shadow:0 2px 8px #3440540a;z-index:2}.office-scene-navigation button{width:30px;height:30px;display:grid;place-items:center;color:#667085;border:0;background:transparent;border-radius:4px;cursor:pointer}.office-scene-navigation button:hover{background:#f0eaff;color:#6031dc}.office-scene-navigation button:focus-visible{outline:2px solid #6031dc;outline-offset:1px}.office-scene-navigation>span{height:15px;width:1px;background:#e1e6ee;margin:0 3px}
.office-scene-selection-notice{position:absolute;left:50%;bottom:70px;transform:translateX(-50%);max-width:calc(100% - 40px);background:#fff;border:1px solid #d8dfeb;border-radius:7px;padding:10px 14px;font-size:12px;line-height:1.5;color:#344054;box-shadow:0 4px 18px #34405420;z-index:4}
.office-scene-overflow{position:absolute;left:18px;right:200px;bottom:66px;max-height:70px;overflow:auto;display:flex;flex-wrap:wrap;align-items:center;gap:6px;background:#ffffffed;border:1px solid #dce2ea;border-radius:6px;padding:9px 11px;font-size:10px;color:#667085;z-index:2}.office-scene-overflow>span{margin-right:7px}.office-scene-overflow button{display:flex;align-items:center;gap:5px;border:1px solid #e1e6ee;background:#fff;border-radius:4px;padding:5px 8px;font-family:inherit;font-size:10px;color:#475467;cursor:pointer}.office-scene-overflow button:hover{color:#6031dc;border-color:#cbb8f2}.office-scene-overflow i{width:4px;height:4px;border-radius:50%}
.office-scene-fallback{position:relative;padding:110px 24px 80px;height:100%;overflow:auto}.office-scene-fallback-heading{display:flex;flex-direction:column;gap:7px;color:#344054}.office-scene-fallback-heading strong{font-size:15px;font-weight:600}.office-scene-fallback-heading>span{font-size:12px;color:#667085}.office-scene-fallback-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:13px;margin-top:24px}.office-scene-fallback-grid button{display:flex;flex-direction:column;align-items:center;gap:6px;padding:15px 8px;background:#ffffffdf;border:1px solid #dce2ea;border-radius:7px;font-family:inherit;color:#344054;cursor:pointer}.office-scene-fallback-grid button.is-selected{border-color:#6031dc}.office-scene-fallback-grid strong{font-size:11px}.office-scene-fallback-grid button>span{display:flex;align-items:center;gap:5px;font-size:9px;color:#475467}.office-scene-fallback-grid i{width:4px;height:4px;border-radius:50%}
.office-scene-empty{position:absolute;left:50%;top:40%;transform:translate(-50%,-50%);width:min(300px,75%);text-align:center;padding:22px 25px;border-radius:8px;background:#fffffff2;border:1px solid #dce2ea;box-shadow:0 8px 25px #3440540a;pointer-events:none}.office-scene-empty>span{font-size:9px;letter-spacing:1.7px;color:#667085}.office-scene-empty strong{display:block;font-size:16px;font-weight:550;letter-spacing:-.3px;color:#344054;margin:12px 0 8px}.office-scene-empty p{font-size:12px;line-height:1.7;color:#667085;margin:0}
@media(max-width:700px){.office-scene-stage{height:calc(100dvh - 48px);min-height:420px}.office-scene-presets{bottom:60px;left:12px;gap:1px}.office-scene-presets button{font-size:10px;padding:7px 9px}.office-scene-zone{font-size:9px;padding:4px 7px}.office-scene-label{min-width:66px;padding:5px 7px;max-width:118px}.office-scene-label-name{font-size:10px;max-width:102px}.office-scene-label-state{font-size:9px}.office-scene-label-workspace{max-width:102px}.office-scene-navigation{right:12px;bottom:14px}.office-scene-overflow{left:12px;right:12px;bottom:108px;max-height:64px}.office-scene-selection-notice{bottom:105px}}
@media(prefers-reduced-motion:reduce){.office-scene-label{transition:none}}
`;
