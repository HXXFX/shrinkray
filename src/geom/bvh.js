/**
 * Bounding volume hierarchy over an IndexedMesh.
 *
 * Written by hand rather than pulled from a library because this is the core of
 * the app: every solver is ultimately a loop over closestPoint / signedDistance,
 * and that code should be readable and tunable in this repository rather than
 * hidden behind a dependency.
 *
 * Nodes live in flat typed arrays instead of objects. That is not premature
 * optimisation — a 500k-triangle target produces hundreds of thousands of
 * nodes, and an object per node makes both the build and the garbage collector
 * visibly slow.
 *
 * Entry points:
 *   build quality   -> _partition()
 *   nearest surface -> closestPoint()
 *   inside/outside  -> signedDistance()
 *   projection      -> raycast()
 */

import { closestPointOnTriangle, rayTriangle } from './triangle.js';
import { pseudoNormalFor } from './mesh.js';

/** Triangles per leaf. Lower = deeper tree, faster queries, slower build. */
const LEAF_SIZE = 8;

/**
 * Traversal stack depth. The tree is not guaranteed balanced (see _partition),
 * so this is sized well above log2 of any plausible triangle count rather than
 * exactly. Overflowing it would corrupt results silently, so it is checked in
 * the build, not here in the hot loop.
 */
const MAX_STACK = 256;

export class BVH {
	/** @param {import('./mesh.js').IndexedMesh} mesh */
	constructor(mesh) {
		this.mesh = mesh;
		const triCount = mesh.triangleCount;

		// triOrder is permuted during the build so each leaf owns a contiguous
		// run. The mesh's own index buffer is never touched.
		this.triOrder = new Uint32Array(triCount);
		for (let i = 0; i < triCount; i++) this.triOrder[i] = i;

		this._centroids = new Float32Array(triCount * 3);
		this._triBounds = new Float32Array(triCount * 6);
		this._computeTriangleData();

		// Capacity is the *balanced* node count. An unbalanced build needs more,
		// so the arrays grow on demand — sizing for the true worst case (2n
		// nodes, which is what a run of 1-vs-rest splits produces) would mean
		// allocating ~64 MB up front for a million-triangle mesh that will
		// almost certainly never need it.
		let capacity = Math.max(4, 2 * Math.ceil(triCount / LEAF_SIZE) + 1);
		this.bounds = new Float32Array(capacity * 6);
		/**
		 * Dual-purpose, decided by count[]:
		 *   leaf     (count > 0) -> index of its first triangle in triOrder
		 *   internal (count = 0) -> index of its RIGHT child
		 *
		 * The right child, not the left. Nodes are allocated depth-first, so a
		 * parent is immediately followed by its entire left subtree — which makes
		 * the left child always `node + 1` and free to store, while the right
		 * child sits an unpredictable distance away and has to be recorded.
		 *
		 * Storing the left child and assuming `right = left + 1` is the obvious
		 * mistake here, and it is a quiet one: it only misbehaves when the left
		 * subtree is deeper than a single leaf, so small meshes look fine and
		 * queries on large ones return confidently wrong answers.
		 */
		this.offset = new Uint32Array(capacity);
		this.count = new Uint32Array(capacity);  // internal: 0; leaf: triangle count
		this._capacity = capacity;
		this.nodeCount = 0;
		this.maxDepth = 0;

		this._buildNode(0, triCount, 0);

		// Trim to what was actually used.
		this.bounds = this.bounds.slice(0, this.nodeCount * 6);
		this.offset = this.offset.slice(0, this.nodeCount);
		this.count = this.count.slice(0, this.nodeCount);

		this._centroids = null;
		this._triBounds = null;

		if (this.maxDepth * 2 + 2 > MAX_STACK) {
			// Never seen in practice, but a silent stack overflow would produce
			// wrong distances rather than an error, which is far worse.
			throw new Error(`BVH depth ${this.maxDepth} exceeds traversal stack of ${MAX_STACK}`);
		}

		// Scratch reused by every query. A BVH is not safe for concurrent
		// traversal; each worker builds its own.
		this._hit = new Float64Array(3);
		this._normal = new Float64Array(3);
		this._stack = new Int32Array(MAX_STACK);
	}

