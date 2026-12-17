import * as THREE from "three";
import type {
  CharacterPose,
  Previs3DScene,
  PrevisCamera,
  PrevisCharacter,
  PrevisProp,
} from "../schema/index.js";
import {
  aspectRatioToNumber,
  evaluateCameraAtTime,
  evaluateCharacterAtTime,
  focalLengthToVerticalFovDeg,
} from "./camera-math.js";
import { computeSunLighting } from "./sun-lighting.js";

export interface BuiltPrevisScene {
  scene: THREE.Scene;
  cameras: Map<string, THREE.PerspectiveCamera>;
  cameraHelpersGroup: THREE.Group;
  dispose: () => void;
}

const THEME_DEFAULTS = {
  studio: {
    bg: "#111622",
    ground: "#1f2636",
    grid1: "#3b4863",
    grid2: "#2a3347",
  },
  daylight: {
    bg: "#64748b",
    ground: "#475569",
    grid1: "#64748b",
    grid2: "#526175",
  },
  dusk: {
    bg: "#2b2135",
    ground: "#2a2838",
    grid1: "#4b415e",
    grid2: "#38324a",
  },
  night: {
    bg: "#070b14",
    ground: "#111827",
    grid1: "#1e293b",
    grid2: "#162032",
  },
  overcast: {
    bg: "#475569",
    ground: "#334155",
    grid1: "#4b5a70",
    grid2: "#3e4c61",
  },
} as const;

function createMatteMaterial(
  color: string,
  opacity = 1,
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    roughness: 0.85,
    metalness: 0.05,
    transparent: opacity < 1,
    opacity,
  });
}

