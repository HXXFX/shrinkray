/**
 * Mesh relaxation — the "tension" half of every solver here.
 *
 * Projection alone is not a shrinkwrap. Pull each cage vertex to its nearest
 * point on the target and the sheet sinks into every crevice, which is the
 * failure McNeel describe for Rhino's ShrinkWrap when gaps confuse it and it
 * "shrinks all the way to the core". What makes a wrap look like a wrap is the
 * membrane resisting: it spans the gap instead of diving into it.
 *
 * That resistance is Laplacian relaxation, and the balance between it and the
 * projection is what the Spanning control actually adjusts.
 *
 * Entry point for changing how taut the wrap looks: laplacianStep's weighting,
 * or the tension curve in vacuum.js.
 */

import { makeQueryResult } from '../geom/bvh.js';

/**
 * One uniform-weight Laplacian step: move every vertex a fraction of the way to
 * the average of its one-ring neighbours.
 *
 * Uniform weights rather than cotangent weights on purpose. Cotangent weights
 * respect the shape better and are the right choice for fairing a fixed mesh,
 * but they go unstable on the badly-shaped triangles that appear mid-solve as
 * the cage collapses, and "unstable" here means vertices flying off to
 * infinity. Uniform weights are unconditionally stable for weight <= 1.
 *
 * THAT BOUND IS ENFORCED HERE, and it is not theoretical. The weight is an
 * interpolation factor towards the neighbour centroid: at 1 the vertex lands
 * exactly on it, and above 1 it overshoots PAST it — the step inverts and every
 * pass amplifies the previous one. vacuum.js used to hand in up to 1.55 (its
 * anneal multiplies the tension by 1.6 on the first pass, so any tension above
 * 0.625 diverged). On a convex model the projection constraint kept dragging
 * the vertices back and hid it; on a torus the wrap exploded to 41x the model's
 * surface area and 32x its volume.
 *
 * Clamping is the right response rather than throwing: this runs per pass in a
 * worker, and a wrap that is slightly less taut than asked for beats no wrap.
 *
 * @param {Float32Array} positions mutated in place
 * @param {{offsets:Uint32Array, neighbours:Uint32Array}} adjacency
 * @param {number} weight 0 = no change, 1 = move fully onto the average.
 *   Clamped to MAX_RELAX_WEIGHT; passing more is a caller bug, not a stronger
 *   effect.
 * @param {Float32Array} scratch same length as positions, reused between calls
 * @param {Float32Array} [freedom] per-vertex multiplier on `weight`, one entry
 *   per vertex. This is how the vacuum solver anchors the parts of the sheet
 *   that are already resting on the model — see the note on its use there.
 */
export const MAX_RELAX_WEIGHT = 0.9;

export function laplacianStep(positions, adjacency, weight, scratch, freedom = null) {
	if (weight <= 0) return;
	// freedom[] is always <= 1, so clamping the base weight bounds the product.
	weight = Math.min(weight, MAX_RELAX_WEIGHT);
	const { offsets, neighbours } = adjacency;
	const vertexCount = positions.length / 3;

	// Read from `positions`, write to `scratch`, then copy back. Doing it in
	// place would make the result depend on vertex ordering — early vertices
	// would relax against already-relaxed neighbours and late ones would not,
	// which shows up as a directional bias across the wrap.
	for (let v = 0; v < vertexCount; v++) {
		const start = offsets[v], end = offsets[v + 1];
		const n = end - start;
		if (n === 0) {
			scratch[v * 3] = positions[v * 3];
			scratch[v * 3 + 1] = positions[v * 3 + 1];
			scratch[v * 3 + 2] = positions[v * 3 + 2];
			continue;
		}
		let sx = 0, sy = 0, sz = 0;
		for (let s = start; s < end; s++) {
			const u = neighbours[s] * 3;
			sx += positions[u]; sy += positions[u + 1]; sz += positions[u + 2];
		}
		sx /= n; sy /= n; sz /= n;
		const w = freedom ? weight * freedom[v] : weight;
		scratch[v * 3] = positions[v * 3] + (sx - positions[v * 3]) * w;
		scratch[v * 3 + 1] = positions[v * 3 + 1] + (sy - positions[v * 3 + 1]) * w;
		scratch[v * 3 + 2] = positions[v * 3 + 2] + (sz - positions[v * 3 + 2]) * w;
	}

	positions.set(scratch);
}

