import * as THREE from "three";
import { STREET_VIEW } from "../config";
import type { SketchSize } from "../paint/Sketch";
import type { FacadeSpec } from "./Geo";

export type SurfaceKind = "facade" | "ground";

/**
 * One paintable surface (a building facade or a ground tile).
 * Its 2D canvas and GPU texture are allocated lazily on the first dab so
 * hundreds of untouched OSM facades cost zero VRAM.
 */
export class PaintSurface {
  readonly mesh: THREE.Mesh;
  readonly occluder: THREE.Mesh | null;
  readonly wireframe: THREE.LineSegments;
  readonly size: SketchSize;

  canvas: HTMLCanvasElement | null = null;
  ctx: CanvasRenderingContext2D | null = null;
  texture: THREE.CanvasTexture | null = null;
  dirty = false;

  private paintMaterial: THREE.MeshBasicMaterial;

  constructor(
    readonly id: string,
    readonly kind: SurfaceKind,
    readonly widthMeters: number,
    readonly heightMeters: number,
    geometry: THREE.PlaneGeometry,
    position: THREE.Vector3,
    rotation: THREE.Euler,
    doubleSided = false,
  ) {
    const rawW = Math.round(widthMeters * STREET_VIEW.PIXELS_PER_METER);
    const rawH = Math.round(heightMeters * STREET_VIEW.PIXELS_PER_METER);
    const scale = Math.min(
      1,
      STREET_VIEW.MAX_CANVAS_PX / Math.max(rawW, rawH, 1),
    );
    const widthPx = Math.max(16, Math.round(rawW * scale));
    const heightPx = Math.max(16, Math.round(rawH * scale));

    this.size = {
      widthPx,
      heightPx,
      widthMeters,
      heightMeters,
      pixelsPerMeter: widthPx / widthMeters,
    };

    this.paintMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    });

    this.mesh = new THREE.Mesh(geometry, this.paintMaterial);
    this.mesh.position.copy(position);
    this.mesh.rotation.copy(rotation);
    this.mesh.userData.surfaceId = id;
    this.mesh.renderOrder = 2;

    if (kind === "facade") {
      // Writes only to the depth buffer so buildings hide paint behind them.
      const occluderMat = new THREE.MeshBasicMaterial({
        colorWrite: false,
        depthWrite: true,
        side: THREE.DoubleSide,
      });
      this.occluder = new THREE.Mesh(geometry, occluderMat);
      this.occluder.position.copy(position);
      this.occluder.rotation.copy(rotation);
      this.occluder.renderOrder = 1;
    } else {
      this.occluder = null;
    }

    const edges = new THREE.EdgesGeometry(geometry);
    const lineMat = new THREE.LineBasicMaterial({
      color: kind === "facade" ? 0xff00e6 : 0x00f0ff,
      transparent: true,
      opacity: kind === "facade" ? 0.9 : 0.4,
    });
    this.wireframe = new THREE.LineSegments(edges, lineMat);
    this.wireframe.position.copy(position);
    this.wireframe.rotation.copy(rotation);
    this.wireframe.renderOrder = 3;
  }

  ensureCanvas(): CanvasRenderingContext2D {
    if (this.ctx) return this.ctx;

    const canvas = document.createElement("canvas");
    canvas.width = this.size.widthPx;
    canvas.height = this.size.heightPx;
    const ctx = canvas.getContext("2d")!;

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;

    this.canvas = canvas;
    this.ctx = ctx;
    this.texture = texture;

    this.paintMaterial.map = texture;
    this.paintMaterial.opacity = 1;
    this.paintMaterial.needsUpdate = true;

    return ctx;
  }

  clearCanvas() {
    if (!this.ctx || !this.canvas) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.dirty = true;
  }

  flush() {
    if (!this.dirty || !this.texture) return;
    this.texture.needsUpdate = true;
    this.dirty = false;
  }
}

/** Owns all facade and ground surfaces plus the calibration transform group. */
export class StreetSurfaces {
  readonly group = new THREE.Group();
  readonly wireframeGroup = new THREE.Group();
  readonly meshes: THREE.Mesh[] = [];
  private byId = new Map<string, PaintSurface>();

  constructor(facades: FacadeSpec[]) {
    this.group.add(this.wireframeGroup);

    for (const f of facades) {
      const geom = new THREE.PlaneGeometry(f.width, f.height);
      const surface = new PaintSurface(
        f.id,
        "facade",
        f.width,
        f.height,
        geom,
        new THREE.Vector3(f.centerX, f.centerY, f.centerZ),
        new THREE.Euler(0, f.rotationY, 0),
        f.doubleSided,
      );
      this.register(surface);
    }

    const { MIN_X, MAX_X, MIN_Z, MAX_Z } = STREET_VIEW.BOUNDS;
    const columns = Math.ceil((MAX_X - MIN_X) / STREET_VIEW.GROUND_TILE_SIZE_M);
    const rows = Math.ceil((MAX_Z - MIN_Z) / STREET_VIEW.GROUND_TILE_SIZE_M);
    const tileWidth = (MAX_X - MIN_X) / columns;
    const tileDepth = (MAX_Z - MIN_Z) / rows;

    for (let col = 0; col < columns; col++) {
      for (let row = 0; row < rows; row++) {
        const geom = new THREE.PlaneGeometry(tileWidth, tileDepth);
        const surface = new PaintSurface(
          `ground-${col}-${row}`,
          "ground",
          tileWidth,
          tileDepth,
          geom,
          new THREE.Vector3(
            MIN_X + (col + 0.5) * tileWidth,
            0.02,
            MIN_Z + (row + 0.5) * tileDepth,
          ),
          new THREE.Euler(-Math.PI / 2, 0, 0),
        );
        this.register(surface);
      }
    }
  }

  private register(surface: PaintSurface) {
    this.byId.set(surface.id, surface);
    this.meshes.push(surface.mesh);
    this.group.add(surface.mesh);
    if (surface.occluder) this.group.add(surface.occluder);
    this.wireframeGroup.add(surface.wireframe);
  }

  get(id: string): PaintSurface | undefined {
    return this.byId.get(id);
  }

  setWireframeVisible(visible: boolean) {
    this.wireframeGroup.visible = visible;
  }

  setCalibration(offsetX: number, offsetZ: number, yawDeg: number) {
    this.group.position.set(offsetX, 0, offsetZ);
    this.group.rotation.y = (yawDeg * Math.PI) / 180;
  }

  /** Hides wireframes for surfaces too far from the current panorama. */
  updateVisibility(camX: number, camZ: number) {
    const maxDistSq =
      STREET_VIEW.MAX_VISIBLE_DISTANCE_M * STREET_VIEW.MAX_VISIBLE_DISTANCE_M;
    const worldPos = new THREE.Vector3();
    for (const surface of this.byId.values()) {
      surface.mesh.getWorldPosition(worldPos);
      const dx = worldPos.x - camX;
      const dz = worldPos.z - camZ;
      surface.wireframe.visible = dx * dx + dz * dz <= maxDistSq;
    }
  }

  flush() {
    for (const surface of this.byId.values()) surface.flush();
  }
}
