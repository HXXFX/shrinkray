/**
 * Signed distance fields on a dense uniform grid, plus the level-set operations
 * the volumetric solver is built from.
 *
 * This is the Rhino `ShrinkWrap` / Houdini VDB half of the app. The pipeline it
 * exists to support is:
 *
 *   build   -> dilate -> redistance -> erode -> redistance -> smooth -> mesh
 *              \_____________________________________/
 *                      morphological close
 *
 * WHY THE REDISTANCE STEPS ARE MANDATORY, because this is genuinely
 * counter-intuitive and the obvious "optimisation" silently destroys the whole
 * effect:
 *
 * Offsetting a true signed distance field by a constant gives the exact SDF of
 * the offset solid. So `d - r` correctly dilates and `d + r` correctly erodes,
 * and doing both in a row is the identity — no gaps get closed at all. What
 * makes a close operation actually close anything is that once dilation *merges
 * two separate parts*, `d - r` is no longer a true distance field in the newly
 * created interior: it is still measuring to the original geometry, not to the
 * merged surface. Rebuilding a true distance field to the new zero crossing is
 * what discards the memory of the gap. Erode that, and the gap stays shut.
 *
 * Delete the redistance calls and this file computes a very expensive no-op.
 *
 * Entry point for grid sizing and memory: buildSDF.
 */

import { closestPointOnTriangle } from './triangle.js';
import { pseudoNormalFor, countNonManifoldEdges } from './mesh.js';

export class Grid {
	constructor(dims, origin, spacing) {
		this.dims = dims;             // [nx, ny, nz] samples per axis
		this.origin = origin;         // world position of sample (0,0,0)
		this.spacing = spacing;       // uniform, so the field is a true distance
		this.data = new Float32Array(dims[0] * dims[1] * dims[2]);
	}

	get length() { return this.data.length; }

	index(i, j, k) { return (k * this.dims[1] + j) * this.dims[0] + i; }

	worldX(i) { return this.origin[0] + i * this.spacing; }
	worldY(j) { return this.origin[1] + j * this.spacing; }
	worldZ(k) { return this.origin[2] + k * this.spacing; }

	clone() {
		const g = new Grid(this.dims.slice(), this.origin.slice(), this.spacing);
		g.data.set(this.data);
		return g;
	}
}

/**
 * Work out grid dimensions for a target, without allocating anything.
 * Exposed separately so the UI can show the cost before the user commits.
 *
 * @returns {{dims:number[], spacing:number, samples:number, megabytes:number}}
 */
export function planGrid(bounds, resolution, marginWorld) {
	const size = bounds.size;
	/*
	 * The floor guards a model with no extent at all, and NOTHING ELSE. It used
	 * to be an absolute 1e-6, which on a model 2e-12 across became the longest
	 * axis outright: the grid then spanned 1e-6 while the model occupied a
	 * millionth of a single voxel, so no cell ever straddled the surface and the
	 * solve returned an empty mesh — reported to the user as "the shrink
	 * produced nothing", which points at Grid detail and sends anyone
	 * investigating in the wrong direction entirely.
	 */
	const longest = Math.max(size[0], size[1], size[2]) || Number.MIN_VALUE;
	const spacing = longest / resolution;

	// Uniform spacing on every axis, not `resolution` samples per axis. A
	// non-cubic voxel makes `d` stop being a distance in any single unit, and
	// every operation downstream — offsetting by r, redistancing, thresholding
	// at zero — assumes it is.
	const dims = [0, 1, 2].map((a) => Math.max(4, Math.ceil((size[a] + marginWorld * 2) / spacing) + 1));
	const samples = dims[0] * dims[1] * dims[2];

	return {
		dims,
		spacing,
		samples,
		// Peak concurrent allocation, roughly: the field itself (4 bytes) plus
		// the largest set of scratch buffers alive at once — redistancing holds
		// a rebuilt field (4), a sign array (1) and a fixed-mask (1) alongside it.
		megabytes: (samples * 10) / (1024 * 1024),
	};
}