/**
 * Taubin lambda/mu smoothing: a positive Laplacian pass followed by a slightly
 * larger negative one.
 *
 * Plain Laplacian smoothing shrinks a closed surface a little on every pass, so
 * running it enough times to look smooth also visibly deflates the wrap. The
 * negative pass pushes back out at the low frequencies while leaving the high
 * frequencies smoothed, so the volume survives. Used for the final polish,
 * where shrinkage would otherwise read as the wrap pulling away from the model.
 *
 * Standard values: lambda 0.5, mu -0.53.
 */
export function taubinSmooth(positions, adjacency, iterations, lambda = 0.5, mu = -0.53, scratch = null, freedom = null) {
	const buffer = scratch ?? new Float32Array(positions.length);
	for (let i = 0; i < iterations; i++) {
		laplacianStep(positions, adjacency, lambda, buffer, freedom);
		// The negative pass must carry the SAME freedom weighting as the positive
		// one. Weighting only one of them breaks the cancellation Taubin relies
		// on, and the "volume preserving" smoothing starts inflating instead.
		laplacianStep(positions, adjacency, mu, buffer, freedom);
	}
}

/*
 * ===================================================================
 * TANGENTIAL RELAXATION WAS TRIED HERE AND MADE THINGS WORSE.
 * ===================================================================
 *
 * The wrap pleats in compressed regions: a cage shrinking onto a model has to
 * cover LESS AREA wherever the model is concave or narrower than the cage, and
 * every vertex in this solver only ever moves inward. Nothing slides a vertex
 * ACROSS the surface, so the surplus has nowhere to go and the sheet folds, the
 * way gift wrap does on anything that is not a ball.
 *
 * The textbook answer is tangential relaxation: displace each vertex towards
 * its one-ring centroid, project that displacement onto the tangent plane so it
 * redistributes without deflating, repeat. It was implemented and measured
 * across three variants and three weights on the shipped sample. Folded-edge
 * percentage, against the baseline:
 *
 *              baseline   relax seated   relax in-flight   relax all
 *   Dip Shell     1.07        1.42–1.70      1.09–1.11      1.38–1.57
 *   Food Wrap     6.85        8.80–11.68     6.92–7.07      8.89–10.68
 *   Shrink Ch.    9.02       ~12             9.02–9.13      9.74–11.42
 *
 * Nothing improved. The in-flight column is flat because the cage starts
 * evenly spaced, so there is nothing to redistribute until contact creates the
 * problem. Two other failure modes turned up on the way, both worth knowing:
 *
 *   - Passing STALE normals (captured before the projection step moved every
 *     vertex) leaves a normal component in the displacement, which turns this
 *     into an undamped Laplacian. The tightest preset ran away to 36x the
 *     model's volume.
 *   - Even with fresh normals, the tangent plane is flat and the surface is
 *     not, so a curvature residual survives the projection and always points
 *     the same way. Over sixty passes it inflates the wrap — 35x volume.
 *     Re-projecting onto the target each pass cures the inflation and shreds
 *     the mesh instead (17-18% folded), because adjacent vertices snap to
 *     opposite sides of thin features.
 *
 * WHY IT CANNOT WORK, which is the part worth keeping: moving vertices around
 * does not remove area. Laplacian-toward-centroid equalises POSITIONS, and on
 * an already-folded mesh the centroid sits inside the fold, so the displacement
 * points along the pleat rather than out of it. The pleating is a vertex-BUDGET
 * problem, not a vertex-PLACEMENT problem.
 *
 * THE DIAGNOSIS IS CONFIRMED, BY A SOLVER THAT ALREADY EXISTS HERE. Volumetric
 * has no fixed vertex budget — it builds a distance field and extracts a fresh
 * surface, so its vertex count follows the geometry. On the identical model at
 * the identical presets:
 *
 *              Vacuum                    Volumetric
 *   preset     tris     fold%   ms       tris      fold%   ms
 *   Dip Shell   81920    1.07   1954     254032     0.08   24692
 *   Food Wrap   81920    6.85   4522     259864     0.00   12992
 *   Shrink Ch.  81920    9.02   4127     259720     0.00    9699
 *   Air Cush.   81920    4.12   5393     378732     0.00   26509
 *
 * Zero folds, every time. That is the vertex-budget explanation demonstrated
 * rather than argued — and it costs 3x the triangles and 3-6x the time.
 *
 * WHAT DID WORK, AND IT IS NOT THIS FILE: collapsing edges during the solve.
 * See the note at the collapse step in vacuum.js. The distinction is the whole
 * lesson — relaxation MOVES vertices, and moving vertices cannot remove area.
 * Collapsing REMOVES them, which is the operation the sheet actually needed.
 * Folds fell by up to 74%, degenerate edges went from 14,810 to 112, and the
 * solve got FASTER because every later pass has fewer vertices to carry.
 *
 * An earlier draft of this note argued that remeshing was a doubtful fix
 * because it would cost Vacuum its topology preservation. That reasoning was
 * wrong twice over: a plain collapse is far lighter than the adaptive remesher
 * being imagined, and 12% degenerate edges is a worse defect than the property
 * being protected.
 *
 * Worth knowing about the DCC references: Rhino and Houdini both take the
 * volumetric route, which sidesteps this entirely. Blender's Shrinkwrap has
 * exactly our problem, and its answer is to remesh the cage BEFORE wrapping —
 * a manual pre-step, not adaptive during the solve.
 *
 * Evidence: tests/relax-sweep.mjs for the failed attempt, tests/budget-check.mjs
 * for the Vacuum-versus-Volumetric comparison. Re-run both before trying again.
 */

