import type { SurfaceSpec } from "./types";

/**
 * The photographic sets, named once and shared by the maps that use them.
 *
 * Every one of these is a CC0 set from ambientCG that already travels with the
 * repository — see ASSETS.md. A new map costs no new download as long as it
 * dresses itself from this file.
 */

/**
 * Cast concrete panels: two plates across the tile and four up it. At 2.4 m
 * that makes each plate 1.20 x 0.60 m, the standard cladding size — and it
 * divides a 3 m wall exactly, so the joints never land half way through a
 * plate.
 */
export const CONCRETE_031: SurfaceSpec = {
  albedo: "/wall/concrete031/albedo.jpg",
  normal: "/wall/concrete031/normal.jpg",
  roughness: "/wall/concrete031/roughness.jpg",
  tileMeters: 2.4,
};

/**
 * The same concrete, tiled tighter.
 *
 * For a wall you are pressed up against the whole time: a 2.4 m plate seen
 * from 40 cm is a featureless grey field, and half that reads as a surface
 * again. Same three files, so it costs nothing.
 */
export const CONCRETE_031_FINE: SurfaceSpec = {
  ...CONCRETE_031,
  tileMeters: 1.2,
};

/**
 * Three generated wall photographs, with relief estimated from them by
 * Marigold. The maps dress one of them per wall between them, so every
 * estimated set can be compared against the photographic concrete in play.
 *
 * No roughness file: an empty path loads as null, and the panel keeps its flat
 * default.
 */
export const BECO_DO_BATMAN: SurfaceSpec = {
  albedo: "/wall/sao-paulo-beco-do-batman/albedo.jpg",
  normal: "/wall/sao-paulo-beco-do-batman/normal.jpg",
  ao: "/wall/sao-paulo-beco-do-batman/ao.jpg",
  relief: {
    map: "/wall/sao-paulo-beco-do-batman/height.jpg",
    depth: 0.02,
    verticesPerMeter: 60,
  },
  roughness: "",
  tileMeters: 3.0,
};

export const SODERMALM_BRICK: SurfaceSpec = {
  albedo: "/wall/stockholm-sodermalm/albedo.jpg",
  normal: "/wall/stockholm-sodermalm/normal.jpg",
  ao: "/wall/stockholm-sodermalm/ao.jpg",
  relief: {
    map: "/wall/stockholm-sodermalm/height.jpg",
    depth: 0.012,
    verticesPerMeter: 80,
  },
  roughness: "",
  tileMeters: 1.6,
};

export const OTAVIO_ROCHA_DECO: SurfaceSpec = {
  albedo: "/wall/porto-alegre-viaduto-otavio-rocha/albedo.jpg",
  normal: "/wall/porto-alegre-viaduto-otavio-rocha/normal.jpg",
  ao: "/wall/porto-alegre-viaduto-otavio-rocha/ao.jpg",
  relief: {
    map: "/wall/porto-alegre-viaduto-otavio-rocha/height.jpg",
    depth: 0.045,
    verticesPerMeter: 50,
  },
  roughness: "",
  tileMeters: 3.0,
};

/**
 * Asphalt.
 *
 * `tileMeters` is deliberately left out — the road wants exactly one tile
 * across the street whatever the street is, because the photograph carries a
 * painted line down its edge. Tiling it at any other scale scatters yellow
 * stripes over the asphalt. `roadFor()` is what fills that in.
 */
const ASPHALT: Omit<SurfaceSpec, "tileMeters"> = {
  albedo: "/road/albedo.jpg",
  normal: "/road/normal.jpg",
  roughness: "/road/roughness.jpg",
  /** Half a tile, which is what puts the painted line on the centre line. */
  offsetU: 0.5,
};

/** The road for a street of a given width: one tile across, line centred. */
export const roadFor = (streetWidth: number): SurfaceSpec => ({
  ...ASPHALT,
  tileMeters: streetWidth,
});
