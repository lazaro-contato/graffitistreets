import * as THREE from "three";
import {
  CAP_BY_ID,
  DEFAULT_SURFACE_SLUG,
  SPRAY,
  STREET_VIEW,
} from "../config";
import { Loop } from "../core/Loop";
import { apply as applyLocale, onLocaleChange } from "../i18n/i18n";
import { LocalTransport } from "../net/LocalTransport";
import { DripSystem } from "../paint/DripSystem";
import { DwellTracker } from "../paint/Dwell";
import { SprayCan } from "../paint/SprayCan";
import { TwistTracker } from "../paint/Twist";
import { Loadout } from "../state/Loadout";
import { CAP_PATHS } from "../ui/CapIcons";
import { canHint, workshopHint } from "../ui/Hint";
import { buildHud } from "../ui/Hud";
import { Menu } from "../ui/Menu";
import { Workshop } from "../ui/workshop/Workshop";
import { loadCatalogue } from "../world/SurfaceCatalogue";
import { buildFacades, latLngToLocal } from "./Geo";
import { StreetJournal } from "./Journal";
import { StreetViewBackdrop } from "./Panorama";
import { StreetSurfaces, type PaintSurface } from "./Surfaces";

const DEG_TO_RAD = Math.PI / 180;
const SAMPLE_INTERVAL = 1 / SPRAY.SAMPLE_HZ;
const MOUSE_SENSITIVITY = 0.14; // degrees per pixel

// Calibration can be driven from the URL (?x=&z=&yaw=&alt=&fov=&wire=1) so a
// variant can be screenshot-tested without touching config.
const urlParams = new URLSearchParams(location.search);
function numParam(name: string, fallback: number): number {
  if (!urlParams.has(name)) return fallback;
  const value = Number(urlParams.get(name));
  return Number.isFinite(value) ? value : fallback;
}

let fovScale: number = numParam("fov", STREET_VIEW.CALIBRATION.FOV_SCALE);

/** Vertical FOV implied by Google's horizontal FOV at zoom 1, on this window. */
function effectiveVfovDeg(): number {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const halfH = (STREET_VIEW.HORIZONTAL_FOV_DEG * DEG_TO_RAD) / 2;
  const vfovRad = 2 * Math.atan(Math.tan(halfH) / aspect);
  return (vfovRad / DEG_TO_RAD) * fovScale;
}

const panoEl = document.getElementById("pano")!;
const canvas = document.getElementById("app") as HTMLCanvasElement;
const hud = document.getElementById("hud")!;
const crosshairSvg = document.getElementById("crosshair")!;
const crosshairPaths = crosshairSvg.querySelectorAll<SVGPathElement>("path");

const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: true,
  powerPreference: "high-performance",
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.setClearColor(0x000000, 0);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
camera.rotation.order = "YXZ";

/** The middle of the window, in the cropped canvas's own coordinates. */
const aimPoint = new THREE.Vector2(0, 0);

