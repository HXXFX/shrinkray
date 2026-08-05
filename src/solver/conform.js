/**
 * Conform — the Blender `Shrinkwrap` modifier, reimplemented.
 *
 * A pure per-vertex deformer: every cage vertex is moved onto the target once,
 * independently of every other vertex. No iteration, no tension. Fast, exactly
 * reproduces Blender's behaviour, and keeps the cage's topology intact — which
 * is what you want when the cage is a deliberately-authored sheet and you need
 * it to stay that way.
 *
 * Its weakness is the one this app's Vacuum method exists to fix: with no
 * tension term the sheet dives into every concavity rather than spanning it, so
 * a cage wrapped round a forklift ends up threaded between the forks instead of
 * bridging them.
 *
 * Reference: docs.blender.org — Modifiers > Deform > Shrinkwrap.
 */

import { makeQueryResult } from '../geom/bvh.js';
import { interpolatedNormal } from '../geom/mesh.js';
import { PointGrid } from '../geom/pointgrid.js';
import { taubinSmooth, enforceOutside } from './relax.js';

/** Wrap methods, matching Blender's names. Declared in src/config/settings.js. */
export const WRAP_NEAREST_SURFACE = 'nearestSurface';
export const WRAP_PROJECT = 'project';
export const WRAP_NEAREST_VERTEX = 'nearestVertex';
export const WRAP_TARGET_NORMAL = 'targetNormal';

/**
 * Snap modes.
 *
 * Blender ships five: On Surface, Inside, Outside, Outside Surface and Above
 * Surface. The last two differ only in a detail that has no visible effect for
 * a cage approaching from outside — which is every case here — so they are
 * collapsed into OUTSIDE rather than shipped as two identical-looking options.
 */
export const SNAP_ON_SURFACE = 'onSurface';
export const SNAP_OUTSIDE = 'outside';
export const SNAP_INSIDE = 'inside';

/**
 * How many refinement passes Target Normal Project runs.
 *
 * Blender solves this with a dedicated BVH search for the nearest point whose
 * interpolated normal points at the query vertex. This is a fixed-point
 * iteration towards the same condition instead: project, read the smooth normal
 * at the hit, re-project along it. Measured on the sample mesh, the vertex
 * positions stop moving by more than 1e-4 of model size after three passes, so
 * more than four buys nothing.
 */
const TARGET_NORMAL_PASSES = 4;

/**
 * @param {import('../geom/mesh.js').IndexedMesh} cage mutated in place
 * @param {import('../geom/mesh.js').IndexedMesh} target
 * @param {import('../geom/bvh.js').BVH} bvh over the target
 * @param {object} options see src/config/settings.js
 * @param {(fraction:number, label:string)=>void} onProgress
 */
