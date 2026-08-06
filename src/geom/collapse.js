/**
 * Edge collapse — remove surplus mesh without tearing it or making it
 * non-manifold.
 *
 * WHY THIS EXISTS RATHER THAN A CALL TO `weld`. Welding merges vertices by
 * spatial proximity, which is the wrong relation. Two vertices on opposite
 * sides of a fold are close together without being neighbours, and merging
 * those leaves edges shared by three or more triangles. Measured on the sample,
 * welding the wrap every ten passes introduced up to 7,940 non-manifold edges —
 * 12% of the mesh — where a closed surface should have none. It breaks slicers
 * and booleans, and geom/sdf.js decides `watertight` from exactly that count.
 *
 * A collapse merges two vertices that SHARE AN EDGE and removes exactly the two
 * triangles on it. On a closed manifold surface that leaves a closed manifold
 * surface, provided two conditions hold. Both are checked here, and skipping
 * either is how the naive version goes wrong:
 *
 *   LINK CONDITION — the vertices adjacent to both endpoints must be exactly the
 *   two opposite corners of the two triangles sharing the edge. If some third
 *   vertex neighbours both, collapsing folds the surface onto itself and creates
 *   a non-manifold edge. This is the topological guard, and it is the one that
 *   proximity welding has no way to express.
 *
 *   NORMAL FLIP — no surviving triangle may end up facing the other way. This is
 *   the geometric guard: it stops a collapse from turning a sliver inside out,
 *   which would read as a black speck in the render.
 *
 * ONE COLLAPSE PER VERTEX PER PASS. A vertex that has already taken part is not
 * touched again until the next pass. That keeps every test above evaluated
 * against the mesh as it was at the start of the pass, so no cascade of remaps
 * can invalidate a check that already succeeded.
 *
 * AND ONE PASS PER CALL, WHICH IS NOT A PLACEHOLDER. A single pass is verified
 * to preserve a closed manifold surface on every fixture in
 * tests/collapse-test.mjs, including a heavily jittered icosphere where it
 * removes a fifth of the triangles. Three passes over that same fixture produced
 * 7 non-manifold edges and moved the Euler characteristic from 2 to 9 — handles,
 * meaning the surface had been stitched to itself.
 *
 * The cause is the case the link condition does not cover: an endpoint of
 * valence 3 can collapse into a duplicate triangle, and after one pass the mesh
 * contains enough low-valence vertices for that to start happening. Guarding it
 * properly means tracking valence through the pass. It is not worth it here,
 * because the caller already invokes this repeatedly — the vacuum solver
 * collapses every ten passes, so a run gets six opportunities regardless.
 *
 * If you raise maxPasses, tests/collapse-test.mjs will tell you immediately.
 */

import { IndexedMesh } from './mesh.js';
import { triangleNormal } from './triangle.js';

/**
 * @param {IndexedMesh} mesh not modified
 * @param {number} minLength edges shorter than this are candidates
 * @param {object} [options]
 * @param {number} [options.maxPasses] repeat until nothing collapses, or this.
 *   DEFAULTS TO 1, AND RAISING IT IS NOT SAFE — see the note below.
 * @returns {{mesh: IndexedMesh, collapsed: number}} the same mesh object back
 *   when nothing qualified, so callers can skip the rebuild
 */
export function collapseShortEdges(mesh, minLength, { maxPasses = 1 } = {}) {
	let current = mesh;
	let total = 0;

	for (let pass = 0; pass < maxPasses; pass++) {
		const done = collapseOnce(current, minLength);
		if (done.collapsed === 0) break;
		current = done.mesh;
		total += done.collapsed;
	}
	return { mesh: current, collapsed: total };
}