function resize() {
  const w = window.innerWidth;
  const h = Math.max(
    1,
    window.innerHeight - STREET_VIEW.ATTRIBUTION_SAFE_BOTTOM_PX,
  );
  // The canvas stops short of the attribution, but the photo behind it does
  // not. Projecting for the full window and cropping keeps the two centred on
  // the same point.
  const full = window.innerHeight;
  camera.aspect = w / full;
  camera.setViewOffset(w, full, 0, 0, w, h);
  aimPoint.set(0, 1 - full / h);
  camera.fov = effectiveVfovDeg();
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
window.addEventListener("resize", resize);
resize();

const facades = buildFacades();
const surfaces = new StreetSurfaces(facades);
scene.add(surfaces.group);

const transport = new LocalTransport<string>();
const journal = new StreetJournal(surfaces);
const authorId = crypto.randomUUID();
const drips = new DripSystem<string>(transport, authorId);
const can = new SprayCan();
const twister = new TwistTracker();
const dwell = new DwellTracker();

transport.onMessage((message) => {
  switch (message.kind) {
    case "stroke:append":
      journal.appendPoint(message);
      break;
    case "stroke:undo":
      journal.undo(message.authorId);
      break;
    case "strip:clear":
      journal.clearSurface(message.side);
      break;
  }
});

// Loadout, HUD, Menu and Workshop — identical to the main game.
const loadout = new Loadout();
function equip() {
  const selected = loadout.current;
  can.setCap(selected.cap);
  can.setColor(selected.color);
  can.sizeMultiplier = selected.size;
  can.flowMultiplier = selected.flow;
  updateCrosshairShape();
}
loadout.onChange(equip);
equip();

let isLocked = false;
let releasing = false;

const canTip = canHint();
buildHud(loadout, () => isLocked, {
  onCanPicked: () => canTip.dismiss(),
});

const catalogue = await loadCatalogue();

const menu = new Menu(
  {
    onPlay: () => enterStreet(),
    onWallSurface: () => {},
    onBrushSizing: (sizing) => can.setSizing(sizing),
    onTimeOfDay: () => {},
    onResume: () => enterStreet(),
    onWorkshop: () => {
      if (workshop.isOpen) menu.hide();
      else openWorkshop();
    },
    onQuit: () => {
      workshop.close();
      menu.show("main");
    },
  },
  { catalogue, current: DEFAULT_SURFACE_SLUG },
);

const workshop = new Workshop(loadout, {
  onClose: () => closeWorkshop(),
  onPause: () => (menu.isOpen ? menu.hide() : menu.show("pause")),
});
const hint = workshopHint();

onLocaleChange(() => workshop.relocalise());
applyLocale();
menu.show("main");

function enterStreet() {
  if (isLocked) return;
  canvas.requestPointerLock();
}

function releasePointer() {
  if (!isLocked) return;
  releasing = true;
  document.exitPointerLock();
  window.setTimeout(() => {
    releasing = false;
  }, 1000);
}

function openWorkshop() {
  if (workshop.isOpen) return;
  hint.dismiss();
  menu.hide();
  workshop.open();
  hud.hidden = true;
  releasePointer();
}

function closeWorkshop() {
  if (!workshop.isOpen) return;
  workshop.close();
  hud.hidden = false;
  enterStreet();
}

// Camera & calibration state. Defaults come from config, URL params override
// them, and arrow-key tweaks are remembered per panorama for the session.
let heading: number = numParam("heading", STREET_VIEW.DEFAULT_HEADING);
let pitch: number = numParam("pitch", STREET_VIEW.DEFAULT_PITCH);
let camX = 0;
let camZ = 0;
let camY: number = numParam("alt", STREET_VIEW.CAMERA_HEIGHT_M);

let offsetX: number = numParam("x", STREET_VIEW.CALIBRATION.OFFSET_X_M);
let offsetZ: number = numParam("z", STREET_VIEW.CALIBRATION.OFFSET_Z_M);
let yawOffsetDeg: number = numParam(
  "yaw",
  STREET_VIEW.CALIBRATION.YAW_DEG,
);
let showWireframe = urlParams.get("wire") === "1";

let isTransitioning = false;
let revealTimer = 0;

function hideCanvasDuringMove() {
  isTransitioning = true;
  isPainting = false;
  endStroke();
  dwell.reset();
  canvas.style.opacity = "0";
  window.clearTimeout(revealTimer);
  // Safety fallback in case position_changed never fires.
  revealTimer = window.setTimeout(revealCanvas, 1600);
}

function scheduleCanvasReveal() {
  if (!isTransitioning) return;
  window.clearTimeout(revealTimer);
  // Wait for Street View's zoom/fade transition and tiles to settle.
  revealTimer = window.setTimeout(revealCanvas, 550);
}

function revealCanvas() {
  isTransitioning = false;
  canvas.style.opacity = "1";
}

type Calibration = {
  offsetX: number;
  offsetZ: number;
  yawDeg: number;
  camY: number;
  fovScale: number;
};
const panoCalibrations = new Map<string, Calibration>();
let currentPanoKey: string | null = null;

function panoKey(pos: { lat: number; lng: number }): string {
  return `${pos.lat.toFixed(5)},${pos.lng.toFixed(5)}`;
}

function snapshotCalibration(): Calibration {
  return { offsetX, offsetZ, yawDeg: yawOffsetDeg, camY, fovScale };
}

function restoreCalibration(c: Calibration) {
  offsetX = c.offsetX;
  offsetZ = c.offsetZ;
  yawOffsetDeg = c.yawDeg;
  camY = c.camY;
  fovScale = c.fovScale;
}

function rememberCalibration() {
  if (currentPanoKey) panoCalibrations.set(currentPanoKey, snapshotCalibration());
}

let virtualDistance: number = STREET_VIEW.DEFAULT_VIRTUAL_DISTANCE_M;
let isPainting = false;
let activeStrokeId: string | null = null;
let activeSurfaceId: string | null = null;
let prevPoint: { u: number; v: number } | null = null;
let accumulator = 0;

let backdrop: StreetViewBackdrop | null = null;

function updateCrosshairShape() {
  const d = CAP_PATHS[can.cap];
  for (const p of crosshairPaths) p.setAttribute("d", d);
  crosshairSvg.style.width = "36px";
  crosshairSvg.style.height = "36px";
}

function syncCamera() {
  camera.position.set(camX, camY, camZ);
  camera.rotation.set(pitch * DEG_TO_RAD, -heading * DEG_TO_RAD, 0, "YXZ");
  camera.fov = effectiveVfovDeg();
  camera.updateProjectionMatrix();
  surfaces.updateVisibility(camX, camZ);
  backdrop?.setPov(heading, pitch);
}

function syncCalibration() {
  surfaces.setCalibration(offsetX, offsetZ, yawOffsetDeg);
  surfaces.setWireframeVisible(showWireframe);
  syncCamera();
}

// Raycast aim
const raycaster = new THREE.Raycaster();
raycaster.far = STREET_VIEW.MAX_PAINT_DISTANCE_M;

type HitInfo = {
  surface: PaintSurface;
  u: number;
  v: number;
};

function aimAtCenter(): HitInfo | null {
  raycaster.setFromCamera(aimPoint, camera);
  const hits = raycaster.intersectObjects(surfaces.meshes, false);
  if (hits.length === 0) return null;
  const hit = hits[0];
  if (!hit.uv) return null;
  const id = hit.object.userData.surfaceId as string | undefined;
  if (!id) return null;
  const surface = surfaces.get(id);
  if (!surface) return null;
  return { surface, u: hit.uv.x, v: hit.uv.y };
}

function endStroke() {
  if (activeStrokeId) {
    transport.send({ kind: "stroke:end", strokeId: activeStrokeId });
  }
  activeStrokeId = null;
  activeSurfaceId = null;
  prevPoint = null;
  twister.reset();
}

document.addEventListener("pointerlockchange", () => {
  const locked = document.pointerLockElement === canvas;
  isLocked = locked;

  if (locked) {
    menu.hide();
    workshop.close();
    hud.hidden = false;
  } else {
    isPainting = false;
    endStroke();
    dwell.reset();
    if (releasing) {
      releasing = false;
      return;
    }
    hud.hidden = true;
    if (!workshop.isOpen && !menu.isOpen) menu.show("pause");
  }
});

canvas.addEventListener("pointerdown", () => {
  if (menu.isOpen || workshop.isOpen || isLocked) return;
  enterStreet();
});

window.addEventListener("mousemove", (e) => {
  if (!isLocked) return;
  heading = (heading + e.movementX * MOUSE_SENSITIVITY + 360) % 360;
  pitch = Math.max(-85, Math.min(85, pitch - e.movementY * MOUSE_SENSITIVITY));
  syncCamera();
});

window.addEventListener("mousedown", (e) => {
  if (!isLocked || e.button !== 0) return;
  isPainting = true;
  accumulator = SAMPLE_INTERVAL;
});

window.addEventListener("mouseup", (e) => {
  if (e.button !== 0) return;
  isPainting = false;
  endStroke();
  dwell.reset();
});

// Alt + wheel adjusts virtual spray distance; plain wheel is handled by Hud.ts to switch cans.
window.addEventListener(
  "wheel",
  (e) => {
    if (!isLocked || !e.altKey) return;
    e.preventDefault();
    const dir = Math.sign(e.deltaY);
    virtualDistance = Math.min(
      SPRAY.MAX_DISTANCE,
      Math.max(
        SPRAY.MIN_DISTANCE,
        virtualDistance + dir * STREET_VIEW.VIRTUAL_DISTANCE_STEP_M,
      ),
    );
  },
  { passive: false },
);

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
    e.preventDefault();
    transport.send({ kind: "stroke:undo", authorId });
    return;
  }

  if (e.code === "KeyI") {
    if (menu.isOpen) return;
    if (workshop.isOpen) closeWorkshop();
    else if (isLocked) openWorkshop();
    return;
  }

  if (e.code === "Escape") {
    if (workshop.isOpen) return;
    if (menu.current && menu.current !== "main" && menu.current !== "pause") {
      menu.back();
    } else if (menu.current === "pause") {
      enterStreet();
    }
    return;
  }

  if (!isLocked) return;

  switch (e.code) {
    case "KeyW":
      if (backdrop) {
        if (backdrop.stepInDirection(heading)) hideCanvasDuringMove();
      } else {
        camX += Math.sin(heading * DEG_TO_RAD) * 2;
        camZ -= Math.cos(heading * DEG_TO_RAD) * 2;
        syncCamera();
      }
      break;
    case "KeyS":
      if (backdrop) {
        if (backdrop.stepInDirection((heading + 180) % 360)) {
          hideCanvasDuringMove();
        }
      } else {
        camX -= Math.sin(heading * DEG_TO_RAD) * 2;
        camZ += Math.cos(heading * DEG_TO_RAD) * 2;
        syncCamera();
      }
      break;
    case "KeyG":
      showWireframe = !showWireframe;
      syncCalibration();
      break;
    case "ArrowLeft":
      offsetX -= 0.25;
      syncCalibration();
      break;
    case "ArrowRight":
      offsetX += 0.25;
      syncCalibration();
      break;
    case "ArrowUp":
      offsetZ -= 0.25;
      syncCalibration();
      break;
    case "ArrowDown":
      offsetZ += 0.25;
      syncCalibration();
      break;
    case "BracketLeft":
      yawOffsetDeg -= 0.5;
      syncCalibration();
      break;
    case "BracketRight":
      yawOffsetDeg += 0.5;
      syncCalibration();
      break;
    case "Minus":
      fovScale = Math.max(0.7, fovScale - 0.02);
      syncCalibration();
      break;
    case "Equal":
      fovScale = Math.min(1.4, fovScale + 0.02);
      syncCalibration();
      break;
    case "Comma":
      camY = Math.max(0.8, camY - 0.1);
      syncCalibration();
      break;
    case "Period":
      camY = Math.min(5.0, camY + 0.1);
      syncCalibration();
      break;
  }
});

