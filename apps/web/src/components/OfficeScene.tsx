import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Worker, WorkerStatus } from '@amp/office-contracts';
import { createOfficeLayout } from './scene-layout';

export interface OfficeSceneProps {
  workers: Worker[];
  selectedWorkerId: string | null;
  onSelectWorker: (id: string) => void;
  theme: string;
}

type StandardMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
interface CharacterView {
  id: string;
  head: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  screen: THREE.MeshStandardMaterial;
  lamp: THREE.MeshStandardMaterial;
  selection: THREE.Mesh;
  labelPosition: THREE.Vector3;
  phase: number;
  previousStatus: WorkerStatus | null;
}
interface ViewControls { zoom: (factor: number) => void; reset: () => void; invalidate: () => void; }

const statusColors: Record<WorkerStatus, string> = {
  idle: '#8d9a98', working: '#27ac86', waiting_approval: '#dca64c', paused: '#8e9aba', error: '#df6e73',
};
const statusNames: Record<WorkerStatus, string> = {
  idle: 'Ready', working: 'Working', waiting_approval: 'Needs approval', paused: 'Paused', error: 'Needs attention',
};
const shirts = ['#8e85d6', '#72a6ad', '#ce8d78', '#91ac80', '#c9a55d', '#809ac6', '#c58fa8'];