function buildTerrainGroup(previs: Previs3DScene, bgHex: string): THREE.Group {
  const group = new THREE.Group();
  group.name = "terrain";
  const theme = THEME_DEFAULTS[previs.terrain.theme] ?? THEME_DEFAULTS.studio;
  const groundColor = previs.terrain.groundColor ?? theme.ground;

  const groundGeom = new THREE.PlaneGeometry(
    previs.terrain.width,
    previs.terrain.depth,
  );
  const groundMat = createMatteMaterial(groundColor);
  const groundMesh = new THREE.Mesh(groundGeom, groundMat);
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.receiveShadow = true;
  group.add(groundMesh);

  if (previs.terrain.showGrid) {
    const size = Math.max(previs.terrain.width, previs.terrain.depth);
    const divisions = Math.max(
      2,
      Math.round(size / Math.max(0.5, previs.terrain.gridSize)),
    );
    const grid = new THREE.GridHelper(
      size,
      divisions,
      theme.grid1,
      theme.grid2,
    );
    grid.position.y = 0.005;
    group.add(grid);
  }

  for (const zone of previs.terrain.zones ?? []) {
    const zoneHeight =
      zone.height ??
      (zone.kind === "road" || zone.kind === "water" ? 0.03 : 0.12);
    const zoneColor =
      zone.color ??
      (zone.kind === "water"
        ? "#1d4ed8"
        : zone.kind === "road"
          ? "#334155"
          : "#2b3242");
    const geom = new THREE.BoxGeometry(
      zone.size.width,
      Math.max(0.02, zoneHeight),
      zone.size.depth,
    );
    const mat = createMatteMaterial(
      zoneColor,
      zone.kind === "water" ? 0.78 : 1,
    );
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(
      zone.center.x,
      zone.center.y + Math.max(0.02, zoneHeight) / 2,
      zone.center.z,
    );
    if (zone.rotationY !== undefined) {
      mesh.rotation.y = zone.rotationY;
    }
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  if (previs.terrain.fogDensity && previs.terrain.fogDensity > 0) {
    group.userData.fogColor = bgHex;
  }

  return group;
}

export function buildPropGroup(prop: PrevisProp): THREE.Group {
  const group = new THREE.Group();
  group.name = `prop:${prop.id}`;
  const dims = prop.dimensions ?? { width: 1.6, height: 1.6, depth: 1.6 };
  const baseColor = prop.color ?? "#cbd5e1";
  const mainMat = createMatteMaterial(baseColor);
  const accentMat = createMatteMaterial("#94a3b8");

  if (prop.kind === "building") {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(dims.width, dims.height, dims.depth),
      mainMat,
    );
    body.position.y = dims.height / 2;
    body.castShadow = prop.castShadow;
    body.receiveShadow = true;
    group.add(body);

    const parapet = new THREE.Mesh(
      new THREE.BoxGeometry(dims.width + 0.16, 0.22, dims.depth + 0.16),
      accentMat,
    );
    parapet.position.y = dims.height + 0.11;
    parapet.castShadow = prop.castShadow;
    group.add(parapet);
  } else if (prop.kind === "wall") {
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(dims.width, dims.height, dims.depth),
      mainMat,
    );
    wall.position.y = dims.height / 2;
    wall.castShadow = prop.castShadow;
    wall.receiveShadow = true;
    group.add(wall);
  } else if (prop.kind === "vehicle") {
    const w = dims.width;
    const h = dims.height;
    const d = dims.depth;
    const chassis = new THREE.Mesh(
      new THREE.BoxGeometry(w, h * 0.42, d),
      mainMat,
    );
    chassis.position.y = h * 0.35;
    chassis.castShadow = prop.castShadow;
    group.add(chassis);

    const cabin = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.84, h * 0.36, d * 0.52),
      accentMat,
    );
    cabin.position.set(0, h * 0.72, -d * 0.04);
    cabin.castShadow = prop.castShadow;
    group.add(cabin);

    const wheelGeom = new THREE.CylinderGeometry(h * 0.22, h * 0.22, 0.22, 12);
    wheelGeom.rotateZ(Math.PI / 2);
    const wheelMat = createMatteMaterial("#1e293b");
    const wheelOffsets: Array<[number, number]> = [
      [-w * 0.48, d * 0.32],
      [w * 0.48, d * 0.32],
      [-w * 0.48, -d * 0.32],
      [w * 0.48, -d * 0.32],
    ];
    for (const [wx, wz] of wheelOffsets) {
      const wheel = new THREE.Mesh(wheelGeom, wheelMat);
      wheel.position.set(wx, h * 0.22, wz);
      wheel.castShadow = prop.castShadow;
      group.add(wheel);
    }
  } else if (prop.kind === "furniture") {
    const top = new THREE.Mesh(
      new THREE.BoxGeometry(dims.width, 0.08, dims.depth),
      mainMat,
    );
    top.position.y = dims.height - 0.04;
    top.castShadow = prop.castShadow;
    top.receiveShadow = true;
    group.add(top);

    const legGeom = new THREE.BoxGeometry(0.07, dims.height - 0.08, 0.07);
    const lx = Math.max(0.1, dims.width / 2 - 0.08);
    const lz = Math.max(0.1, dims.depth / 2 - 0.08);
    for (const [ox, oz] of [
      [-lx, -lz],
      [lx, -lz],
      [-lx, lz],
      [lx, lz],
    ] as Array<[number, number]>) {
      const leg = new THREE.Mesh(legGeom, accentMat);
      leg.position.set(ox, (dims.height - 0.08) / 2, oz);
      leg.castShadow = prop.castShadow;
      group.add(leg);
    }
  } else if (prop.kind === "glb") {
    // 离线与白模阶段渲染边界体块并标记资源引用，后续可由宿主 GLTFLoader 替换。
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(dims.width, dims.height, dims.depth),
      createMatteMaterial(baseColor, 0.72),
    );
    box.position.y = dims.height / 2;
    box.castShadow = prop.castShadow;
    box.userData.glbUrl = prop.glbUrl;
    box.userData.assetId = prop.assetId;
    group.add(box);
  } else {
    let geom: THREE.BufferGeometry;
    const shape = prop.primitive ?? "box";
    switch (shape) {
      case "cylinder":
        geom = new THREE.CylinderGeometry(
          dims.width / 2,
          dims.width / 2,
          dims.height,
          16,
        );
        break;
      case "sphere":
        geom = new THREE.SphereGeometry(dims.width / 2, 16, 12);
        break;
      case "cone":
        geom = new THREE.ConeGeometry(dims.width / 2, dims.height, 16);
        break;
      case "plane":
        geom = new THREE.PlaneGeometry(dims.width, dims.depth);
        geom.rotateX(-Math.PI / 2);
        break;
      default:
        geom = new THREE.BoxGeometry(dims.width, dims.height, dims.depth);
    }
    const mesh = new THREE.Mesh(geom, mainMat);
    mesh.position.y = shape === "plane" ? 0.02 : dims.height / 2;
    mesh.castShadow = prop.castShadow;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  group.position.set(prop.position.x, prop.position.y, prop.position.z);
  group.rotation.set(prop.rotation.x, prop.rotation.y, prop.rotation.z);
  group.scale.set(prop.scale.x, prop.scale.y, prop.scale.z);
  return group;
}

