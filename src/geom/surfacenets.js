/**
 * Surface Nets — extract a mesh from the zero isosurface of a Grid.
 *
 * Chosen over marching cubes for three reasons, in order of how much they
 * mattered:
 *
 * 1. It needs no lookup tables. Marching cubes requires a 256-entry edge table
 *    and a 256x16 triangle table of hand-transcribed data; a single wrong digit
 *    produces holes in one specific corner configuration, which is close to
 *    impossible to spot by looking at the output. Surface Nets derives its one
 *    small table at module load from first principles.
 * 2. Better triangles. Marching cubes emits slivers wherever the surface
 *    clips a corner; Surface Nets places one vertex per cell at the centroid of
 *    its crossings, giving the near-uniform triangulation visible in the
 *    reference renders.
 * 3. It is most likely what the reference implementation does. McNeel have not
 *    said what Rhino's ShrinkWrap uses internally, but the observation on their
 *    forum is that it looks like "some Naive Surface Net".
 *
 * The trade-off, stated plainly: Surface Nets rounds off sharp edges that
 * marching cubes would keep, because a single averaged vertex per cell cannot
 * represent two surface planes meeting inside that cell. For a shrinkwrap
 * that is the desired behaviour — wrapping material rounds corners too — but it
 * is a real limitation, and dual contouring with QEF vertex placement is the
 * upgrade path if sharp features are ever wanted.
 */

import { IndexedMesh } from './mesh.js';

/**
 * Cube corner ordering: corner c has offsets dx = c&1, dy = (c>>1)&1, dz = (c>>2)&1.
 * The twelve edges as corner pairs, grouped by axis.
 */
const EDGE_CORNERS = [
	[0, 1], [2, 3], [4, 5], [6, 7],   // along x
	[0, 2], [1, 3], [4, 6], [5, 7],   // along y
	[0, 4], [1, 5], [2, 6], [3, 7],   // along z
];

/**
 * Which edges are crossed for each of the 256 corner sign masks.
 * Derived rather than transcribed — see the note above about table errors.
 */
const EDGE_MASK = (() => {
	const table = new Uint16Array(256);
	for (let mask = 0; mask < 256; mask++) {
		let bits = 0;
		for (let e = 0; e < 12; e++) {
			const [a, b] = EDGE_CORNERS[e];
			if (((mask >> a) & 1) !== ((mask >> b) & 1)) bits |= 1 << e;
		}
		table[mask] = bits;
	}
	return table;
})();

/**
 * @param {import('./sdf.js').Grid} grid negative inside, positive outside
 * @param {(f:number,label:string)=>void} onProgress
 * @returns {IndexedMesh}
 */