function accentFor(theme: string): string {
  if (/blue|ocean|sky/i.test(theme)) return '#6b94bb';
  if (/green|mint|sage/i.test(theme)) return '#75a493';
  if (/orange|amber|warm/i.test(theme)) return '#cb986c';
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
function wallPrint(parent: THREE.Object3D, x: number, y: number, z: number) {
  const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 256;
  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = '#eeece4'; context.fillRect(0, 0, 512, 256);
  context.fillStyle = '#7f8d83'; context.font = '600 35px system-ui'; context.textAlign = 'center'; context.fillText('A LITTLE FOCUS.', 256, 102);
  context.fillStyle = '#899a8b'; context.font = '600 35px system-ui'; context.fillText('A LOT OF POSSIBILITY.', 256, 157);
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  const print = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 1.05), new THREE.MeshStandardMaterial({ map: texture, roughness: 1 }));
  print.position.set(x, y, z); print.rotation.y = Math.PI / 2; parent.add(print);
}
function windowPanel(parent: THREE.Object3D, x: number, z: number) {
  box(parent, 2.18, 1.58, 0.12, '#efeee6', x, 2.16, z);
  box(parent, 1.96, 1.37, 0.06, '#bdd7df', x, 2.16, z + 0.08, { roughness: 0.45 });
  const cloud = new THREE.Group(); cloud.position.set(x - 0.27, 2.33, z + 0.12); parent.add(cloud);
  for (const [cx, cy, radius] of [[-0.27, 0, 0.14], [-0.08, 0.07, 0.18], [0.12, 0.01, 0.14], [0.29, -0.01, 0.10]]) {
    const puff = sphere(cloud, radius ?? 0.1, '#eef4ef', cx ?? 0, cy ?? 0, 0); puff.scale.z = 0.12;
  }
  box(parent, 0.07, 1.42, 0.09, '#efeee6', x, 2.16, z + 0.14);
  box(parent, 2.03, 0.065, 0.09, '#efeee6', x, 2.16, z + 0.14);
  box(parent, 2.30, 0.10, 0.27, '#f2f0e7', x, 1.36, z + 0.13);
}
function createRoom(scene: THREE.Scene, width: number, depth: number, accent: string) {
  const room = new THREE.Group(); scene.add(room);
  box(room, width + 0.15, 0.23, depth + 0.15, '#b9a38b', 0, -0.14, 0);
  const plankWidth = 1.86, plankDepth = 0.48;
  const columns = Math.ceil(width / plankWidth), rows = Math.ceil(depth / plankDepth);
  const planks = new THREE.InstancedMesh(new THREE.BoxGeometry(plankWidth - 0.012, 0.045, plankDepth - 0.009), material('#d6c4a9'), columns * rows);
  planks.receiveShadow = true;
  const dummy = new THREE.Object3D();
  const wood = ['#d2bfa3', '#d7c7af', '#dfcdb2', '#d7c2a5', '#d9c8ae'];
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const index = row * columns + column;
    dummy.position.set(-width / 2 + plankWidth * (column + 0.5), -0.01, -depth / 2 + plankDepth * (row + 0.5));
    dummy.scale.set(Math.min(plankWidth, width - column * plankWidth) / plankWidth, 1, Math.min(plankDepth, depth - row * plankDepth) / plankDepth);
    if (column === columns - 1) dummy.position.x = width / 2 - (width - column * plankWidth) / 2;
    if (row === rows - 1) dummy.position.z = depth / 2 - (depth - row * plankDepth) / 2;
    dummy.updateMatrix(); planks.setMatrixAt(index, dummy.matrix); planks.setColorAt(index, new THREE.Color(wood[(row * 7 + column * 3) % wood.length]));
  }
  room.add(planks);
  box(room, width + 0.12, 3.45, 0.16, '#e2e3db', 0, 1.70, -depth / 2);
  box(room, 0.16, 3.45, depth + 0.12, '#e8e8df', -width / 2, 1.70, 0);
  box(room, width, 0.16, 0.13, '#b6b4a3', 0, 0.08, -depth / 2 + 0.10);
  box(room, 0.13, 0.16, depth, '#b6b4a3', -width / 2 + 0.10, 0.08, 0);
  box(room, width + 0.26, 0.12, 0.25, '#c0c8c4', 0, 3.46, -depth / 2);
  box(room, 0.25, 0.12, depth + 0.26, '#c0c8c4', -width / 2, 3.46, 0);
  windowPanel(room, -1.75, -depth / 2 + 0.13);
  windowPanel(room, Math.min(width / 2 - 1.6, 3.2), -depth / 2 + 0.13);

  // The collaboration nook is decoration; no activity is inferred from it.
  const nookX = -width / 2 + 2.1, nookZ = -depth / 2 + 3.65;
  box(room, 3.8, 0.025, 4.1, '#b8c8bf', nookX, 0.035, nookZ);
  cylinder(room, 0.96, 0.96, 0.14, '#efeee5', nookX, 0.99, nookZ);
  cylinder(room, 0.12, 0.29, 0.91, '#c3c8c2', nookX, 0.49, nookZ);
  chair(room, nookX, nookZ + 1.17, '#9daaa4'); chair(room, nookX, nookZ - 1.17, '#9daaa4', Math.PI);
  chair(room, nookX - 1.17, nookZ, '#9daaa4', -Math.PI / 2); chair(room, nookX + 1.17, nookZ, '#9daaa4', Math.PI / 2);
  box(room, 0.62, 0.025, 0.42, '#c5d0c4', nookX - 0.13, 1.08, nookZ + 0.1);
  mug(room, nookX + 0.43, 1.07, nookZ - 0.33);
  wallPrint(room, -width / 2 + 0.095, 2.3, nookZ);
  const glass = box(room, 0.035, 2.15, 3.0, '#d0e5de', -width / 2 + 4.38, 1.09, nookZ, { transparent: true, opacity: 0.22, roughness: 0.1, depthWrite: false });
  glass.castShadow = false;
  for (const end of [-1, 1]) box(room, 0.07, 2.22, 0.07, '#b7c1b8', -width / 2 + 4.38, 1.12, nookZ + end * 1.48);
  box(room, 0.07, 0.07, 3.02, '#b7c1b8', -width / 2 + 4.38, 2.23, nookZ);

  // A quiet lounge and coffee station make the room feel lived in.
  const loungeZ = depth / 2 - 2.65;
  box(room, 3.6, 0.025, 3.5, '#d2d1bd', nookX, 0.035, loungeZ);
  box(room, 0.84, 0.51, 2.3, '#9baaa3', nookX - 1.18, 0.40, loungeZ);
  box(room, 0.18, 0.70, 2.3, '#aab8ae', nookX - 1.53, 0.81, loungeZ);
  for (const offset of [-0.77, 0, 0.77]) box(room, 0.69, 0.15, 0.70, '#b7c3b4', nookX - 1.13, 0.73, loungeZ + offset);
  for (const offset of [-1.12, 1.12]) box(room, 0.85, 0.30, 0.15, '#aab8ae', nookX - 1.18, 0.70, loungeZ + offset);
  cylinder(room, 0.61, 0.61, 0.09, '#efe9db', nookX + 0.22, 0.60, loungeZ);
  cylinder(room, 0.08, 0.20, 0.55, '#acb4aa', nookX + 0.22, 0.29, loungeZ);
  mug(room, nookX + 0.18, 0.65, loungeZ + 0.17, '#e3c698');
  smallPlant(room, nookX + 0.32, 0.65, loungeZ - 0.18);
  plant(room, -width / 2 + 0.62, depth / 2 - 0.65, 1.08);
  plant(room, width / 2 - 0.66, -depth / 2 + 0.66, 1.12);
  plant(room, -width / 2 + 0.66, -depth / 2 + 0.65, 0.92);

  // Shelves, coffee cups and a restrained server cabinet are visual furniture only.
  const cabinetX = -width / 2 + 0.48, cabinetZ = -0.2;
  box(room, 0.73, 1.0, 2.6, '#c8b79e', cabinetX, 0.52, cabinetZ);
  box(room, 0.81, 0.08, 2.7, '#eee8da', cabinetX + 0.01, 1.07, cabinetZ);
  box(room, 0.38, 0.46, 0.48, '#526368', cabinetX + 0.1, 1.33, cabinetZ - 0.58);
  box(room, 0.12, 0.06, 0.24, '#c6c8bf', cabinetX + 0.25, 1.16, cabinetZ - 0.58);
  mug(room, cabinetX + 0.23, 1.11, cabinetZ + 0.10);
  mug(room, cabinetX + 0.23, 1.11, cabinetZ + 0.42, '#b6b9a8');
  smallPlant(room, cabinetX + 0.1, 1.11, cabinetZ + 0.94);
  const rackX = width / 2 - 0.60, rackZ = -depth / 2 + 1.2;
  box(room, 0.72, 2.06, 0.64, '#56636b', rackX, 1.06, rackZ);
  for (let shelf = 0; shelf < 5; shelf++) {
    box(room, 0.59, 0.23, 0.045, '#697780', rackX, 0.40 + shelf * 0.32, rackZ + 0.34);
    box(room, 0.11, 0.025, 0.015, '#b8d5ce', rackX + 0.18, 0.40 + shelf * 0.32, rackZ + 0.367, { emissive: '#a7cbbd', emissiveIntensity: 0.15 });
  }
  box(room, 0.78, 0.09, 0.77, '#75838a', rackX, 2.14, rackZ);
  const backShelf = box(room, 1.9, 0.09, 0.38, '#c1ac90', -width / 2 + 2.2, 2.56, -depth / 2 + 0.22);
  backShelf.castShadow = false;
  for (let index = 0; index < 5; index++) box(room, 0.13, 0.30 + index % 2 * 0.07, 0.23, [accent, '#dfb67c', '#a2b6a3', '#8fa5b9', '#d4a5a0'][index] ?? accent, -width / 2 + 1.65 + index * 0.17, 2.76, -depth / 2 + 0.22);
}

