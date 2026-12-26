/// <reference types="google.maps" />
import { STREET_VIEW } from "../config";
import type { LatLng } from "./Geo";

/** Float noise in the reported zoom, which must not trigger a correction. */
const ZOOM_EPSILON = 1e-6;

function loadGoogleMapsScript(apiKey: string): Promise<void> {
  if (typeof window.google?.maps?.importLibrary === "function") {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly`;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load Google Maps JS API"));
    document.head.appendChild(script);
  });
}

function angularDelta(a: number, b: number): number {
  const diff = ((a - b + 540) % 360) - 180;
  return Math.abs(diff);
}

/**
 * Wraps google.maps.StreetViewPanorama so the prototype camera drives POV and
 * steps between linked panoramas without exposing Google Maps internals.
 */
export class StreetViewBackdrop {
  private positionListeners: ((pos: LatLng) => void)[] = [];

  private constructor(private panorama: google.maps.StreetViewPanorama) {
    panorama.addListener("position_changed", () => {
      const pos = this.getPosition();
      if (!pos) return;
      for (const listener of this.positionListeners) listener(pos);
    });
    // Google rescales zoom when the container resizes, which would silently
    // change the FOV and slide the paint off the walls.
    panorama.addListener("zoom_changed", () => {
      if (Math.abs(panorama.getZoom() - STREET_VIEW.ZOOM) > ZOOM_EPSILON) {
        panorama.setZoom(STREET_VIEW.ZOOM);
      }
    });
  }

  static async create(
    container: HTMLElement,
    apiKey: string | undefined,
  ): Promise<StreetViewBackdrop | null> {
    if (!apiKey) return null;

    await loadGoogleMapsScript(apiKey);
    const { StreetViewPanorama, StreetViewService } =
      (await google.maps.importLibrary(
        "streetView",
      )) as google.maps.StreetViewLibrary;

    // Asking by position alone returns whatever is nearest, which here is a
    // visitor's photo sphere with no neighbours to walk to.
    const { data } = await new StreetViewService().getPanorama({
      location: STREET_VIEW.ORIGIN,
      radius: STREET_VIEW.SEARCH_RADIUS_M,
      preference: google.maps.StreetViewPreference.NEAREST,
      sources: [
        google.maps.StreetViewSource.GOOGLE,
        google.maps.StreetViewSource.OUTDOOR,
      ],
    });
    if (!data.location?.pano) throw new Error("No street panorama nearby");

    const panorama = new StreetViewPanorama(container, {
      pano: data.location.pano,
      pov: {
        heading: STREET_VIEW.DEFAULT_HEADING,
        pitch: STREET_VIEW.DEFAULT_PITCH,
      },
      zoom: STREET_VIEW.ZOOM,
      disableDefaultUI: true,
      clickToGo: false,
      linksControl: false,
      panControl: false,
      zoomControl: false,
      scrollwheel: false,
      motionTracking: false,
      motionTrackingControl: false,
    });

    return new StreetViewBackdrop(panorama);
  }

  setPov(heading: number, pitch: number) {
    this.panorama.setPov({ heading, pitch });
  }

  getPosition(): LatLng | null {
    const pos = this.panorama.getPosition();
    if (!pos) return null;
    return { lat: pos.lat(), lng: pos.lng() };
  }

  onPositionChange(listener: (pos: LatLng) => void) {
    this.positionListeners.push(listener);
  }

  /** Steps to the adjacent Street View link closest to targetHeadingDeg. */
  stepInDirection(targetHeadingDeg: number): boolean {
    const links = this.panorama.getLinks();
    if (!links || links.length === 0) return false;

    let bestPano: string | null = null;
    let bestDelta = 75; // degrees tolerance

    for (const link of links) {
      if (!link?.pano || link.heading === null || link.heading === undefined) {
        continue;
      }
      const delta = angularDelta(link.heading, targetHeadingDeg);
      if (delta < bestDelta) {
        bestDelta = delta;
        bestPano = link.pano;
      }
    }

    if (!bestPano) return false;
    this.panorama.setPano(bestPano);
    return true;
  }
}