/**
 * The grid a volumetric shrink will actually use, including the margin.
 *
 * THE ONE PLACE THIS IS WORKED OUT. Both the solver and the panel's readout
 * call it, so the "126x108x129 · 15 MB" the user reads before pressing Shrink
 * is the grid that then gets allocated. Computing the margin separately in the
 * UI is how a readout ends up quietly under-reporting by 40%.
 *
 * @param {object} options resolution, gapBridging and offset in WORLD units
 */
export function planShrinkGrid(bounds, { resolution, gapBridging = 0, offset = 0, marginVoxels = 4 }) {
	const base = planGrid(bounds, resolution, 0);

	// The exact narrow band must be wide enough to cover every offset applied to
	// it. Reading a dilation of r out of a band narrower than r means the
	// dilation is happening against swept approximations rather than true
	// distances, and the closed result drifts away from the model.
	const bandVoxels = Math.max(3, Math.ceil((gapBridging + Math.abs(offset)) / base.spacing) + 2);

	// Margin holds the band plus a little air, so the surface never touches the
	// grid boundary — a surface clipped by the boundary comes out of Surface
	// Nets as an open mesh, and the flood fill loses its guaranteed-outside seed.
	const margin = (marginVoxels + bandVoxels) * base.spacing;

	return { ...planGrid(bounds, resolution, margin), bandVoxels };
}

/**
 * Is every edge shared by exactly two triangles?
 *
 * "Inside" is only meaningful for a closed surface. An open one — a scanned
 * shell, a plane, a model with its bottom deleted — has no interior to find,
 * and the flood fill below would happily leak through the opening and mark the
 * whole grid as outside, producing an empty result. Callers use this to switch
 * to the unsigned/thickness path instead of silently returning nothing.
 */
export function isWatertight(mesh) {
	return countNonManifoldEdges(mesh) === 0;
}

const SIGN_UNKNOWN = 0;
const SIGN_OUTSIDE = 1;
const SIGN_INSIDE = -1;

/**
 * Build a signed distance field from a mesh.
 *
 * Exact distances are computed only in a narrow band around the surface, by
 * rasterising each triangle into the voxels near it. That is proportional to
 * surface area rather than grid volume, which is the difference between a
 * fraction of a second and a minute at useful resolutions. The rest of the grid
 * is filled by fast sweeping, which propagates distance outwards in linear
 * time.
 *
 * @param {import('./mesh.js').IndexedMesh} mesh
 * @param {object} options
 * @param {number} options.resolution voxels along the longest axis
 * @param {number} options.gapBridging world-unit dilation the caller will apply
 * @param {number} options.offset world-unit offset the caller will apply
 * @param {number} options.shellThickness when the mesh is not watertight, treat
 *   it as a solid slab of this thickness instead of trying to find an interior
 * @param {(f:number,label:string)=>void} onProgress
 */