	_computeTriangleData() {
		const { positions: p, indices: ix } = this.mesh;
		const c = this._centroids;
		const b = this._triBounds;
		for (let t = 0; t < this.mesh.triangleCount; t++) {
			const a = ix[t * 3] * 3, bb = ix[t * 3 + 1] * 3, cc = ix[t * 3 + 2] * 3;
			for (let k = 0; k < 3; k++) {
				const v0 = p[a + k], v1 = p[bb + k], v2 = p[cc + k];
				c[t * 3 + k] = (v0 + v1 + v2) / 3;
				b[t * 6 + k] = Math.min(v0, v1, v2);
				b[t * 6 + 3 + k] = Math.max(v0, v1, v2);
			}
		}
	}

	_grow() {
		const capacity = this._capacity * 2;
		const bounds = new Float32Array(capacity * 6);
		const offset = new Uint32Array(capacity);
		const count = new Uint32Array(capacity);
		bounds.set(this.bounds);
		offset.set(this.offset);
		count.set(this.count);
		this.bounds = bounds;
		this.offset = offset;
		this.count = count;
		this._capacity = capacity;
	}

	/** Recursive build over triOrder[start, end). Returns the node index. */
	_buildNode(start, end, depth) {
		if (this.nodeCount >= this._capacity) this._grow();
		if (depth > this.maxDepth) this.maxDepth = depth;

		const nodeIndex = this.nodeCount++;
		const b = this.bounds;
		const tb = this._triBounds;
		const o = nodeIndex * 6;

		let minX = Infinity, minY = Infinity, minZ = Infinity;
		let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
		for (let i = start; i < end; i++) {
			const t = this.triOrder[i] * 6;
			if (tb[t] < minX) minX = tb[t];
			if (tb[t + 1] < minY) minY = tb[t + 1];
			if (tb[t + 2] < minZ) minZ = tb[t + 2];
			if (tb[t + 3] > maxX) maxX = tb[t + 3];
			if (tb[t + 4] > maxY) maxY = tb[t + 4];
			if (tb[t + 5] > maxZ) maxZ = tb[t + 5];
		}
		b[o] = minX; b[o + 1] = minY; b[o + 2] = minZ;
		b[o + 3] = maxX; b[o + 4] = maxY; b[o + 5] = maxZ;

		const n = end - start;
		if (n <= LEAF_SIZE) {
			this.offset[nodeIndex] = start;
			this.count[nodeIndex] = n;
			return nodeIndex;
		}

		const mid = this._partition(start, end, maxX - minX, maxY - minY, maxZ - minZ);
		this.count[nodeIndex] = 0;
		const leftChild = this._buildNode(start, mid, depth + 1);
		const rightChild = this._buildNode(mid, end, depth + 1);

		// Depth-first allocation means the left child is always nodeIndex + 1;
		// the right child is whatever index the left subtree happened to end at,
		// so that is the one worth storing. See the comment on this.offset.
		if (leftChild !== nodeIndex + 1) {
			throw new Error('BVH invariant broken: left child is not the next node');
		}
		this.offset[nodeIndex] = rightChild;
		// Written after both children exist: _grow() may have replaced the array
		// during the recursion, so caching `this.offset` above would write into a
		// discarded buffer. This ordering is load-bearing — do not hoist it.
		return nodeIndex;
	}

	/**
	 * Split at the spatial mean of centroids on the longest axis — "AVERAGE" in
	 * the usual taxonomy. A full surface-area heuristic builds a measurably
	 * better tree but costs several times as long to construct, and for the
	 * query volumes here (tens of thousands of closest-point lookups per solve,
	 * not millions of camera rays per frame) build time dominates. If query time
	 * ever becomes the bottleneck, this function is the one place to change.
	 */
	_partition(start, end, ex, ey, ez) {
		const axis = ex > ey ? (ex > ez ? 0 : 2) : (ey > ez ? 1 : 2);

		let sum = 0;
		for (let i = start; i < end; i++) sum += this._centroids[this.triOrder[i] * 3 + axis];
		const pivot = sum / (end - start);

		let i = start, j = end - 1;
		while (i <= j) {
			if (this._centroids[this.triOrder[i] * 3 + axis] < pivot) {
				i++;
			} else {
				const tmp = this.triOrder[i];
				this.triOrder[i] = this.triOrder[j];
				this.triOrder[j] = tmp;
				j--;
			}
		}

		// A wildly lopsided split happens with clustered or coincident geometry
		// (a lattice, a scan with duplicate faces). Falling back to the median
		// bounds the tree depth; without it, a pathological mesh degenerates the
		// tree towards a linked list and queries go from log n to n.
		const n = end - start;
		if (i - start < n >> 3 || end - i < n >> 3) return start + (n >> 1);
		return i;
	}