// Initialize Street View backdrop
try {
  backdrop = await StreetViewBackdrop.create(
    panoEl,
    import.meta.env.VITE_GOOGLE_MAPS_KEY,
  );
  if (backdrop) {
    backdrop.onPositionChange((pos) => {
      rememberCalibration();
      const key = panoKey(pos);
      const saved = panoCalibrations.get(key);
      if (saved) restoreCalibration(saved);
      currentPanoKey = key;
      const local = latLngToLocal(pos);
      camX = local.x;
      camZ = local.z;
      syncCalibration();
      scheduleCanvasReveal();
    });
    const initialPos = backdrop.getPosition();
    if (initialPos) {
      currentPanoKey = panoKey(initialPos);
      const local = latLngToLocal(initialPos);
      camX = local.x;
      camZ = local.z;
    }
  }
} catch {
  // Fallback to wireframe mode when Maps API fails to load.
}

syncCalibration();

const loop = new Loop();
loop.add((dt) => {
  const target = aimAtCenter();
  crosshairSvg.style.opacity = target ? "1" : "0.35";

  if (isPainting && isLocked && !isTransitioning && target) {
    const { surface, u, v } = target;
    const radius = can.radiusAt(virtualDistance);

    if (surface.kind === "facade") {
      const soak = dwell.advance(
        u * surface.widthMeters,
        v * surface.heightMeters,
        radius,
        dt,
      );
      if (soak !== null) {
        drips.spawn(surface.id, u, v, can.color, radius, soak, {
          width: surface.widthMeters,
          height: surface.heightMeters,
        });
      }
    } else {
      dwell.reset();
    }

    accumulator += dt;
    if (accumulator >= SAMPLE_INTERVAL) {
      accumulator = 0;

      if (activeSurfaceId !== null && activeSurfaceId !== surface.id) {
        endStroke();
      }

      let twist = 0;
      if (CAP_BY_ID.get(can.cap)!.twists && prevPoint) {
        twist = twister.advance(
          (u - prevPoint.u) * surface.widthMeters,
          -(v - prevPoint.v) * surface.heightMeters,
        );
      }

      if (!activeStrokeId) {
        activeStrokeId = crypto.randomUUID();
        activeSurfaceId = surface.id;
      }

      prevPoint = { u, v };

      transport.send({
        kind: "stroke:append",
        strokeId: activeStrokeId,
        side: surface.id,
        color: can.color,
        cap: can.cap,
        point: {
          u,
          v,
          r: radius,
          a: can.alphaAt(virtualDistance),
          w: twist,
        },
        authorId,
      });
    }
  } else if (!isPainting) {
    dwell.reset();
  }

  drips.update(dt);
  surfaces.flush();
  renderer.render(scene, camera);
});

await transport.connect();
loop.start();