function createStation(scene: THREE.Scene, worker: Worker, x: number, z: number, accent: string, index: number): CharacterView {
  const station = new THREE.Group(); station.position.set(x, 0, z); scene.add(station);
  const isManager = worker.isManager, shirt = validColor(worker.color, shirts[index % shirts.length] ?? accent);
  const rug = box(station, isManager ? 3.05 : 2.72, 0.025, 2.73, isManager ? '#d3cadd' : '#e2dac9', 0, 0.035, 0.46);
  rug.receiveShadow = true;
  const selection = new THREE.Mesh(new THREE.BoxGeometry(isManager ? 3.17 : 2.84, 0.022, 2.85), new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.65 }));
  selection.position.set(0, 0.027, 0.46); selection.visible = false; station.add(selection);
  const deskWidth = isManager ? 2.58 : 2.22;
  box(station, deskWidth, 0.13, 1.06, isManager ? '#b9a383' : '#e8dec7', 0, 1.08, 0);
  for (const side of [-1, 1]) {
    box(station, 0.10, 1.02, 0.10, '#89958e', side * (deskWidth / 2 - 0.16), 0.52, -0.34);
    box(station, 0.10, 1.02, 0.10, '#89958e', side * (deskWidth / 2 - 0.16), 0.52, 0.34);
  }
  box(station, 0.76, 0.045, 0.48, isManager ? '#9b8e7b' : '#d6cfbe', 0, 1.17, 0.17);
  box(station, 0.66, 0.028, 0.20, '#e8e8df', -0.04, 1.205, 0.28);
  for (let line = 0; line < 3; line++) box(station, 0.53, 0.004, 0.008, '#c2c5bb', -0.04, 1.222, 0.22 + line * 0.045);
  box(station, 0.11, 0.035, 0.17, '#e5e4da', 0.45, 1.21, 0.29);
  box(station, 0.36, 0.035, 0.27, '#6c7a7a', 0, 1.18, -0.19);
  box(station, 0.06, 0.19, 0.07, '#7b8988', 0, 1.29, -0.24);
  box(station, 0.87, 0.58, 0.075, '#45555d', 0, 1.60, -0.25);
  const screen = box(station, 0.75, 0.45, 0.012, '#bdd2d0', 0, 1.60, -0.206, { emissive: '#bdd2d0', emissiveIntensity: 0.12 }).material;
  for (let line = 0; line < 4; line++) box(station, line % 2 ? 0.40 : 0.50, 0.015, 0.008, line % 2 ? '#e6efe9' : '#d1e1dc', -0.035, 1.74 - line * 0.08, -0.193);
  smallPlant(station, deskWidth / 2 - 0.25, 1.15, -0.25);
  mug(station, -deskWidth / 2 + 0.25, 1.15, 0.13, isManager ? '#ddd0ea' : '#f5eee0');
  box(station, 0.37, 0.035, 0.25, '#c6b2d3', -deskWidth / 2 + 0.30, 1.17, -0.28);
  if (isManager) {
    const lamp = new THREE.Group(); lamp.position.set(-0.89, 1.16, -0.28); station.add(lamp);
    cylinder(lamp, 0.12, 0.12, 0.035, '#d3bc8d', 0, 0.02, 0);
    cylinder(lamp, 0.022, 0.022, 0.45, '#9d916f', 0, 0.25, 0);
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.17, 14, 1, true), material('#e4d9b9')); shade.position.set(0, 0.50, 0); lamp.add(shade);
  }
  chair(station, 0, 0.98, isManager ? '#82789f' : '#8d9da0');

  const character = new THREE.Group(); character.position.set(0, 0, 0.94); station.add(character);
  const skinTones = ['#e6c3a4', '#c49b7e', '#d8b59a', '#ad8268', '#efd1b2'];
  const skin = skinTones[Math.abs(worker.avatar) % skinTones.length] ?? '#e6c3a4';
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.23, 4, 12), material(shirt)); torso.position.y = 1.04; torso.castShadow = true; character.add(torso);
  for (const side of [-1, 1]) {
    box(character, 0.14, 0.34, 0.16, '#64717a', side * 0.14, 0.48, -0.15);
    box(character, 0.16, 0.09, 0.25, '#f0e9dc', side * 0.14, 0.27, -0.22);
  }
  cylinder(character, 0.075, 0.075, 0.13, skin, 0, 1.36, 0);
  const head = new THREE.Group(); head.position.set(0, 1.61, -0.015); character.add(head);
  const face = sphere(head, 0.255, skin, 0, 0, 0); face.scale.set(0.94, 1, 0.93);
  const hairColor = ['#635449', '#474849', '#a08768', '#6b5145', '#b29b79'][Math.abs(worker.avatar) % 5] ?? '#635449';
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.259, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.57), material(hairColor)); hair.position.set(0, 0.01, 0.025); head.add(hair);
  sphere(head, 0.045, skin, -0.247, -0.035, 0); sphere(head, 0.045, skin, 0.247, -0.035, 0);
  for (const side of [-1, 1]) sphere(head, 0.019, '#4c4942', side * 0.085, -0.01, -0.225);
  const leftArm = new THREE.Group(); leftArm.position.set(-0.27, 1.21, -0.04); character.add(leftArm);
  const rightArm = new THREE.Group(); rightArm.position.set(0.27, 1.21, -0.04); character.add(rightArm);
  for (const arm of [leftArm, rightArm]) {
    const sleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.19, 3, 8), material(shirt)); sleeve.position.set(0, -0.13, -0.03); sleeve.rotation.x = 0.55; arm.add(sleeve);
    const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.20, 3, 8), material(skin)); forearm.position.set(0, -0.24, -0.18); forearm.rotation.x = 1.04; arm.add(forearm);
    sphere(arm, 0.065, skin, 0, -0.23, -0.34);
  }
  const statusLamp = sphere(station, 0.085, statusColors[worker.status], -deskWidth / 2 + 0.12, 1.23, 0.43).material;
  statusLamp.emissive.set(statusColors[worker.status]); statusLamp.emissiveIntensity = 0.18;
  station.traverse((object) => { object.userData.workerId = worker.id; });
  return { id: worker.id, head, leftArm, rightArm, screen, lamp: statusLamp, selection, labelPosition: new THREE.Vector3(x, 2.27, z + 0.99), phase: index * 1.7, previousStatus: null };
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