interface PoseAngles {
  hipsOffsetY: number;
  hipsRotX: number;
  spineRotX: number;
  headRotX: number;
  leftLegRotX: number;
  rightLegRotX: number;
  leftArmRotX: number;
  rightArmRotX: number;
}

const POSE_TABLE: Record<CharacterPose, PoseAngles> = {
  stand: {
    hipsOffsetY: 0,
    hipsRotX: 0,
    spineRotX: 0,
    headRotX: 0,
    leftLegRotX: 0,
    rightLegRotX: 0,
    leftArmRotX: 0.05,
    rightArmRotX: 0.05,
  },
  walk: {
    hipsOffsetY: 0,
    hipsRotX: 0,
    spineRotX: 0.08,
    headRotX: 0,
    leftLegRotX: -0.42,
    rightLegRotX: 0.36,
    leftArmRotX: 0.35,
    rightArmRotX: -0.35,
  },
  sit: {
    hipsOffsetY: -0.34,
    hipsRotX: 0,
    spineRotX: -0.06,
    headRotX: 0,
    leftLegRotX: -1.3,
    rightLegRotX: -1.3,
    leftArmRotX: -0.35,
    rightArmRotX: -0.35,
  },
  kneel: {
    hipsOffsetY: -0.38,
    hipsRotX: 0,
    spineRotX: 0.04,
    headRotX: 0,
    leftLegRotX: 1.25,
    rightLegRotX: -0.5,
    leftArmRotX: 0.1,
    rightArmRotX: 0.1,
  },
  crouch: {
    hipsOffsetY: -0.32,
    hipsRotX: 0,
    spineRotX: 0.38,
    headRotX: -0.22,
    leftLegRotX: -0.9,
    rightLegRotX: -0.9,
    leftArmRotX: -0.3,
    rightArmRotX: -0.3,
  },
  lie: {
    hipsOffsetY: -0.68,
    hipsRotX: 1.5,
    spineRotX: 0,
    headRotX: 0,
    leftLegRotX: 0,
    rightLegRotX: 0,
    leftArmRotX: 0,
    rightArmRotX: 0,
  },
  talk: {
    hipsOffsetY: 0,
    hipsRotX: 0,
    spineRotX: 0.04,
    headRotX: 0.08,
    leftLegRotX: 0,
    rightLegRotX: 0,
    leftArmRotX: -0.45,
    rightArmRotX: -0.2,
  },
  point: {
    hipsOffsetY: 0,
    hipsRotX: 0,
    spineRotX: 0.05,
    headRotX: 0,
    leftLegRotX: 0,
    rightLegRotX: 0,
    leftArmRotX: 0.05,
    rightArmRotX: -1.45,
  },
};

export function buildMannequinGroup(
  character: PrevisCharacter,
  timeSec = 0,
): THREE.Group {
  const evaluated = evaluateCharacterAtTime(character, timeSec);
  const scale = character.height / 1.72;
  const pose = POSE_TABLE[evaluated.pose] ?? POSE_TABLE.stand;

  const root = new THREE.Group();
  root.name = `character:${character.id}`;
  root.position.set(
    evaluated.position.x,
    evaluated.position.y,
    evaluated.position.z,
  );
  root.rotation.y = (evaluated.facingDeg * Math.PI) / 180;
  root.scale.setScalar(scale);

  const bodyMat = createMatteMaterial(character.color ?? "#60a5fa");
  const jointMat = createMatteMaterial("#e2e8f0");

  const hips = new THREE.Group();
  hips.position.set(0, 0.88 + pose.hipsOffsetY, 0);
  hips.rotation.x = pose.hipsRotX;
  root.add(hips);

  const pelvis = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.16, 0.2),
    jointMat,
  );
  pelvis.castShadow = true;
  hips.add(pelvis);

  const spine = new THREE.Group();
  spine.position.set(0, 0.08, 0);
  spine.rotation.x = pose.spineRotX;
  hips.add(spine);

  const torso = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.16, 0.28, 6, 12),
    bodyMat,
  );
  torso.position.y = 0.24;
  torso.castShadow = true;
  spine.add(torso);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.56, 0);
  headGroup.rotation.x = pose.headRotX;
  spine.add(headGroup);

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.125, 14, 10),
    jointMat,
  );
  head.position.y = 0.12;
  head.castShadow = true;
  headGroup.add(head);

  // 朝向指示面罩，便于导演在白模视图一眼辨认人物视线方向。
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.14, 0.05, 0.06),
    createMatteMaterial("#0f172a"),
  );
  visor.position.set(0, 0.13, 0.11);
  headGroup.add(visor);

  const buildLimb = (
    radius: number,
    length: number,
    offsetX: number,
    offsetY: number,
    rotX: number,
  ): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(offsetX, offsetY, 0);
    pivot.rotation.x = rotX;
    const mesh = new THREE.Mesh(
      new THREE.CapsuleGeometry(radius, length, 4, 8),
      bodyMat,
    );
    mesh.position.y = -(length / 2 + radius);
    mesh.castShadow = true;
    pivot.add(mesh);
    return pivot;
  };

  spine.add(buildLimb(0.055, 0.44, -0.23, 0.44, pose.leftArmRotX));
  spine.add(buildLimb(0.055, 0.44, 0.23, 0.44, pose.rightArmRotX));
  hips.add(buildLimb(0.075, 0.66, -0.1, -0.06, pose.leftLegRotX));
  hips.add(buildLimb(0.075, 0.66, 0.1, -0.06, pose.rightLegRotX));

  return root;
}

