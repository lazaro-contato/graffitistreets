import { renderSketchStroke } from "../paint/Sketch";
import type { Stroke, StrokeAppend } from "../state/types";
import type { StreetSurfaces } from "./Surfaces";

/**
 * Chronological stroke journal keyed by surfaceId (OSM facade or ground tile).
 * Reuses renderSketchStroke so every cap, twist and drip renders identically
 * to the main game, without touching WallPanel or StrokeRenderer.
 */
export class StreetJournal {
  private bySurface = new Map<string, Stroke<string>[]>();
  private index = new Map<string, Stroke<string>>();

  constructor(private surfaces: StreetSurfaces) {}

  appendPoint(append: StrokeAppend<string>) {
    const surface = this.surfaces.get(append.side);
    if (!surface) return;

    let stroke = this.index.get(append.strokeId);
    if (!stroke) {
      stroke = {
        id: append.strokeId,
        side: append.side,
        color: append.color,
        cap: append.cap,
        points: [],
        authorId: append.authorId,
        t: Date.now(),
      };
      this.index.set(stroke.id, stroke);
      const list = this.bySurface.get(append.side) ?? [];
      list.push(stroke);
      this.bySurface.set(append.side, list);
    }

    const prev = stroke.points[stroke.points.length - 1];
    stroke.points.push(append.point);

    const ctx = surface.ensureCanvas();
    renderSketchStroke(ctx, surface.size, {
      cap: stroke.cap,
      color: stroke.color,
      points: prev ? [prev, append.point] : [append.point],
    });
    surface.dirty = true;
  }

  undo(authorId: string) {
    let latest: Stroke<string> | undefined;
    let latestSurfaceId: string | undefined;

    for (const [surfaceId, list] of this.bySurface) {
      for (let i = list.length - 1; i >= 0; i--) {
        const stroke = list[i];
        if (stroke.authorId !== authorId) continue;
        if (!latest || stroke.t > latest.t) {
          latest = stroke;
          latestSurfaceId = surfaceId;
        }
        break;
      }
    }

    if (!latest || !latestSurfaceId) return;

    const list = this.bySurface.get(latestSurfaceId)!;
    list.splice(list.indexOf(latest), 1);
    this.index.delete(latest.id);
    this.repaintSurface(latestSurfaceId);
  }

  clearSurface(surfaceId: string) {
    for (const stroke of this.bySurface.get(surfaceId) ?? []) {
      this.index.delete(stroke.id);
    }
    this.bySurface.delete(surfaceId);
    this.surfaces.get(surfaceId)?.clearCanvas();
  }

  private repaintSurface(surfaceId: string) {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) return;
    surface.clearCanvas();
    const strokes = this.bySurface.get(surfaceId) ?? [];
    if (strokes.length === 0) return;

    const ctx = surface.ensureCanvas();
    for (const stroke of strokes) {
      renderSketchStroke(ctx, surface.size, {
        cap: stroke.cap,
        color: stroke.color,
        points: stroke.points,
      });
    }
    surface.dirty = true;
  }
}
