/**
 * IndexedMesh — the one mesh representation the solvers work on.
 *
 * Deliberately plain: two typed arrays and lazily-built derived data. It knows
 * nothing about three.js so the whole geom/ and solver/ tree can run inside a
 * Web Worker and be reasoned about without a renderer in the picture. The
 * three.js <-> IndexedMesh conversion lives in src/viewport/convert.js and
 * nowhere else.
 *
 * Entry point for adding derived data (curvature, UVs, ...): add a lazy
 * getter here following the pattern of faceNormals.
 */

import {
	triangleNormal,
	cornerAngle,
	FEATURE_FACE,
	FEATURE_EDGE_AB,
	FEATURE_EDGE_BC,
	FEATURE_EDGE_CA,
} from './triangle.js';
// FEATURE_VERTEX_A/B/C are deliberately not imported: they are 0, 1 and 2, and
// pseudoNormalFor uses that fact to index the triangle's corners directly.

export class IndexedMesh {
	/**
	 * @param {Float32Array} positions xyz triplets
	 * @param {Uint32Array}  indices   triangle corner indices
	 */
	constructor(positions, indices) {
		this.positions = positions;
		this.indices = indices;
		this._faceNormals = null;
		this._vertexNormals = null;
		this._pseudoNormals = null;
		this._adjacency = null;
		this._bounds = null;
	}

	get vertexCount() { return this.positions.length / 3; }
	get triangleCount() { return this.indices.length / 3; }

	clone() {
		return new IndexedMesh(this.positions.slice(), this.indices.slice());
	}

	/**
	 * Drops every cached derivative. Call after mutating positions in place.
	 *
	 * Adjacency survives, because it depends on indices only and moving vertices
	 * cannot change it. If you change the INDICES, this is not the method you
	 * want — use replaceGeometry, which clears adjacency too.
	 */
	invalidate() {
		this._faceNormals = null;
		this._vertexNormals = null;
		this._pseudoNormals = null;
		this._bounds = null;
	}

	/**
	 * Swap in an entirely new set of positions and indices, dropping every cache
	 * INCLUDING adjacency.
	 *
	 * Exists so a solver can collapse edges partway through and carry on with the
	 * same mesh object, rather than handing its caller a different one. The
	 * distinction from `invalidate` matters: adjacency is keyed on indices, and
	 * after a collapse the old adjacency describes vertices that no longer exist.
	 * Reusing it reads neighbours past the end of the new arrays.
	 */
	replaceGeometry(positions, indices) {
		this.positions = positions;
		this.indices = indices;
		this._adjacency = null;
		this.invalidate();
	}

	/** { min:[x,y,z], max:[x,y,z], center:[x,y,z], size:[x,y,z], radius } */
	get bounds() {
		if (this._bounds) return this._bounds;
		const p = this.positions;
		let minX = Infinity, minY = Infinity, minZ = Infinity;
		let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
		for (let i = 0; i < p.length; i += 3) {
			if (p[i] < minX) minX = p[i];
			if (p[i + 1] < minY) minY = p[i + 1];
			if (p[i + 2] < minZ) minZ = p[i + 2];
			if (p[i] > maxX) maxX = p[i];
			if (p[i + 1] > maxY) maxY = p[i + 1];
			if (p[i + 2] > maxZ) maxZ = p[i + 2];
		}
		const center = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];

		// Exact-enough bounding sphere: the radius of the smallest sphere about
		// the AABB centre that still contains every vertex. Cheaper than Ritter
		// and never under-estimates, which is what the cage sizing depends on —
		// a cage built from an under-estimated radius would start intersecting
		// the model, and the whole "fully contains it" promise breaks.
		let r2 = 0;
		for (let i = 0; i < p.length; i += 3) {
			const dx = p[i] - center[0], dy = p[i + 1] - center[1], dz = p[i + 2] - center[2];
			const d2 = dx * dx + dy * dy + dz * dz;
			if (d2 > r2) r2 = d2;
		}