	/**
	 * Nearest point on the mesh surface to (px, py, pz).
	 *
	 * @param {object} out reused result object from makeQueryResult()
	 * @returns {object} the same `out`, with triangle === -1 on an empty mesh
	 */
	closestPoint(px, py, pz, out, maxDistance = Infinity) {
		const { positions: p, indices: ix } = this.mesh;
		const b = this.bounds;
		const stack = this._stack;
		const hit = this._hit;

		let bestD2 = maxDistance === Infinity ? Infinity : maxDistance * maxDistance;
		let bestTri = -1, bestFeature = -1;
		let bx = 0, by = 0, bz = 0;

		let sp = 0;
		stack[sp++] = 0;

		while (sp > 0) {
			const node = stack[--sp];
			const o = node * 6;

			// Prune: squared distance from the query point to the node's box.
			const dx = px < b[o] ? b[o] - px : (px > b[o + 3] ? px - b[o + 3] : 0);
			const dy = py < b[o + 1] ? b[o + 1] - py : (py > b[o + 4] ? py - b[o + 4] : 0);
			const dz = pz < b[o + 2] ? b[o + 2] - pz : (pz > b[o + 5] ? pz - b[o + 5] : 0);
			if (dx * dx + dy * dy + dz * dz >= bestD2) continue;

			const cnt = this.count[node];
			if (cnt === 0) {
				// Push the further child first so the nearer one is popped next —
				// tightening bestD2 early is what makes the pruning above pay off.
				const l = node + 1, r = this.offset[node];
				const lo = l * 6, ro = r * 6;
				const ldx = px < b[lo] ? b[lo] - px : (px > b[lo + 3] ? px - b[lo + 3] : 0);
				const ldy = py < b[lo + 1] ? b[lo + 1] - py : (py > b[lo + 4] ? py - b[lo + 4] : 0);
				const ldz = pz < b[lo + 2] ? b[lo + 2] - pz : (pz > b[lo + 5] ? pz - b[lo + 5] : 0);
				const rdx = px < b[ro] ? b[ro] - px : (px > b[ro + 3] ? px - b[ro + 3] : 0);
				const rdy = py < b[ro + 1] ? b[ro + 1] - py : (py > b[ro + 4] ? py - b[ro + 4] : 0);
				const rdz = pz < b[ro + 2] ? b[ro + 2] - pz : (pz > b[ro + 5] ? pz - b[ro + 5] : 0);
				if (ldx * ldx + ldy * ldy + ldz * ldz < rdx * rdx + rdy * rdy + rdz * rdz) {
					stack[sp++] = r; stack[sp++] = l;
				} else {
					stack[sp++] = l; stack[sp++] = r;
				}
				continue;
			}

			const first = this.offset[node];
			for (let k = 0; k < cnt; k++) {
				const t = this.triOrder[first + k];
				const a = ix[t * 3] * 3, bb = ix[t * 3 + 1] * 3, cc = ix[t * 3 + 2] * 3;
				const feature = closestPointOnTriangle(
					px, py, pz,
					p[a], p[a + 1], p[a + 2],
					p[bb], p[bb + 1], p[bb + 2],
					p[cc], p[cc + 1], p[cc + 2],
					hit,
				);
				const ddx = hit[0] - px, ddy = hit[1] - py, ddz = hit[2] - pz;
				const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
				if (d2 < bestD2) {
					bestD2 = d2;
					bestTri = t;
					bestFeature = feature;
					bx = hit[0]; by = hit[1]; bz = hit[2];
				}
			}
		}

		out.x = bx; out.y = by; out.z = bz;
		out.distance = bestTri === -1 ? Infinity : Math.sqrt(bestD2);
		out.triangle = bestTri;
		out.feature = bestFeature;
		return out;
	}