export function buildSDF(mesh, options, onProgress = () => {}) {
	const { shellThickness = 0 } = options;
	const bounds = mesh.bounds;
	// Watertightness is a property of the mesh, never of the settings.
	//
	// This previously read `shellThickness > 0 ? false : isWatertight(mesh)`,
	// which — because Shell thickness has a non-zero minimum — meant EVERY model
	// was treated as an open shell. The wrap came out as a thin skin following
	// both sides of every surface instead of a solid enclosing the model, and it
	// looked plausible enough not to be obviously wrong. Shell thickness is a
	// fallback for open input, not a mode.
	const watertight = isWatertight(mesh);

	const final = planShrinkGrid(bounds, options);
	const bandVoxels = final.bandVoxels;

	const grid = new Grid(final.dims, [
		bounds.center[0] - (final.dims[0] - 1) * final.spacing / 2,
		bounds.center[1] - (final.dims[1] - 1) * final.spacing / 2,
		bounds.center[2] - (final.dims[2] - 1) * final.spacing / 2,
	], final.spacing);

	const [nx, ny, nz] = grid.dims;
	const dist = grid.data;
	const sign = new Int8Array(dist.length);
	dist.fill(Infinity);

	const { positions: p, indices: ix } = mesh;
	const triCount = mesh.triangleCount;
	const hit = new Float64Array(3);
	const normal = new Float64Array(3);
	const band = bandVoxels * grid.spacing;

	// --- exact narrow band -------------------------------------------------
	for (let t = 0; t < triCount; t++) {
		const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;

		let minI = Infinity, minJ = Infinity, minK = Infinity;
		let maxI = -Infinity, maxJ = -Infinity, maxK = -Infinity;
		for (const v of [a, b, c]) {
			const i = (p[v] - grid.origin[0]) / grid.spacing;
			const j = (p[v + 1] - grid.origin[1]) / grid.spacing;
			const k = (p[v + 2] - grid.origin[2]) / grid.spacing;
			minI = Math.min(minI, i); maxI = Math.max(maxI, i);
			minJ = Math.min(minJ, j); maxJ = Math.max(maxJ, j);
			minK = Math.min(minK, k); maxK = Math.max(maxK, k);
		}
		const i0 = Math.max(0, Math.floor(minI - bandVoxels)), i1 = Math.min(nx - 1, Math.ceil(maxI + bandVoxels));
		const j0 = Math.max(0, Math.floor(minJ - bandVoxels)), j1 = Math.min(ny - 1, Math.ceil(maxJ + bandVoxels));
		const k0 = Math.max(0, Math.floor(minK - bandVoxels)), k1 = Math.min(nz - 1, Math.ceil(maxK + bandVoxels));

		for (let k = k0; k <= k1; k++) {
			const wz = grid.worldZ(k);
			for (let j = j0; j <= j1; j++) {
				const wy = grid.worldY(j);
				for (let i = i0; i <= i1; i++) {
					const wx = grid.worldX(i);
					const feature = closestPointOnTriangle(
						wx, wy, wz,
						p[a], p[a + 1], p[a + 2],
						p[b], p[b + 1], p[b + 2],
						p[c], p[c + 1], p[c + 2],
						hit,
					);
					const dx = hit[0] - wx, dy = hit[1] - wy, dz = hit[2] - wz;
					const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
					if (d > band) continue;

					const idx = (k * ny + j) * nx + i;
					if (d >= dist[idx]) continue;
					dist[idx] = d;

					if (watertight) {
						// Sign is settled here, while the winning triangle is still in
						// hand — storing a closest-triangle index for the whole grid
						// instead would cost another 4 bytes per voxel, which at 256^3
						// is 67 MB for information used exactly once.
						pseudoNormalFor(mesh, t, feature, normal);
						const side = -dx * normal[0] - dy * normal[1] - dz * normal[2];
						sign[idx] = side < 0 ? SIGN_INSIDE : SIGN_OUTSIDE;
					} else {
						sign[idx] = SIGN_OUTSIDE;
					}
				}
			}
		}

		if ((t & 1023) === 0) onProgress(0.35 * (t / triCount), 'Voxelising');
	}

	// --- sign for everything outside the band ------------------------------
	if (watertight) {
		onProgress(0.4, 'Flood filling');
		floodFillOutside(grid, sign);
	} else {
		// No interior to find. Every voxel is "outside" the surface, and the
		// caller turns the unsigned field into a solid by thresholding at
		// shellThickness rather than at zero.
		for (let i = 0; i < sign.length; i++) if (sign[i] === SIGN_UNKNOWN) sign[i] = SIGN_OUTSIDE;
	}

	onProgress(0.5, 'Sweeping distance');
	fastSweep(grid);

	for (let i = 0; i < dist.length; i++) {
		if (sign[i] === SIGN_INSIDE) dist[i] = -dist[i];
	}

	// An open mesh becomes a slab: |d| - halfThickness is negative within
	// halfThickness of the surface. This is the same idea as Rhino's "Inflate
	// Vertices and Points", which builds a solid out of geometry that has no
	// volume of its own.
	if (!watertight && shellThickness > 0) {
		const half = shellThickness / 2;
		for (let i = 0; i < dist.length; i++) dist[i] = Math.abs(dist[i]) - half;
	}

	return { grid, watertight };
}

/**
 * Mark every voxel reachable from the grid boundary without crossing the band
 * as outside; whatever is left unreached is inside.
 *
 * Uses an explicit queue rather than recursion: a 256^3 grid has 16.7 million
 * voxels and a recursive fill would blow the JavaScript stack long before it
 * finished.
 */