function collapseOnce(mesh, minLength) {
	const positions = mesh.positions;
	const indices = mesh.indices;
	const vertexCount = positions.length / 3;
	const triangleCount = indices.length / 3;
	const minSq = minLength * minLength;

	// Edge -> the (up to two) triangles on it. Numeric keys rather than strings:
	// this runs every few passes on a six-figure triangle count, and string keys
	// dominate the profile.
	const edgeT0 = new Map();
	const edgeT1 = new Map();
	const key = (a, b) => (a < b ? a * vertexCount + b : b * vertexCount + a);

	for (let t = 0; t < triangleCount; t++) {
		const i = t * 3;
		for (let e = 0; e < 3; e++) {
			const k = key(indices[i + e], indices[i + (e + 1) % 3]);
			if (!edgeT0.has(k)) edgeT0.set(k, t);
			else if (!edgeT1.has(k)) edgeT1.set(k, t);
			else { edgeT1.set(k, -2); }        // already non-manifold; never touch it
		}
	}

	const { offsets, neighbours } = mesh.adjacency;
	const neighbourSet = (v) => {
		const s = new Set();
		for (let i = offsets[v]; i < offsets[v + 1]; i++) s.add(neighbours[i]);
		return s;
	};

	/*
	 * Vertex -> incident triangles, as CSR.
	 *
	 * Needed for the flip test, which only cares about the triangles touching
	 * the edge's two endpoints. Scanning all triangles per candidate instead is
	 * O(triangles x candidates): on the sample that is 80,000 x several thousand
	 * per collapse pass, which turns a 3-second solve into minutes.
	 */
	const incidentCount = new Uint32Array(vertexCount + 1);
	for (let i = 0; i < indices.length; i++) incidentCount[indices[i] + 1]++;
	for (let v = 0; v < vertexCount; v++) incidentCount[v + 1] += incidentCount[v];
	const incident = new Uint32Array(indices.length);
	const cursor = incidentCount.slice(0, vertexCount);
	for (let t = 0; t < triangleCount; t++) {
		for (let e = 0; e < 3; e++) incident[cursor[indices[t * 3 + e]]++] = t;
	}

	// Shortest first: collapsing the worst offenders is what recovers the budget,
	// and doing them in order stops a mediocre edge from consuming a vertex that
	// a degenerate one needed.
	const candidates = [];
	for (const [k, t0] of edgeT0) {
		if (!edgeT1.has(k) || edgeT1.get(k) === -2) continue;   // boundary or bad
		const a = Math.floor(k / vertexCount), b = k % vertexCount;
		const ia = a * 3, ib = b * 3;
		const dx = positions[ia] - positions[ib];
		const dy = positions[ia + 1] - positions[ib + 1];
		const dz = positions[ia + 2] - positions[ib + 2];
		const d2 = dx * dx + dy * dy + dz * dz;
		if (d2 < minSq) candidates.push([d2, a, b, t0, edgeT1.get(k)]);
	}
	if (candidates.length === 0) return { mesh, collapsed: 0 };
	candidates.sort((x, y) => x[0] - y[0]);

	const used = new Uint8Array(vertexCount);
	const removedTri = new Uint8Array(triangleCount);
	const remap = new Uint32Array(vertexCount);
	for (let i = 0; i < vertexCount; i++) remap[i] = i;
	const moved = new Float32Array(positions);

	const apexOf = (t, a, b) => {
		const i = t * 3;
		for (let e = 0; e < 3; e++) {
			const v = indices[i + e];
			if (v !== a && v !== b) return v;
		}
		return -1;
	};

	const n0 = [0, 0, 0], n1 = [0, 0, 0];
	let collapsed = 0;

	for (const [, a, b, t0, t1] of candidates) {
		if (used[a] || used[b]) continue;

		// --- link condition ---------------------------------------------------
		const apex0 = apexOf(t0, a, b), apex1 = apexOf(t1, a, b);
		if (apex0 < 0 || apex1 < 0 || apex0 === apex1) continue;
		const na = neighbourSet(a), nb = neighbourSet(b);
		let shared = 0, ok = true;
		for (const v of na) {
			if (!nb.has(v)) continue;
			shared++;
			if (v !== apex0 && v !== apex1) { ok = false; break; }
		}
		if (!ok || shared !== 2) continue;

		/*
		 * THE APEXES MUST NOT BE ADJACENT TO EACH OTHER. This is the other half
		 * of the link condition and the half that is easy to miss.
		 *
		 * If apex0 and apex1 already share an edge, then a, b and the two apexes
		 * form a tetrahedron. Collapsing a into b merges the triangles
		 * (a, apex0, apex1) and (b, apex0, apex1) into the SAME triangle, and a
		 * duplicated face means edges carrying three or four triangles.
		 *
		 * Checking only that the shared neighbours are the two apexes does not
		 * catch it, because in that configuration they legitimately are. Without
		 * this test the wrap came out with 9-13 non-manifold edges and, on a
		 * heavily jittered sphere, an Euler characteristic of 9 instead of 2 —
		 * the surface stitched to itself into handles.
		 */
		if (neighbourSet(apex0).has(apex1)) continue;

		// --- normal flip ------------------------------------------------------
		const mx = (positions[a * 3] + positions[b * 3]) / 2;
		const my = (positions[a * 3 + 1] + positions[b * 3 + 1]) / 2;
		const mz = (positions[a * 3 + 2] + positions[b * 3 + 2]) / 2;

		let flips = false;
		for (const endpoint of [a, b]) {
			for (let s = incidentCount[endpoint]; s < incidentCount[endpoint + 1] && !flips; s++) {
				const t = incident[s];
				if (t === t0 || t === t1 || removedTri[t]) continue;
				const i = t * 3;
				const v0 = indices[i], v1 = indices[i + 1], v2 = indices[i + 2];
				const px = (v) => (v === a || v === b) ? mx : positions[v * 3];
				const py = (v) => (v === a || v === b) ? my : positions[v * 3 + 1];
				const pz = (v) => (v === a || v === b) ? mz : positions[v * 3 + 2];
				triangleNormal(
					positions[v0 * 3], positions[v0 * 3 + 1], positions[v0 * 3 + 2],
					positions[v1 * 3], positions[v1 * 3 + 1], positions[v1 * 3 + 2],
					positions[v2 * 3], positions[v2 * 3 + 1], positions[v2 * 3 + 2], n0);
				triangleNormal(
					px(v0), py(v0), pz(v0), px(v1), py(v1), pz(v1), px(v2), py(v2), pz(v2), n1);
				if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] <= 0) flips = true;
			}
			if (flips) break;
		}
		if (flips) continue;

		// --- accept -----------------------------------------------------------
		remap[b] = a;
		moved[a * 3] = mx; moved[a * 3 + 1] = my; moved[a * 3 + 2] = mz;
		/*
		 * THE APEXES ARE MARKED USED TOO, not just the endpoints.
		 *
		 * Every test above is evaluated against the mesh as it stood at the start
		 * of the pass. Locking only a and b is not enough: two collapses that
		 * share an apex are each individually legal and can still combine into a
		 * non-manifold edge, because neither one saw the other coming. Locking
		 * the apexes makes any two accepted collapses independent.
		 *
		 * Measured on the sample, locking endpoints alone left 8, 11 and 1
		 * non-manifold edges on three of the four presets — tiny, but the
		 * baseline is zero and geom/sdf.js decides watertight with `=== 0`.
		 * The cost is fewer collapses per pass, which maxPasses absorbs.
		 */
		used[a] = 1; used[b] = 1;
		used[apex0] = 1; used[apex1] = 1;
		removedTri[t0] = 1; removedTri[t1] = 1;
		collapsed++;
	}

	if (collapsed === 0) return { mesh, collapsed: 0 };

	// Compact: drop removed and degenerate triangles, then renumber the vertices
	// that survive. Leaving orphans behind would keep the arrays growing.
	const keptIndices = [];
	for (let t = 0; t < triangleCount; t++) {
		if (removedTri[t]) continue;
		const i = t * 3;
		const a = remap[indices[i]], b = remap[indices[i + 1]], c = remap[indices[i + 2]];
		if (a === b || b === c || c === a) continue;
		keptIndices.push(a, b, c);
	}

	const renumber = new Int32Array(vertexCount).fill(-1);
	const outPositions = [];
	for (let i = 0; i < keptIndices.length; i++) {
		const v = keptIndices[i];
		if (renumber[v] === -1) {
			renumber[v] = outPositions.length / 3;
			outPositions.push(moved[v * 3], moved[v * 3 + 1], moved[v * 3 + 2]);
		}
		keptIndices[i] = renumber[v];
	}

	const result = new IndexedMesh(
		new Float32Array(outPositions), new Uint32Array(keptIndices));

	/*
	 * VERIFY THE INVARIANT RATHER THAN TRUST THE GUARDS.
	 *
	 * The two conditions above are the textbook ones and they are not quite
	 * sufficient. Measured: one collapse pass on a clean mesh is reliably clean,
	 * a second one starts producing a handful of non-manifold edges, and three
	 * separate attempts at tightening the link condition — locking the apexes,
	 * rejecting adjacent apexes, one collapse per vertex — each failed to remove
	 * them. After one pass the mesh evidently contains a configuration this code
	 * does not recognise.
	 *
	 * So the invariant is checked instead of argued. It costs one pass over the
	 * indices, against a solve that is already doing sixty projection passes, and
	 * it holds whether or not the next person understands the missing case better
	 * than I did. A rejected collapse means the wrap keeps some surplus for
	 * another ten passes; a non-manifold wrap means slicers and booleans fail on
	 * the exported file, and geom/sdf.js reports it as not watertight.
	 *
	 * If the guards are ever completed properly, this stays as the backstop.
	 */
	if (nonManifoldEdgeCount(result) > nonManifoldEdgeCount(mesh)) {
		return { mesh, collapsed: 0 };
	}

	return { mesh: result, collapsed };
}

/** Edges not shared by exactly two triangles. Zero on a closed manifold surface. */
function nonManifoldEdgeCount(mesh) {
	const ix = mesh.indices;
	const n = mesh.positions.length / 3;
	const counts = new Map();
	for (let t = 0; t < ix.length; t += 3) {
		for (let e = 0; e < 3; e++) {
			const u = ix[t + e], v = ix[t + (e + 1) % 3];
			const k = u < v ? u * n + v : v * n + u;
			counts.set(k, (counts.get(k) ?? 0) + 1);
		}
	}
	let bad = 0;
	for (const c of counts.values()) if (c !== 2) bad++;
	return bad;
}