	/**
	 * Signed distance: negative inside the surface, positive outside. Also
	 * writes the surface normal at the closest point into out.nx/ny/nz.
	 *
	 * The sign comes from the angle-weighted pseudonormal of whichever feature
	 * the closest point landed on — see the long note in mesh.js for why the
	 * face normal alone is not good enough.
	 *
	 * On an open (non-watertight) surface "inside" is not well defined and the
	 * answer near the boundary is arbitrary. The volumetric solver deals with
	 * that by closing gaps before it cares about the sign; the cage solvers use
	 * the sign only as a safety rail, so a wrong answer costs one slightly loose
	 * vertex rather than a broken result.
	 */
	signedDistance(px, py, pz, out) {
		this.closestPoint(px, py, pz, out);
		if (out.triangle === -1) {
			out.signedDistance = Infinity;
			out.nx = 0; out.ny = 0; out.nz = 0;
			return out;
		}
		// Separate scratch from _hit on purpose: closestPoint owns _hit, and
		// reusing it here would be correct only by accident of call ordering.
		const n = this._normal;
		pseudoNormalFor(this.mesh, out.triangle, out.feature, n);
		out.nx = n[0]; out.ny = n[1]; out.nz = n[2];
		const side = (px - out.x) * n[0] + (py - out.y) * n[1] + (pz - out.z) * n[2];
		out.signedDistance = side < 0 ? -out.distance : out.distance;
		return out;
	}

	/**
	 * Nearest ray hit. Direction must be normalised.
	 *
	 * @param {object} [out] optional result object from makeQueryResult(); when
	 *   given, receives the hit point and the triangle that was hit, which the
	 *   Target Normal Project wrap method needs in order to read the target's
	 *   interpolated smooth normal at the hit.
	 * @returns {number} distance along the ray, or -1 for a miss
	 */
	raycast(ox, oy, oz, dx, dy, dz, maxDistance = Infinity, out = null) {
		const { positions: p, indices: ix } = this.mesh;
		const b = this.bounds;
		const stack = this._stack;

		// Reciprocals are clamped to a large finite value rather than allowed to
		// reach Infinity. An axis-aligned ray gives a zero component, and
		// Infinity * 0 is NaN — which Math.min/Math.max then propagate through
		// the slab test, so the box is rejected and the ray silently misses
		// geometry it should hit. Axis-aligned rays are not an edge case here:
		// the Project wrap method fires them straight down the X, Y or Z axis.
		const BIG = 1e30;
		const ir = dx !== 0 ? 1 / dx : BIG;
		const jr = dy !== 0 ? 1 / dy : BIG;
		const kr = dz !== 0 ? 1 / dz : BIG;

		let best = maxDistance;
		let bestTri = -1;
		let sp = 0;
		stack[sp++] = 0;

		while (sp > 0) {
			const node = stack[--sp];
			const o = node * 6;

			const t1 = (b[o] - ox) * ir, t2 = (b[o + 3] - ox) * ir;
			const t3 = (b[o + 1] - oy) * jr, t4 = (b[o + 4] - oy) * jr;
			const t5 = (b[o + 2] - oz) * kr, t6 = (b[o + 5] - oz) * kr;
			const tmin = Math.max(Math.max(Math.min(t1, t2), Math.min(t3, t4)), Math.min(t5, t6));
			const tmax = Math.min(Math.min(Math.max(t1, t2), Math.max(t3, t4)), Math.max(t5, t6));
			if (tmax < 0 || tmin > tmax || tmin > best) continue;

			const cnt = this.count[node];
			if (cnt === 0) {
				stack[sp++] = this.offset[node];   // right child
				stack[sp++] = node + 1;            // left child, always adjacent
				continue;
			}

			const first = this.offset[node];
			for (let k = 0; k < cnt; k++) {
				const t = this.triOrder[first + k];
				const a = ix[t * 3] * 3, bb = ix[t * 3 + 1] * 3, cc = ix[t * 3 + 2] * 3;
				const hit = rayTriangle(
					ox, oy, oz, dx, dy, dz,
					p[a], p[a + 1], p[a + 2],
					p[bb], p[bb + 1], p[bb + 2],
					p[cc], p[cc + 1], p[cc + 2],
				);
				if (hit > 0 && hit < best) { best = hit; bestTri = t; }
			}
		}

		if (bestTri === -1) return -1;
		if (out) {
			out.triangle = bestTri;
			out.distance = best;
			out.x = ox + dx * best;
			out.y = oy + dy * best;
			out.z = oz + dz * best;
		}
		return best;
	}
}

/** Allocate the result object the query methods write into. */
export function makeQueryResult() {
	return {
		x: 0, y: 0, z: 0,
		nx: 0, ny: 0, nz: 0,
		distance: 0,
		signedDistance: 0,
		triangle: -1,
		feature: -1,
	};
}