export function OfficeScene({ workers, selectedWorkerId, onSelectWorker, theme }: OfficeSceneProps) {
  const container = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const labelNodes = useRef(new Map<string, HTMLButtonElement>());
  const workerState = useRef(workers);
  const selected = useRef(selectedWorkerId);
  const onSelect = useRef(onSelectWorker);
  const viewControls = useRef<ViewControls | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const accent = accentFor(theme);
  const structuralKey = workers.map((worker) => `${worker.projectId}:${worker.id}:${worker.color}:${worker.avatar}:${worker.isManager}`).join('|');
  const layout = useMemo(() => createOfficeLayout(workers), [structuralKey]); // Status updates keep camera and furniture intact.
  const currentById = new Map(workers.map((worker) => [worker.id, worker]));
  const shownWorkers = layout.desks.map(({ worker }) => currentById.get(worker.id) ?? worker);
  const overflowWorkers = layout.overflow.map((worker) => currentById.get(worker.id) ?? worker);
  useEffect(() => { workerState.current = workers; selected.current = selectedWorkerId; onSelect.current = onSelectWorker; viewControls.current?.invalidate(); }, [workers, selectedWorkerId, onSelectWorker]);

  useEffect(() => {
    const host = canvasHost.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
    } catch { setUnavailable(true); return; }
    setUnavailable(false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = layout.desks.length < 18; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.setAttribute('aria-hidden', 'true'); renderer.domElement.style.touchAction = 'none'; host.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 220);
    const extent = layout.width + layout.depth;
    camera.position.set(extent * 0.7, extent * 0.65, extent * 0.82);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.55, 0); controls.enablePan = false; controls.enableDamping = true; controls.dampingFactor = 0.09;
    controls.minPolarAngle = 0.59; controls.maxPolarAngle = 1.14; controls.minAzimuthAngle = 0.22; controls.maxAzimuthAngle = 1.30;
    controls.minZoom = 0.65; controls.maxZoom = 2.05; controls.zoomSpeed = 0.65;
    controls.update(); controls.saveState();
    scene.add(new THREE.HemisphereLight('#fffaf0', '#b5bcb5', 2.1));
    const sunlight = new THREE.DirectionalLight('#fff8e8', 3.2); sunlight.position.set(8, 17, 11); sunlight.castShadow = true;
    sunlight.shadow.mapSize.set(1024, 1024); sunlight.shadow.camera.left = -layout.width; sunlight.shadow.camera.right = layout.width;
    sunlight.shadow.camera.top = layout.depth; sunlight.shadow.camera.bottom = -layout.depth; sunlight.shadow.camera.near = 1; sunlight.shadow.camera.far = 60;
    sunlight.shadow.normalBias = 0.035; sunlight.shadow.bias = -0.0002; scene.add(sunlight);
    const bounce = new THREE.DirectionalLight('#dbeaf2', 0.8); bounce.position.set(-12, 7, -8); scene.add(bounce);
    createRoom(scene, layout.width, layout.depth, accent);
    const characters = layout.desks.map(({ worker, x, z }, index) => createStation(scene, worker, x, z, accent, index));
    const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
    const projected = new THREE.Vector3(); let width = 1, height = 1, frame = 0, disposed = false, dirty = true, lastRender = 0;
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)'); let reducedMotion = motionPreference.matches;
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
    viewControls.current = {
      zoom: (factor) => { camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom); camera.updateProjectionMatrix(); dirty = true; },
      reset: () => { controls.reset(); dirty = true; }, invalidate: markDirty,
    };
    let pointerDown: { x: number; y: number } | null = null;
    const down = (event: PointerEvent) => { pointerDown = { x: event.clientX, y: event.clientY }; };
    const up = (event: PointerEvent) => {
      if (!pointerDown || Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > 6) { pointerDown = null; return; }
      pointerDown = null;
      const rect = renderer.domElement.getBoundingClientRect(); pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(scene.children, true).find((entry) => typeof entry.object.userData.workerId === 'string');
      if (hit) onSelect.current(hit.object.userData.workerId as string);
    };
    const contextLost = (event: Event) => { event.preventDefault(); disposed = true; cancelAnimationFrame(frame); setUnavailable(true); };
    renderer.domElement.addEventListener('pointerdown', down); renderer.domElement.addEventListener('pointerup', up); renderer.domElement.addEventListener('webglcontextlost', contextLost);
    const render = (time: number) => {
      if (disposed) return;
      frame = requestAnimationFrame(render);
      if (document.hidden || time - lastRender < 32) return;
      controls.update();
      if (!dirty && reducedMotion) return;
      lastRender = time; dirty = false;
      const currentWorkers = new Map(workerState.current.map((worker) => [worker.id, worker]));
      for (const character of characters) {
        const worker = currentWorkers.get(character.id); if (!worker) continue;
        const working = worker.status === 'working';
        const t = time / 1000 + character.phase;
        character.head.rotation.z = reducedMotion ? 0 : Math.sin(t * (working ? 2.4 : 0.8)) * (working ? 0.035 : 0.013);
        character.head.position.y = 1.61 + (reducedMotion ? 0 : Math.sin(t * 1.2) * 0.009);
        character.leftArm.rotation.x = working && !reducedMotion ? Math.sin(t * 8) * 0.10 : 0;
        character.rightArm.rotation.x = working && !reducedMotion ? Math.sin(t * 8 + 1.6) * 0.10 : 0;
        character.selection.visible = selected.current === worker.id;
        if (character.previousStatus !== worker.status) {
          character.lamp.color.set(statusColors[worker.status]); character.lamp.emissive.set(statusColors[worker.status]);
          character.screen.color.set(working ? '#b5d7d5' : worker.status === 'error' ? '#d3b3b0' : '#c7d3d0');
          character.previousStatus = worker.status;
        }
        const label = labelNodes.current.get(worker.id);
        if (label) {
          projected.copy(character.labelPosition).project(camera);
          label.style.transform = `translate3d(${(projected.x * 0.5 + 0.5) * width}px,${(-projected.y * 0.5 + 0.5) * height}px,0) translate(-50%,-100%)`;
          label.style.visibility = projected.z < -1 || projected.z > 1 ? 'hidden' : 'visible';
        }
      }
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(render);
    return () => {
      disposed = true; cancelAnimationFrame(frame); observer.disconnect(); motionPreference.removeEventListener('change', updateMotion);
      renderer.domElement.removeEventListener('pointerdown', down); renderer.domElement.removeEventListener('pointerup', up); renderer.domElement.removeEventListener('webglcontextlost', contextLost);
      controls.removeEventListener('change', markDirty); controls.dispose(); viewControls.current = null;
      disposeScene(scene); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    };
  }, [layout, accent]);

  return <div className="office-scene-shell" ref={container} style={{ '--scene-accent': accent } as CSSProperties}>
    <style>{sceneStyles}</style>
    <div className={`office-scene-stage${unavailable ? ' is-fallback' : ''}`}>
      <div className="office-scene-canvas" ref={canvasHost} />
      {!unavailable && <>
        <div className="office-scene-caption"><span className="office-scene-caption-dot" /> YOUR TEAM, IN ONE PLACE</div>
        <div className="office-scene-labels" aria-label="Office workers">
          {shownWorkers.map((worker) => <button key={worker.id}
            ref={(node) => { if (node) labelNodes.current.set(worker.id, node); else labelNodes.current.delete(worker.id); }}
            type="button" onClick={() => onSelectWorker(worker.id)}
            className={`office-scene-label${selectedWorkerId === worker.id ? ' is-selected' : ''}${layout.desks.length > 14 && selectedWorkerId !== worker.id ? ' is-compact' : ''}`}
            aria-label={`Open ${worker.name}, ${statusNames[worker.status]}`}
            aria-pressed={selectedWorkerId === worker.id}
            title={`${worker.name} · ${statusNames[worker.status]}${worker.currentTask ? ` · ${worker.currentTask}` : ''}`}>
            <span className="office-scene-label-name">{worker.isManager && <span className="office-scene-manager-star" aria-hidden="true">✦</span>}{worker.name}</span>
            <span className="office-scene-label-state"><i style={{ background: statusColors[worker.status] }} />{statusNames[worker.status]}</span>
          </button>)}
        </div>
        <div className="office-scene-navigation" aria-label="Office camera controls">
          <button type="button" aria-label="Zoom in on office" title="Zoom in" onClick={() => viewControls.current?.zoom(1.18)}><Plus size={15} /></button>
          <button type="button" aria-label="Zoom out of office" title="Zoom out" onClick={() => viewControls.current?.zoom(1 / 1.18)}><Minus size={15} /></button>
          <span />
          <button type="button" aria-label="Reset office camera" title="Reset view" onClick={() => viewControls.current?.reset()}><RotateCcw size={14} /></button>
        </div>
        <div className="office-scene-hint">Drag to look around <span>·</span> Scroll to zoom</div>
      </>}
      {unavailable && <div className="office-scene-fallback">
        <div className="office-scene-fallback-heading"><strong>Your office team</strong><span>3D is unavailable on this device. Every worker is still one click away.</span></div>
        <div className="office-scene-fallback-grid">{shownWorkers.map((worker) => <button type="button" key={worker.id} onClick={() => onSelectWorker(worker.id)} className={selectedWorkerId === worker.id ? 'is-selected' : ''}>
          <MiniDesk color={validColor(worker.color, accent)} /><strong>{worker.name}</strong><span><i style={{ background: statusColors[worker.status] }} />{statusNames[worker.status]}</span>
        </button>)}</div>
      </div>}
      {!workers.length && !unavailable && <div className="office-scene-empty"><span>THE OFFICE IS READY</span><strong>A little room for big ideas.</strong><p>Add your first worker to give this office its team.</p></div>}
    </div>
    {overflowWorkers.length > 0 && <div className="office-scene-overflow"><span>More of your team</span>{overflowWorkers.map((worker) => <button type="button" key={worker.id} onClick={() => onSelectWorker(worker.id)}><i style={{ background: statusColors[worker.status] }} />{worker.name}</button>)}</div>}
  </div>;
}