		this._bounds = {
			min: [minX, minY, minZ],
			max: [maxX, maxY, maxZ],
			center,
			size: [maxX - minX, maxY - minY, maxZ - minZ],
			radius: Math.sqrt(r2),
		};
		return this._bounds;
	}

	/** Unit face normals, 3 floats per triangle. */
	get faceNormals() {
		if (this._faceNormals) return this._faceNormals;
		const { positions: p, indices: ix } = this;
		const n = new Float32Array(ix.length);
		const tmp = [0, 0, 0];
		for (let t = 0; t < ix.length; t += 3) {
			const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
			triangleNormal(
				p[a], p[a + 1], p[a + 2],
				p[b], p[b + 1], p[b + 2],
				p[c], p[c + 1], p[c + 2],
				tmp,
			);
			const len = Math.hypot(tmp[0], tmp[1], tmp[2]) || 1;
			n[t] = tmp[0] / len; n[t + 1] = tmp[1] / len; n[t + 2] = tmp[2] / len;
		}
		this._faceNormals = n;
		return n;
	}

	/** Area-weighted smooth vertex normals, 3 floats per vertex. */
	get vertexNormals() {
		if (this._vertexNormals) return this._vertexNormals;
		const { positions: p, indices: ix } = this;
		const n = new Float32Array(p.length);
		const tmp = [0, 0, 0];
		for (let t = 0; t < ix.length; t += 3) {
			const ia = ix[t], ib = ix[t + 1], ic = ix[t + 2];
			const a = ia * 3, b = ib * 3, c = ic * 3;
			// Unnormalised cross product is already area-weighted (its length is
			// twice the triangle area), so accumulating it directly gives the
			// area weighting for free.
			triangleNormal(
				p[a], p[a + 1], p[a + 2],
				p[b], p[b + 1], p[b + 2],
				p[c], p[c + 1], p[c + 2],
				tmp,
			);
			for (let k = 0; k < 3; k++) {
				n[a + k] += tmp[k];
				n[b + k] += tmp[k];
				n[c + k] += tmp[k];
			}
		}
		for (let i = 0; i < n.length; i += 3) {
			const len = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
			n[i] /= len; n[i + 1] /= len; n[i + 2] /= len;
		}
		this._vertexNormals = n;
		return n;
	}

	/**
	 * Angle-weighted pseudonormals, one per mesh feature (Baerentzen & Aanaes,
	 * "Signed Distance Computation Using the Angle Weighted Pseudonormal", 2005).
	 *
	 * WHY THIS EXISTS: to decide whether a point is inside or outside, you take
	 * the closest point on the surface and check which side of it you are on. If
	 * you always use the face normal for that, the test is wrong whenever the
	 * closest point lands on an edge or a vertex — which is most of the time on
	 * a hard-surface model. The angle-weighted pseudonormal is the unique normal
	 * for which the sign test is provably correct at every feature.
	 *
	 * Getting this wrong does not produce an obvious bug. It produces cage
	 * vertices that occasionally tunnel through the target at concave creases,
	 * which reads as random spikes in the wrap. Do not "simplify" this back to
	 * face normals.
	 *
	 * Requires welded topology — see weld(). On a mesh with split vertices the
	 * edge/vertex normals will only ever see one of the duplicates and the sign
	 * test degrades back to the face-normal case.
	 *
	 * @returns {{vertex: Float32Array, edge: Float32Array}}
	 *   vertex: 3 floats per vertex.
	 *   edge:   9 floats per triangle — the normal for local edge 0 (ab), 1 (bc),
	 *           2 (ca), each being the sum of the two faces sharing that edge.
	 */
	get pseudoNormals() {
		if (this._pseudoNormals) return this._pseudoNormals;
		const { positions: p, indices: ix } = this;
		const faceN = this.faceNormals;
		const triCount = ix.length / 3;

		const vertexN = new Float32Array(p.length);
		const edgeN = new Float32Array(triCount * 9);

		// Edge normals: accumulate both adjacent faces against a shared key.
		// A Map of "loVertex,hiVertex" is the readable option and the cost is
		// paid once per target mesh, not per query.
		const edgeAccum = new Map();
		const localEdges = [[0, 1], [1, 2], [2, 0]];

		for (let t = 0; t < triCount; t++) {
			const i0 = ix[t * 3], i1 = ix[t * 3 + 1], i2 = ix[t * 3 + 2];
			const tri = [i0, i1, i2];
			const nx = faceN[t * 3], ny = faceN[t * 3 + 1], nz = faceN[t * 3 + 2];

			// Vertex accumulation, weighted by the interior angle at that corner.
			const a = i0 * 3, b = i1 * 3, c = i2 * 3;
			const angles = [
				cornerAngle(p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]),
				cornerAngle(p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2], p[a], p[a + 1], p[a + 2]),
				cornerAngle(p[c], p[c + 1], p[c + 2], p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2]),
			];
			for (let k = 0; k < 3; k++) {
				const base = tri[k] * 3;
				vertexN[base] += nx * angles[k];
				vertexN[base + 1] += ny * angles[k];
				vertexN[base + 2] += nz * angles[k];
			}

			for (let e = 0; e < 3; e++) {
				const u = tri[localEdges[e][0]];
				const v = tri[localEdges[e][1]];
				const key = u < v ? `${u},${v}` : `${v},${u}`;
				const acc = edgeAccum.get(key);
				if (acc) {
					acc[0] += nx; acc[1] += ny; acc[2] += nz;
				} else {
					edgeAccum.set(key, [nx, ny, nz]);
				}
			}
		}

		for (let t = 0; t < triCount; t++) {
			const tri = [ix[t * 3], ix[t * 3 + 1], ix[t * 3 + 2]];
			for (let e = 0; e < 3; e++) {
				const u = tri[localEdges[e][0]];
				const v = tri[localEdges[e][1]];
				const key = u < v ? `${u},${v}` : `${v},${u}`;
				const acc = edgeAccum.get(key);
				const len = Math.hypot(acc[0], acc[1], acc[2]) || 1;
				const o = t * 9 + e * 3;
				edgeN[o] = acc[0] / len;
				edgeN[o + 1] = acc[1] / len;
				edgeN[o + 2] = acc[2] / len;
			}
		}

		for (let i = 0; i < vertexN.length; i += 3) {
			const len = Math.hypot(vertexN[i], vertexN[i + 1], vertexN[i + 2]) || 1;
			vertexN[i] /= len; vertexN[i + 1] /= len; vertexN[i + 2] /= len;
		}

		this._pseudoNormals = { vertex: vertexN, edge: edgeN };
		return this._pseudoNormals;
	}

	/**
	 * One-ring vertex neighbours in CSR form, for Laplacian relaxation.
	 * offsets[i] .. offsets[i+1] indexes into neighbours[].
	 */
	get adjacency() {
		if (this._adjacency) return this._adjacency;
		const { indices: ix } = this;
		const vCount = this.vertexCount;
		const counts = new Uint32Array(vCount);

		// Collect unique neighbour pairs first, otherwise a vertex shared by N
		// triangles gets its neighbours counted N times and the Laplacian ends up
		// weighted by triangle valence instead of being uniform.
		const seen = new Set();
		const pairs = [];
		for (let t = 0; t < ix.length; t += 3) {
			const tri = [ix[t], ix[t + 1], ix[t + 2]];
			for (let e = 0; e < 3; e++) {
				const u = tri[e];
				const v = tri[(e + 1) % 3];
				if (u === v) continue;
				const key = u < v ? u * vCount + v : v * vCount + u;
				if (seen.has(key)) continue;
				seen.add(key);
				pairs.push(u, v);
				counts[u]++;
				counts[v]++;
			}
		}

		const offsets = new Uint32Array(vCount + 1);
		for (let i = 0; i < vCount; i++) offsets[i + 1] = offsets[i] + counts[i];
		const neighbours = new Uint32Array(offsets[vCount]);
		const cursor = offsets.slice(0, vCount);
		for (let i = 0; i < pairs.length; i += 2) {
			const u = pairs[i], v = pairs[i + 1];
			neighbours[cursor[u]++] = v;
			neighbours[cursor[v]++] = u;
		}

		this._adjacency = { offsets, neighbours };
		return this._adjacency;
	}
}