export function buildCameraHelperGroup(
  camera: PrevisCamera,
  timeSec = 0,
  isActive = false,
): THREE.Group {
  const evaluated = evaluateCameraAtTime(camera, timeSec);
  const group = new THREE.Group();
  group.name = `camera-helper:${camera.id}`;
  group.position.set(
    evaluated.position.x,
    evaluated.position.y,
    evaluated.position.z,
  );
  group.lookAt(evaluated.target.x, evaluated.target.y, evaluated.target.z);

  const color = isActive ? "#f59e0b" : "#38bdf8";
  const bodyMat = createMatteMaterial(color);

  const camBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.32, 0.22, 0.4),
    bodyMat,
  );
  group.add(camBody);

  const lens = new THREE.Mesh(
    new THREE.CylinderGeometry(0.09, 0.11, 0.2, 12),
    bodyMat,
  );
  lens.rotation.x = Math.PI / 2;
  lens.position.z = 0.28;
  group.add(lens);

  if (camera.showFrustum) {
    const near = camera.frustumNear;
    const far = Math.min(camera.frustumFar, 16);
    const halfFovRad = (evaluated.fovDeg * Math.PI) / 180 / 2;
    const tanHalf = Math.tan(halfFovRad);
    const nh = near * tanHalf;
    const nw = nh * evaluated.aspect;
    const fh = far * tanHalf;
    const fw = fh * evaluated.aspect;

    // Three.js Object3D.lookAt 让本地 +Z 指向目标（仅 Camera 自身看 -Z，普通 Group 看 +Z）。
    const pts = [
      // 近截面
      new THREE.Vector3(-nw, -nh, near),
      new THREE.Vector3(nw, -nh, near),
      new THREE.Vector3(nw, -nh, near),
      new THREE.Vector3(nw, nh, near),
      new THREE.Vector3(nw, nh, near),
      new THREE.Vector3(-nw, nh, near),
      new THREE.Vector3(-nw, nh, near),
      new THREE.Vector3(-nw, -nh, near),
      // 远截面
      new THREE.Vector3(-fw, -fh, far),
      new THREE.Vector3(fw, -fh, far),
      new THREE.Vector3(fw, -fh, far),
      new THREE.Vector3(fw, fh, far),
      new THREE.Vector3(fw, fh, far),
      new THREE.Vector3(-fw, fh, far),
      new THREE.Vector3(-fw, fh, far),
      new THREE.Vector3(-fw, -fh, far),
      // 棱线
      new THREE.Vector3(-nw, -nh, near),
      new THREE.Vector3(-fw, -fh, far),
      new THREE.Vector3(nw, -nh, near),
      new THREE.Vector3(fw, -fh, far),
      new THREE.Vector3(nw, nh, near),
      new THREE.Vector3(fw, fh, far),
      new THREE.Vector3(-nw, nh, near),
      new THREE.Vector3(-fw, fh, far),
    ];
    const lineGeom = new THREE.BufferGeometry().setFromPoints(pts);
    const lineMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(color),
      transparent: true,
      opacity: isActive ? 0.9 : 0.45,
    });
    group.add(new THREE.LineSegments(lineGeom, lineMat));
  }

  return group;
}