function MiniDesk({ color }: { color: string }) {
  return <svg width="104" height="78" viewBox="0 0 104 78" fill="none" aria-hidden="true">
    <ellipse cx="52" cy="65" rx="37" ry="9" fill="#d5d5c7" opacity=".5" />
    <path d="M16 42H88V48H16z" fill="#d2bea2" /><path d="M22 48H27V65H22zM77 48H82V65H77z" fill="#9ba59b" />
    <rect x="39" y="20" width="29" height="22" rx="2" fill="#53636c" /><rect x="42" y="23" width="23" height="16" rx="1" fill="#b2d1d4" />
    <rect x="42" y="44" width="22" height="4" rx="1" fill="#f3efe5" /><rect x="69" y="37" width="8" height="9" rx="2" fill="#f4eee0" />
    <rect x="43" y="47" width="22" height="24" rx="8" fill={color} /><circle cx="54" cy="44" r="10" fill="#d9b494" /><path d="M44 42C44 29 64 29 64 42L61 39H48z" fill="#6a5848" />
    <path d="M27 39V31" stroke="#77947b" strokeWidth="3" /><ellipse cx="24" cy="31" rx="5" ry="3" fill="#89a184" transform="rotate(30 24 31)" /><ellipse cx="30" cy="28" rx="5" ry="3" fill="#9ab28d" transform="rotate(-35 30 28)" /><path d="M22 36H32L30 44H24z" fill="#e5dfd0" />
  </svg>;
}