function floodFillOutside(grid, sign) {
	const [nx, ny, nz] = grid.dims;
	const queue = new Int32Array(sign.length);
	let head = 0, tail = 0;

	const push = (idx) => {
		if (sign[idx] !== SIGN_UNKNOWN) return;
		sign[idx] = SIGN_OUTSIDE;
		queue[tail++] = idx;
	};

	// The grid is built with a margin, so its entire boundary is guaranteed to
	// be outside the model. That guarantee comes from planGrid's margin — if
	// that ever shrinks to zero, this seeding becomes wrong.
	for (let k = 0; k < nz; k++) {
		for (let j = 0; j < ny; j++) {
			for (let i = 0; i < nx; i++) {
				if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
					push((k * ny + j) * nx + i);
				}
			}
		}
	}

	while (head < tail) {
		const idx = queue[head++];
		const i = idx % nx;
		const j = ((idx - i) / nx) % ny;
		const k = (idx - i - j * nx) / (nx * ny);
		if (i > 0) push(idx - 1);
		if (i < nx - 1) push(idx + 1);
		if (j > 0) push(idx - nx);
		if (j < ny - 1) push(idx + nx);
		if (k > 0) push(idx - nx * ny);
		if (k < nz - 1) push(idx + nx * ny);
	}

	for (let i = 0; i < sign.length; i++) if (sign[i] === SIGN_UNKNOWN) sign[i] = SIGN_INSIDE;
}

/**
 * Fast sweeping method (Zhao 2005) — solves the eikonal equation |grad d| = 1
 * to turn a partially-filled distance field into a complete one.
 *
 * Eight sweeps, one per combination of traversal direction on the three axes,
 * because information has to be able to travel in all eight octant directions
 * and a single ordered pass only carries it one way.
 *
 * Operates on unsigned magnitudes; the caller re-applies the sign afterwards.
 */
function fastSweep(grid) {
	const [nx, ny, nz] = grid.dims;
	const d = grid.data;
	const h = grid.spacing;

	const sweeps = [
		[1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1],
		[1, 1, -1], [-1, 1, -1], [1, -1, -1], [-1, -1, -1],
	];

	for (const [si, sj, sk] of sweeps) {
		const kStart = sk > 0 ? 0 : nz - 1, kEnd = sk > 0 ? nz : -1;
		const jStart = sj > 0 ? 0 : ny - 1, jEnd = sj > 0 ? ny : -1;
		const iStart = si > 0 ? 0 : nx - 1, iEnd = si > 0 ? nx : -1;

		for (let k = kStart; k !== kEnd; k += sk) {
			for (let j = jStart; j !== jEnd; j += sj) {
				for (let i = iStart; i !== iEnd; i += si) {
					const idx = (k * ny + j) * nx + i;
					const current = d[idx];
					if (current === 0) continue;

					const a = Math.min(
						i > 0 ? d[idx - 1] : Infinity,
						i < nx - 1 ? d[idx + 1] : Infinity,
					);
					const b = Math.min(
						j > 0 ? d[idx - nx] : Infinity,
						j < ny - 1 ? d[idx + nx] : Infinity,
					);
					const c = Math.min(
						k > 0 ? d[idx - nx * ny] : Infinity,
						k < nz - 1 ? d[idx + nx * ny] : Infinity,
					);

					const candidate = godunov(a, b, c, h);
					if (candidate < current) d[idx] = candidate;
				}
			}
		}
	}
}

/**
 * Godunov upwind solution of (d-a)^2 + (d-b)^2 + (d-c)^2 = h^2, considering
 * only the neighbours the characteristic actually comes from.
 *
 * Start with the smallest neighbour and admit the next one only if the
 * one-neighbour answer has already passed it; admitting a neighbour the
 * solution has not reached yet gives a value below the true distance, and
 * because sweeping only ever lowers values that error is permanent.
 */
function godunov(a, b, c, h) {
	// Sort ascending; three values, so an explicit network beats a sort call
	// that allocates.
	let x = a, y = b, z = c, t;
	if (x > y) { t = x; x = y; y = t; }
	if (y > z) { t = y; y = z; z = t; }
	if (x > y) { t = x; x = y; y = t; }

	if (!isFinite(x)) return Infinity;

	let d = x + h;
	if (d <= y) return d;

	// Two-neighbour case.
	const disc2 = 2 * h * h - (x - y) * (x - y);
	if (disc2 < 0) return d;
	d = (x + y + Math.sqrt(disc2)) / 2;
	if (d <= z || !isFinite(z)) return d;

	// Three-neighbour case.
	const sum = x + y + z;
	const disc3 = sum * sum - 3 * (x * x + y * y + z * z - h * h);
	if (disc3 < 0) return d;
	return (sum + Math.sqrt(disc3)) / 3;
}