/**
 * Merge vertices that share a position, rebuilding indices.
 *
 * Imported meshes almost never arrive welded: OBJ splits vertices per UV seam,
 * STL has no index buffer at all. Unwelded input silently breaks two things —
 * pseudonormals (see above) and Laplacian relaxation (neighbours across a seam
 * are invisible, so the wrap tears along it). Weld the target and the cage
 * before either is used.
 *
 * @param {IndexedMesh} mesh
 * @param {number} tolerance absolute distance below which two vertices are one
 */
export function weld(mesh, tolerance = 1e-6) {
	const { positions: p, indices: ix } = mesh;
	const vCount = p.length / 3;

	// Quantising to a grid makes this a hash lookup rather than an O(n^2) scan.
	// The grid is the tolerance, so two points can still land in adjacent cells
	// and stay separate; that is acceptable here and is why the default
	// tolerance is far below any real modelling precision.
	const inv = 1 / tolerance;
	const map = new Map();
	const remap = new Uint32Array(vCount);
	const out = [];

	for (let i = 0; i < vCount; i++) {
		const x = Math.round(p[i * 3] * inv);
		const y = Math.round(p[i * 3 + 1] * inv);
		const z = Math.round(p[i * 3 + 2] * inv);
		const key = `${x},${y},${z}`;
		const existing = map.get(key);
		if (existing === undefined) {
			const newIndex = out.length / 3;
			map.set(key, newIndex);
			out.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
			remap[i] = newIndex;
		} else {
			remap[i] = existing;
		}
	}

	// Degenerate triangles appear naturally once vertices merge; drop them
	// rather than letting them poison normals with zero-length cross products.
	const newIndices = [];
	for (let t = 0; t < ix.length; t += 3) {
		const a = remap[ix[t]], b = remap[ix[t + 1]], c = remap[ix[t + 2]];
		if (a === b || b === c || c === a) continue;
		newIndices.push(a, b, c);
	}

	return new IndexedMesh(new Float32Array(out), new Uint32Array(newIndices));
}