const sceneStyles = `
.office-scene-shell{position:relative;width:100%;border-radius:16px;overflow:hidden;background:#f1f2eb;border:1px solid #e5e8de;isolation:isolate}
.office-scene-stage{position:relative;width:100%;height:clamp(430px,46vw,590px);min-height:430px;background:radial-gradient(ellipse at 54% 40%,#f9f9f1 0%,#f0f2ec 62%,#e7ece7 100%);overflow:hidden}
.office-scene-canvas{position:absolute;inset:0}.office-scene-canvas canvas{display:block;width:100%;height:100%;outline:none}
.office-scene-caption{position:absolute;top:21px;left:23px;display:flex;align-items:center;gap:7px;font-size:9px;line-height:1.2;font-weight:600;letter-spacing:1.7px;color:#86928a;pointer-events:none}.office-scene-caption-dot{width:5px;height:5px;border-radius:50%;background:#a5b49f}
.office-scene-labels{position:absolute;inset:0;pointer-events:none}.office-scene-label{position:absolute;left:0;top:0;visibility:hidden;pointer-events:auto;display:flex;flex-direction:column;align-items:center;gap:3px;min-width:80px;max-width:144px;background:rgba(255,255,251,.94);border:1px solid rgba(206,213,200,.8);border-radius:8px;padding:6px 10px;box-shadow:0 3px 10px #3842380d;color:#475447;cursor:pointer;transition:background .18s,border-color .18s,box-shadow .18s;backdrop-filter:blur(7px);font-family:inherit;text-align:center;will-change:transform}
.office-scene-label:hover{border-color:var(--scene-accent);box-shadow:0 4px 15px #38423819;background:#fff}.office-scene-label:focus-visible{outline:3px solid var(--scene-accent);outline-offset:3px}.office-scene-label.is-selected{border-color:var(--scene-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--scene-accent) 20%,transparent),0 5px 15px #38423817;background:#fff}
.office-scene-label-name{font-size:10px;line-height:1.2;font-weight:650;max-width:123px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.office-scene-manager-star{color:var(--scene-accent);margin-right:4px;font-size:12px}.office-scene-label-state{display:flex;align-items:center;gap:4px;font-size:8px;line-height:1.2;color:#899389;font-weight:450;white-space:nowrap}.office-scene-label-state i{width:4px;height:4px;border-radius:50%;flex:none}.office-scene-label.is-compact{min-width:0;max-width:90px;padding:4px 6px}.office-scene-label.is-compact .office-scene-label-state{display:none}.office-scene-label.is-compact .office-scene-label-name{font-size:8px;max-width:75px}
.office-scene-navigation{position:absolute;bottom:19px;right:21px;display:flex;align-items:center;gap:3px;background:rgba(255,255,251,.9);border:1px solid #dfe5d9;border-radius:9px;padding:4px;box-shadow:0 2px 5px #46533c06}.office-scene-navigation button{width:29px;height:29px;display:grid;place-items:center;color:#7b8879;border:0;background:transparent;border-radius:5px;cursor:pointer}.office-scene-navigation button:hover{background:#ecf0e6;color:#455741}.office-scene-navigation button:focus-visible{outline:2px solid var(--scene-accent);outline-offset:1px}.office-scene-navigation>span{height:15px;width:1px;background:#e1e6dc;margin:0 3px}
.office-scene-hint{position:absolute;bottom:25px;left:23px;color:#8d988b;font-size:9px;pointer-events:none}.office-scene-hint span{padding:0 7px;color:#b1baad}
.office-scene-overflow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;background:#f8faf4;border-top:1px solid #e2e7db;padding:13px 18px;font-size:10px;color:#83907e}.office-scene-overflow>span{margin-right:7px}.office-scene-overflow button{display:flex;align-items:center;gap:5px;border:1px solid #e0e6d9;background:#fff;border-radius:5px;padding:5px 8px;font-family:inherit;font-size:10px;color:#657260;cursor:pointer}.office-scene-overflow i{width:4px;height:4px;border-radius:50%}
.office-scene-fallback{position:relative;padding:26px 22px 24px;height:100%;overflow:auto}.office-scene-fallback-heading{display:flex;flex-direction:column;gap:7px;color:#6e7c68}.office-scene-fallback-heading strong{font-size:15px;font-weight:600}.office-scene-fallback-heading>span{font-size:11px;color:#8b9684}.office-scene-fallback-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(125px,1fr));gap:13px;margin-top:24px}.office-scene-fallback-grid button{display:flex;flex-direction:column;align-items:center;gap:6px;padding:15px 8px;background:#ffffffc9;border:1px solid #dfe6d7;border-radius:11px;font-family:inherit;color:#59694f;cursor:pointer}.office-scene-fallback-grid button.is-selected{border-color:var(--scene-accent)}.office-scene-fallback-grid strong{font-size:11px}.office-scene-fallback-grid button>span{display:flex;align-items:center;gap:5px;font-size:9px;color:#87947e}.office-scene-fallback-grid i{width:4px;height:4px;border-radius:50%}
.office-scene-empty{position:absolute;left:50%;top:40%;transform:translate(-50%,-50%);width:min(300px,75%);text-align:center;padding:22px 25px;border-radius:13px;background:rgba(255,255,248,.93);border:1px solid #e0e6d7;box-shadow:0 8px 25px #46533c0a;pointer-events:none}.office-scene-empty>span{font-size:8px;letter-spacing:1.7px;color:#9ba690}.office-scene-empty strong{display:block;font-size:16px;font-weight:550;letter-spacing:-.3px;color:#64745a;margin:12px 0 8px}.office-scene-empty p{font-size:11px;line-height:1.7;color:#8b9681;margin:0}
@media(max-width:700px){.office-scene-stage{height:430px;min-height:430px}.office-scene-caption{top:16px;left:16px;font-size:8px}.office-scene-label{min-width:66px;padding:5px 7px;max-width:111px}.office-scene-label-name{font-size:9px;max-width:95px}.office-scene-label-state{font-size:7px}.office-scene-hint{bottom:23px;left:15px;font-size:8px;max-width:calc(100% - 155px)}.office-scene-navigation{right:12px;bottom:14px}}
@media(prefers-reduced-motion:reduce){.office-scene-label{transition:none}}
`;
