/**
 * Which camera is next, based on the way the car is actually moving.
 * Pure functions (no DOM), so they can be run under Node.
 */

import { distanceMeters, bearingDegrees } from "./geo.js";
import { progressAlongPolyline } from "./routing.js";

export const PASS_M = 200; // keep showing a camera until this far past it
const BEHIND_M = 30; // beyond this past the camera, stop the alert sound
const NEAR_M = 300; // came this close = we drove by it
const ON_ROUTE_M = 300;

export function headingGap(a, b) {
  return Math.abs(((b - a + 540) % 360) - 180);
}

export function createTracker() {
  return { near: new Set(), passed: new Map() }; // passed: id -> course when passed
}

/** +1 if the car moves from the start of the line towards its end, -1 if the other way. */
export function travelSign(pos, course, line) {
  if (course == null || !line || line.length < 2) return 1;
  const { index } = progressAlongPolyline(pos, line);
  const i = Math.min(index, line.length - 2);
  return headingGap(course, bearingDegrees(line[i], line[i + 1])) > 90 ? -1 : 1;
}

/** Remember cameras we have driven past; forget them again after a U-turn. */
function updatePassed(tracker, pos, course, cameras) {
  if (course == null) return;
  for (const cam of cameras) {
    const d = distanceMeters(pos, cam);
    const off = headingGap(course, bearingDegrees(pos, cam));
    const was = tracker.passed.get(cam.id);
    if (was != null) {
      if (headingGap(was, course) > 120 && off < 60) tracker.passed.delete(cam.id);
      continue;
    }
    if (d <= NEAR_M) tracker.near.add(cam.id);
    if (tracker.near.has(cam.id) && d > PASS_M && off > 90) {
      tracker.passed.set(cam.id, course);
      tracker.near.delete(cam.id);
    }
  }
}

function pickByHeading(tracker, pos, course, cameras) {
  let best = null;
  for (const cam of cameras) {
    if (tracker.passed.has(cam.id)) continue;
    const distance = distanceMeters(pos, cam);
    const off = course == null ? 0 : headingGap(course, bearingDegrees(pos, cam));
    // Behind us, and not just passed
    if (off > 100 && distance > PASS_M) continue;
    if (!best || distance < best.distance) {
      best = { cam, distance, behind: off > 90 && distance > BEHIND_M };
    }
  }
  return best;
}

/**
 * @param {object} o
 * @param {{lat:number,lng:number}} o.pos
 * @param {number|null} o.course  direction of movement in degrees, null until the car has moved
 * @param {Array} o.cameras
 * @param {Array|null} o.route    selected route points
 * @param {number} o.corridorM    how far off the route a camera still counts
 * @returns {{cam:object, distance:number, behind:boolean}|null} null = no camera ahead
 */
export function pickNextCamera({ pos, course, cameras, route, corridorM, tracker }) {
  updatePassed(tracker, pos, course, cameras);
  if (!route || route.length < 2) return pickByHeading(tracker, pos, course, cameras);

  const onRoute = cameras
    .map((cam) => ({ cam, ...progressAlongPolyline(cam, route) }))
    .filter((c) => c.distToPath <= corridorM);
  if (!onRoute.length) return pickByHeading(tracker, pos, course, cameras);

  const me = progressAlongPolyline(pos, route);
  if (me.distToPath > ON_ROUTE_M) {
    return pickByHeading(tracker, pos, course, onRoute.map((c) => c.cam));
  }

  // On the route: order by distance along it, in the direction we are driving
  const sign = travelSign(pos, course, route);
  let best = null;
  for (const c of onRoute) {
    const rel = sign * (c.alongM - me.alongM);
    if (rel < -PASS_M) continue;
    if (!best || rel < best.rel) best = { cam: c.cam, rel };
  }
  if (!best) return null;
  return { cam: best.cam, distance: distanceMeters(pos, best.cam), behind: best.rel < -BEHIND_M };
}