/**
 * Non-penetration constraint: push any vertex that has ended up inside the
 * target (or closer to it than `offset`) back out onto the offset surface.
 *
 * THIS IS NOT OPTIONAL. Blender's own documentation for the remesh-then-
 * shrinkwrap-then-smooth workflow warns that the smoothing pass applied after
 * the shrinkwrap will push the wrap through the surface underneath, and tells
 * you to go easy on the strength to avoid it. Rather than asking the user to
 * tiptoe around a known failure, every relaxation pass in this app is followed
 * by this projection, so smoothing strength can be turned up freely and the
 * wrap still cannot end up inside the model.
 *
 * @param {Float32Array} positions mutated in place
 * @param {import('../geom/bvh.js').BVH} bvh over the target
 * @param {number} offset minimum standoff to maintain from the target surface
 * @returns {number} how many vertices had to be pushed back
 */
export function enforceOutside(positions, bvh, offset, query = makeQueryResult()) {
	let corrected = 0;
	for (let i = 0; i < positions.length; i += 3) {
		bvh.signedDistance(positions[i], positions[i + 1], positions[i + 2], query);
		if (query.triangle === -1) continue;
		if (query.signedDistance >= offset) continue;

		// Rebuild the position from the surface point outwards rather than
		// nudging the existing one: a vertex that has tunnelled deep inside has
		// no useful direction of its own left, and nudging it would leave it
		// inside for several more iterations.
		positions[i] = query.x + query.nx * offset;
		positions[i + 1] = query.y + query.ny * offset;
		positions[i + 2] = query.z + query.nz * offset;
		corrected++;
	}
	return corrected;
}