export function buildThreeCamera(
  camera: PrevisCamera,
  timeSec = 0,
  aspectOverride?: number,
): THREE.PerspectiveCamera {
  const evaluated = evaluateCameraAtTime(camera, timeSec);
  const aspect = aspectOverride ?? aspectRatioToNumber(camera.aspectRatio);
  const fov = focalLengthToVerticalFovDeg(
    evaluated.focalLengthMm,
    camera.sensorWidthMm,
    aspect,
  );
  const threeCam = new THREE.PerspectiveCamera(fov, aspect, 0.1, 1000);
  threeCam.position.set(
    evaluated.position.x,
    evaluated.position.y,
    evaluated.position.z,
  );
  threeCam.lookAt(evaluated.target.x, evaluated.target.y, evaluated.target.z);
  if (evaluated.rollDeg !== 0) {
    threeCam.rotateZ((evaluated.rollDeg * Math.PI) / 180);
  }
  threeCam.updateProjectionMatrix();
  threeCam.updateMatrixWorld();
  return threeCam;
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const m of material) {
        m.dispose();
      }
    } else if (material) {
      material.dispose();
    }
  });
}

export function buildPrevisThreeScene(
  previs: Previs3DScene,
  options: { timeSec?: number; includeCameraHelpers?: boolean } = {},
): BuiltPrevisScene {
  const timeSec = options.timeSec ?? 0;
  const includeHelpers = options.includeCameraHelpers ?? true;
  const scene = new THREE.Scene();

  const computedLight = computeSunLighting(previs.lighting);
  const theme = THEME_DEFAULTS[previs.terrain.theme] ?? THEME_DEFAULTS.studio;
  const bgColor = previs.terrain.skyColor ?? computedLight.skyColor ?? theme.bg;
  scene.background = new THREE.Color(bgColor);

  if (previs.terrain.fogDensity && previs.terrain.fogDensity > 0) {
    scene.fog = new THREE.FogExp2(bgColor, previs.terrain.fogDensity);
  }

  scene.add(buildTerrainGroup(previs, bgColor));

  const propsGroup = new THREE.Group();
  propsGroup.name = "props";
  for (const prop of previs.props) {
    propsGroup.add(buildPropGroup(prop));
  }
  scene.add(propsGroup);

  const charsGroup = new THREE.Group();
  charsGroup.name = "characters";
  for (const char of previs.characters) {
    charsGroup.add(buildMannequinGroup(char, timeSec));
  }
  scene.add(charsGroup);

  const lightsGroup = new THREE.Group();
  lightsGroup.name = "lighting";

  const hemi = new THREE.HemisphereLight(
    computedLight.ambientColor,
    computedLight.groundBounceColor,
    computedLight.ambientIntensity,
  );
  lightsGroup.add(hemi);

  const sunLight = new THREE.DirectionalLight(
    computedLight.sunColor,
    computedLight.sunIntensity,
  );
  sunLight.position.set(
    computedLight.sunPosition.x,
    computedLight.sunPosition.y,
    computedLight.sunPosition.z,
  );
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  lightsGroup.add(sunLight);

  const fillLight = new THREE.DirectionalLight(
    computedLight.fillColor,
    computedLight.fillIntensity,
  );
  fillLight.position.set(
    computedLight.fillDirection.x * 24,
    computedLight.fillDirection.y * 24,
    computedLight.fillDirection.z * 24,
  );
  lightsGroup.add(fillLight);

  if (computedLight.moonIntensity > 0) {
    const moonLight = new THREE.DirectionalLight(
      computedLight.moonColor,
      computedLight.moonIntensity,
    );
    moonLight.position.set(
      computedLight.moonDirection.x * 36,
      computedLight.moonDirection.y * 36,
      computedLight.moonDirection.z * 36,
    );
    lightsGroup.add(moonLight);
  }
  scene.add(lightsGroup);

  const cameras = new Map<string, THREE.PerspectiveCamera>();
  const cameraHelpersGroup = new THREE.Group();
  cameraHelpersGroup.name = "camera-helpers";
  cameraHelpersGroup.visible = includeHelpers;

  for (const cam of previs.cameras) {
    cameras.set(cam.id, buildThreeCamera(cam, timeSec));
    cameraHelpersGroup.add(
      buildCameraHelperGroup(cam, timeSec, cam.id === previs.activeCameraId),
    );
  }
  scene.add(cameraHelpersGroup);

  return {
    scene,
    cameras,
    cameraHelpersGroup,
    dispose: () => {
      disposeObjectTree(scene);
    },
  };
}