export function surfaceNets(grid, onProgress = () => {}) {
	const [nx, ny, nz] = grid.dims;
	const d = grid.data;
	const { origin, spacing } = grid;

	const cellNx = nx - 1, cellNy = ny - 1, cellNz = nz - 1;
	const cellVertex = new Int32Array(cellNx * cellNy * cellNz).fill(-1);

	const positions = [];
	const cornerValues = new Float64Array(8);

	// --- one vertex per cell that the surface passes through ---------------
	for (let k = 0; k < cellNz; k++) {
		for (let j = 0; j < cellNy; j++) {
			for (let i = 0; i < cellNx; i++) {
				let mask = 0;
				for (let c = 0; c < 8; c++) {
					const ci = i + (c & 1);
					const cj = j + ((c >> 1) & 1);
					const ck = k + ((c >> 2) & 1);
					const value = d[(ck * ny + cj) * nx + ci];
					cornerValues[c] = value;
					if (value < 0) mask |= 1 << c;
				}
				if (mask === 0 || mask === 255) continue;

				const bits = EDGE_MASK[mask];
				let sx = 0, sy = 0, sz = 0, crossings = 0;
				for (let e = 0; e < 12; e++) {
					if ((bits & (1 << e)) === 0) continue;
					const [ca, cb] = EDGE_CORNERS[e];
					const va = cornerValues[ca], vb = cornerValues[cb];
					// Where the field crosses zero along this edge.
					const denom = va - vb;
					const t = Math.abs(denom) > 1e-20 ? va / denom : 0.5;
					const ax = ca & 1, ay = (ca >> 1) & 1, az = (ca >> 2) & 1;
					const bx = cb & 1, by = (cb >> 1) & 1, bz = (cb >> 2) & 1;
					sx += ax + (bx - ax) * t;
					sy += ay + (by - ay) * t;
					sz += az + (bz - az) * t;
					crossings++;
				}

				cellVertex[(k * cellNy + j) * cellNx + i] = positions.length / 3;
				positions.push(
					origin[0] + (i + sx / crossings) * spacing,
					origin[1] + (j + sy / crossings) * spacing,
					origin[2] + (k + sz / crossings) * spacing,
				);
			}
		}
		if ((k & 15) === 0) onProgress(0.5 * (k / cellNz), 'Extracting surface');
	}

	// --- one quad per grid edge that the surface crosses -------------------
	const indices = [];
	const cellIndex = (i, j, k) => cellVertex[(k * cellNy + j) * cellNx + i];

	const quad = (a, b, c, e, flip) => {
		if (a < 0 || b < 0 || c < 0 || e < 0) return;
		if (flip) indices.push(a, c, b, a, e, c);
		else indices.push(a, b, c, a, c, e);
	};

	// Every crossed grid edge is shared by exactly four cells, and those four
	// cell vertices form one quad of the surface. Start at 1 so all four
	// neighbours exist; the grid's margin guarantees nothing is lost at the
	// boundary because the surface never reaches it.
	for (let k = 1; k < cellNz; k++) {
		for (let j = 1; j < cellNy; j++) {
			for (let i = 1; i < cellNx; i++) {
				const idx = (k * ny + j) * nx + i;
				const here = d[idx] < 0;

				if ((d[idx + 1] < 0) !== here) {
					// Loop around +x, right-handed in the (y, z) plane.
					quad(
						cellIndex(i, j - 1, k - 1), cellIndex(i, j, k - 1),
						cellIndex(i, j, k), cellIndex(i, j - 1, k),
						here,
					);
				}
				if ((d[idx + nx] < 0) !== here) {
					// Loop around +y, right-handed in the (z, x) plane.
					quad(
						cellIndex(i - 1, j, k - 1), cellIndex(i - 1, j, k),
						cellIndex(i, j, k), cellIndex(i, j, k - 1),
						here,
					);
				}
				if ((d[idx + nx * ny] < 0) !== here) {
					// Loop around +z, right-handed in the (x, y) plane.
					quad(
						cellIndex(i - 1, j - 1, k), cellIndex(i, j - 1, k),
						cellIndex(i, j, k), cellIndex(i - 1, j, k),
						here,
					);
				}
			}
		}
		if ((k & 15) === 0) onProgress(0.5 + 0.5 * (k / cellNz), 'Extracting surface');
	}

	const mesh = new IndexedMesh(new Float32Array(positions), new Uint32Array(indices));
	orientOutwards(mesh);
	return mesh;
}

/**
 * Flip the whole mesh if it came out inside-out.
 *
 * Reasoning about quad winding around three different axes is exactly the kind
 * of thing that is easy to get subtly wrong and hard to notice — an inside-out
 * mesh renders as a plausible-looking dark blob rather than as an obvious
 * error. Rather than trusting the derivation above, measure the result: the
 * signed volume of a closed mesh is positive when its faces wind outwards, so
 * one pass over the triangles settles it definitively.
 */
function orientOutwards(mesh) {
	const { positions: p, indices: ix } = mesh;
	let volume = 0;
	for (let t = 0; t < ix.length; t += 3) {
		const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
		// Six times the signed volume of the tetrahedron to the origin.
		volume += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
			- p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
			+ p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
	}
	if (volume >= 0) return;
	for (let t = 0; t < ix.length; t += 3) {
		const tmp = ix[t + 1];
		ix[t + 1] = ix[t + 2];
		ix[t + 2] = tmp;
	}
}