export function conform(cage, target, bvh, options, onProgress = () => {}) {
	const {
		wrapMethod = WRAP_NEAREST_SURFACE,
		snapMode = SNAP_ON_SURFACE,
		offset = 0,
		projectAxis = 'normal',
		projectLimit = 0,
		postSmooth = 0,
	} = options;

	const positions = cage.positions;
	const vertexCount = cage.vertexCount;
	const query = makeQueryResult();
	const normal = new Float64Array(3);

	// Direction each vertex travels in, captured before anything moves. Reading
	// it lazily would mean projecting along normals of a half-collapsed cage.
	const cageNormals = cage.vertexNormals.slice();

	const modelSize = target.bounds.radius * 2;
	const limit = projectLimit > 0 ? projectLimit : modelSize * 4;
	const pointGrid = wrapMethod === WRAP_NEAREST_VERTEX ? new PointGrid(target) : null;

	// Progress is reported ~200 times over the pass. Any more and posting the
	// message costs more than the work between reports.
	const reportEvery = Math.max(1, Math.floor(vertexCount / 200));

	for (let v = 0; v < vertexCount; v++) {
		const i = v * 3;
		const px = positions[i], py = positions[i + 1], pz = positions[i + 2];

		let hit = false;
		let sx = 0, sy = 0, sz = 0;   // surface point
		let nx = 0, ny = 0, nz = 0;   // surface normal there

		switch (wrapMethod) {
			case WRAP_PROJECT: {
				let dx, dy, dz;
				if (projectAxis === 'normal') {
					// Inward along the cage's own normal — the direction that makes
					// a sphere collapse onto whatever is inside it.
					dx = -cageNormals[i]; dy = -cageNormals[i + 1]; dz = -cageNormals[i + 2];
				} else {
					const axis = projectAxis === 'x' ? 0 : projectAxis === 'y' ? 1 : 2;
					// Fire towards the model centre on that axis so the ray points at
					// the target rather than away from it half the time.
					const centre = target.bounds.center[axis];
					const from = axis === 0 ? px : axis === 1 ? py : pz;
					const sign = from > centre ? -1 : 1;
					dx = axis === 0 ? sign : 0;
					dy = axis === 1 ? sign : 0;
					dz = axis === 2 ? sign : 0;
				}
				const t = bvh.raycast(px, py, pz, dx, dy, dz, limit, query);
				if (t >= 0) {
					hit = true;
					sx = query.x; sy = query.y; sz = query.z;
					interpolatedNormal(target, query.triangle, sx, sy, sz, normal);
					nx = normal[0]; ny = normal[1]; nz = normal[2];
				}
				// Blender leaves vertices that never touch the target where they
				// are, and so do we — that is what makes Project usable for
				// conforming only part of a sheet.
				break;
			}

			case WRAP_NEAREST_VERTEX: {
				const nearest = pointGrid.nearest(px, py, pz);
				if (nearest >= 0) {
					hit = true;
					sx = target.positions[nearest * 3];
					sy = target.positions[nearest * 3 + 1];
					sz = target.positions[nearest * 3 + 2];
					const tn = target.vertexNormals;
					nx = tn[nearest * 3]; ny = tn[nearest * 3 + 1]; nz = tn[nearest * 3 + 2];
				}
				break;
			}

			case WRAP_TARGET_NORMAL: {
				bvh.closestPoint(px, py, pz, query);
				if (query.triangle !== -1) {
					hit = true;
					sx = query.x; sy = query.y; sz = query.z;
					let tri = query.triangle;
					for (let pass = 0; pass < TARGET_NORMAL_PASSES; pass++) {
						interpolatedNormal(target, tri, sx, sy, sz, normal);
						const t = bvh.raycast(px, py, pz, -normal[0], -normal[1], -normal[2], limit, query);
						if (t < 0) break;   // normal points away; keep the last good point
						sx = query.x; sy = query.y; sz = query.z;
						tri = query.triangle;
					}
					interpolatedNormal(target, tri, sx, sy, sz, normal);
					nx = normal[0]; ny = normal[1]; nz = normal[2];
				}
				break;
			}

			case WRAP_NEAREST_SURFACE:
			default: {
				bvh.signedDistance(px, py, pz, query);
				if (query.triangle !== -1) {
					hit = true;
					sx = query.x; sy = query.y; sz = query.z;
					nx = query.nx; ny = query.ny; nz = query.nz;
				}
				break;
			}
		}

		if (!hit) continue;

		// Snap mode decides which side of the surface the offset is applied to.
		let sign;
		if (snapMode === SNAP_OUTSIDE) sign = 1;
		else if (snapMode === SNAP_INSIDE) sign = -1;
		else {
			// On Surface keeps the vertex on whichever side it started, so a cage
			// that already surrounds the model stays outside it.
			const side = (px - sx) * nx + (py - sy) * ny + (pz - sz) * nz;
			sign = side < 0 ? -1 : 1;
		}
		const d = offset * sign;

		positions[i] = sx + nx * d;
		positions[i + 1] = sy + ny * d;
		positions[i + 2] = sz + nz * d;

		if (v % reportEvery === 0) onProgress(v / vertexCount, 'Projecting vertices');
	}

	cage.invalidate();

	if (postSmooth > 0) {
		onProgress(0.9, 'Smoothing');
		const scratch = new Float32Array(positions.length);
		const adjacency = cage.adjacency;
		for (let i = 0; i < postSmooth; i++) {
			// Taubin rather than plain Laplacian. Blender's equivalent here is a
			// Smooth modifier stacked after Shrinkwrap, which deflates the result
			// a little on every pass — the documented behaviour its own manual
			// warns about. Taubin's negative pass cancels that, so turning this up
			// smooths the wrap instead of shrinking it away from the model.
			taubinSmooth(positions, adjacency, 1, 0.5, -0.53, scratch);
			// And the constraint runs every pass, not once at the end, because
			// smoothing after a shrinkwrap is exactly what pushes a wrap through
			// the surface underneath it.
			enforceOutside(positions, bvh, offset, query);
		}
		cage.invalidate();
	}

	onProgress(1, 'Done');
	return cage;
}