/** Shift the whole field, moving the zero isosurface outwards by `amount`. */
export function offsetField(grid, amount) {
	const d = grid.data;
	for (let i = 0; i < d.length; i++) d[i] -= amount;
}

/**
 * Rebuild a true distance field around the current zero crossing.
 *
 * Cells adjacent to a sign change keep an interpolated distance to it and act
 * as the boundary condition; everything else is recomputed by sweeping. See the
 * long note at the top of this file for why skipping this makes the close
 * operation a no-op.
 */
export function redistance(grid) {
	const [nx, ny, nz] = grid.dims;
	const d = grid.data;
	const h = grid.spacing;
	const sign = new Int8Array(d.length);
	const fixed = new Uint8Array(d.length);
	const rebuilt = new Float32Array(d.length).fill(Infinity);

	for (let i = 0; i < d.length; i++) sign[i] = d[i] < 0 ? SIGN_INSIDE : SIGN_OUTSIDE;

	const consider = (idx, neighbour) => {
		if (sign[idx] === sign[neighbour]) return;
		// Linear interpolation to where the field crosses zero between the two
		// samples. This is first-order accurate, which is all the subsequent
		// sweep can carry anyway.
		const a = Math.abs(d[idx]), b = Math.abs(d[neighbour]);
		const denom = a + b;
		const crossing = denom > 1e-20 ? (a / denom) * h : 0;
		if (crossing < rebuilt[idx]) { rebuilt[idx] = crossing; fixed[idx] = 1; }
	};

	for (let k = 0; k < nz; k++) {
		for (let j = 0; j < ny; j++) {
			for (let i = 0; i < nx; i++) {
				const idx = (k * ny + j) * nx + i;
				if (i > 0) consider(idx, idx - 1);
				if (i < nx - 1) consider(idx, idx + 1);
				if (j > 0) consider(idx, idx - nx);
				if (j < ny - 1) consider(idx, idx + nx);
				if (k > 0) consider(idx, idx - nx * ny);
				if (k < nz - 1) consider(idx, idx + nx * ny);
			}
		}
	}

	const scratch = new Grid(grid.dims, grid.origin, grid.spacing);
	scratch.data = rebuilt;
	fastSweep(scratch);

	for (let i = 0; i < d.length; i++) {
		d[i] = sign[i] === SIGN_INSIDE ? -rebuilt[i] : rebuilt[i];
	}
	return grid;
}

/**
 * Smooth the field itself, which smooths the surface it encodes.
 *
 * A Laplacian blur of an SDF approximates mean curvature flow — the same thing
 * Houdini's VDB Smooth SDF does, and it has the same well-known side effect of
 * eroding thin features. Each pass is followed by a redistance in the volumetric
 * solver so the field stays a usable distance field rather than drifting into
 * something merely sign-correct.
 */
export function smoothField(grid, iterations) {
	if (iterations <= 0) return grid;
	const [nx, ny, nz] = grid.dims;
	const d = grid.data;
	const next = new Float32Array(d.length);

	for (let pass = 0; pass < iterations; pass++) {
		next.set(d);
		for (let k = 1; k < nz - 1; k++) {
			for (let j = 1; j < ny - 1; j++) {
				for (let i = 1; i < nx - 1; i++) {
					const idx = (k * ny + j) * nx + i;
					const sum = d[idx - 1] + d[idx + 1]
						+ d[idx - nx] + d[idx + nx]
						+ d[idx - nx * ny] + d[idx + nx * ny];
					// Half weight on the average keeps the pass unconditionally
					// stable; a full replacement oscillates on a 6-neighbour stencil.
					next[idx] = d[idx] + (sum / 6 - d[idx]) * 0.5;
				}
			}
		}
		d.set(next);
	}
	return grid;
}