/**
 * Interpolated smooth normal at a point lying on triangle `t`.
 *
 * Used by the Target Normal Project wrap method, which is defined in terms of
 * the target's *smooth* normal rather than its faceted one — that is the whole
 * reason it produces a cleaner projection than Nearest Surface Point.
 */
export function interpolatedNormal(mesh, t, px, py, pz, out) {
	const { positions: p, indices: ix } = mesh;
	const n = mesh.vertexNormals;
	const ia = ix[t * 3], ib = ix[t * 3 + 1], ic = ix[t * 3 + 2];
	const a = ia * 3, b = ib * 3, c = ic * 3;

	// Barycentric coordinates by the standard projected-area method.
	const v0x = p[b] - p[a], v0y = p[b + 1] - p[a + 1], v0z = p[b + 2] - p[a + 2];
	const v1x = p[c] - p[a], v1y = p[c + 1] - p[a + 1], v1z = p[c + 2] - p[a + 2];
	const v2x = px - p[a], v2y = py - p[a + 1], v2z = pz - p[a + 2];

	const d00 = v0x * v0x + v0y * v0y + v0z * v0z;
	const d01 = v0x * v1x + v0y * v1y + v0z * v1z;
	const d11 = v1x * v1x + v1y * v1y + v1z * v1z;
	const d20 = v2x * v0x + v2y * v0y + v2z * v0z;
	const d21 = v2x * v1x + v2y * v1y + v2z * v1z;

	const denom = d00 * d11 - d01 * d01;
	let v, w;
	if (Math.abs(denom) < 1e-20) {
		// Degenerate sliver: fall back to the first corner's normal rather than
		// dividing by ~zero and emitting NaN, which would propagate into the
		// cage positions and blank the wrap.
		v = 0; w = 0;
	} else {
		v = (d11 * d20 - d01 * d21) / denom;
		w = (d00 * d21 - d01 * d20) / denom;
	}
	const u = 1 - v - w;

	let nx = n[a] * u + n[b] * v + n[c] * w;
	let ny = n[a + 1] * u + n[b + 1] * v + n[c + 1] * w;
	let nz = n[a + 2] * u + n[b + 2] * v + n[c + 2] * w;
	const len = Math.hypot(nx, ny, nz) || 1;
	out[0] = nx / len; out[1] = ny / len; out[2] = nz / len;
}

/**
 * Edges not shared by exactly two triangles.
 *
 * Zero means the mesh is closed and manifold — which is what "watertight"
 * means in practice, and what decides whether a signed distance field has an
 * interior to find at all.
 *
 * Lives here rather than in sdf.js because both the field builder and the
 * result inspector need it, and two copies of an edge-counting loop is two
 * places for the key convention to drift.
 */
export function countNonManifoldEdges(mesh) {
	const ix = mesh.indices;
	const counts = new Map();
	for (let t = 0; t < ix.length; t += 3) {
		const tri = [ix[t], ix[t + 1], ix[t + 2]];
		for (let e = 0; e < 3; e++) {
			const u = tri[e], v = tri[(e + 1) % 3];
			const key = u < v ? `${u},${v}` : `${v},${u}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
	}
	let bad = 0;
	for (const c of counts.values()) if (c !== 2) bad++;
	return bad;
}

/** Map a FEATURE_* code onto the matching pseudonormal for triangle `t`. */
export function pseudoNormalFor(mesh, t, feature, out) {
	const { vertex, edge } = mesh.pseudoNormals;
	const ix = mesh.indices;

	if (feature === FEATURE_FACE) {
		const n = mesh.faceNormals;
		out[0] = n[t * 3]; out[1] = n[t * 3 + 1]; out[2] = n[t * 3 + 2];
		return;
	}
	if (feature === FEATURE_EDGE_AB || feature === FEATURE_EDGE_BC || feature === FEATURE_EDGE_CA) {
		const e = feature - FEATURE_EDGE_AB;
		const o = t * 9 + e * 3;
		out[0] = edge[o]; out[1] = edge[o + 1]; out[2] = edge[o + 2];
		return;
	}
	// FEATURE_VERTEX_A / _B / _C are 0 / 1 / 2, so they index the corner directly.
	const v = ix[t * 3 + feature] * 3;
	out[0] = vertex[v]; out[1] = vertex[v + 1]; out[2] = vertex[v + 2];
}
