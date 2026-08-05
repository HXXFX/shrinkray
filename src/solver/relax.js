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
