/**
 * Vacuum — projection with a tension term, iterated to equilibrium.
 *
 * This is the solver that produces the look in the reference images: a sheet
 * sucked down onto the model, tight where the model supports it and spanning
 * flat across the gaps where it does not. Neither of the DCC references does
 * exactly this in one node — it is Blender's Shrinkwrap-then-Smooth modifier
 * stack collapsed into a single loop, with the non-penetration constraint that
 * stack needs in order to be safe (see relax.js).
 *
 * The physical picture is worth keeping in mind while reading it, because every
 * term maps onto something real:
 *
 *   contraction  = atmospheric pressure pushing the sheet inwards
 *   tension      = the sheet resisting being stretched into every crevice
 *   constraint   = the model, which the sheet cannot pass through
 *
 * Vacuum forming is what happens when the first overcomes the second until the
 * third stops it. Spanning sets how much of the second there is: turn it up and
 * the sheet stays stiff and skips over hollows, turn it down and it goes slack
 * and sinks into them.
 *
 * Entry point for changing how the wrap looks: SPANNING_TENSION_FLOOR and the
 * anneal schedule in the main loop.
 */

import { makeQueryResult } from '../geom/bvh.js';
import { collapseShortEdges } from '../geom/collapse.js';
import { laplacianStep, enforceOutside, taubinSmooth } from './relax.js';

/**
 * At Spanning 0 the tension is scaled to this fraction of its nominal value
 * rather than to zero. Zero tension is not "maximally tight", it is "no
 * membrane at all" — the sheet stops being a sheet and every vertex dives
 * independently, which is just the Conform solver with extra steps and a
 * tangled result.
 *
 * THIS WAS 0.08 AND IT WAS TOO LOW. At the tightest preset it left a tension
 * of 0.029, and the sheet visibly crumpled: measured on the sample model, 8% of
 * all edges were folded past 120 degrees against their neighbour — creases and
 * spikes rather than a wrap. Raising the floor to 0.4 takes that to 2.5% and,
 * importantly, costs nothing: mean standoff stayed at 0.05% of model size and
 * the bounding box still reached 0.999 of the model's, so the wrap is no looser
 * for being smoother.
 *
 * If you lower this again, measure the fold percentage, not the look.
 */
const SPANNING_TENSION_FLOOR = 0.4;

/**
 * Largest fraction of the model's size a vertex may travel in one iteration.
 * Without a cap, a vertex starting far out takes one enormous step, overshoots
 * through a thin part of the model, and is then pushed back out on the wrong
 * side — which reads as a spike or an inside-out patch in the wrap.
 */
const MAX_STEP_FRACTION = 0.04;

/** Stop early once the largest vertex movement falls below this fraction. */
const CONVERGENCE_FRACTION = 1e-4;

/**
 * How much relaxation still reaches a vertex that is already resting on the
 * model, as a fraction of what a free vertex gets.
 *
 * THIS IS THE FIX FOR THE SHEET SLIDING OFF PROTRUSIONS, and it is worth
 * understanding before touching it. With uniform relaxation, a vertex seated on
 * the tip of a spike gets dragged inwards towards its neighbours, which are
 * further down the sides. It is then inside the model, so the constraint snaps
 * it to the nearest surface — which is the *side* of the spike, not the tip.
 * Repeat that for a few dozen passes and the whole sheet walks down off every
 * protrusion. Measured on the sample model, the finished wrap's bounding box
 * came out at 50% of the model's along X: the wrap had abandoned both arms.
 *
 * Physically the cause is that Laplacian relaxation has no memory of the
 * sheet's size, so it contracts forever. A real membrane does not, because it
 * is resting on the thing it has landed on. Anchoring seated vertices restores
 * that. Not to zero, though — a little residual keeps vertices redistributing
 * over the surface instead of freezing into slivers wherever they first landed.
 */
const ANCHOR_RESIDUAL = 0.12;

/**
 * A vertex within this fraction of the model diameter of the surface counts as
 * seated. Needs to be comfortably larger than the numerical noise in the
 * distance query and comfortably smaller than any feature worth wrapping.
 */
const CONTACT_FRACTION = 1e-3;

/**
 * How often to collapse the sheet's surplus, in passes. See the long note at
 * the call site for what it fixes and the measurements behind it.
 *
 * Every 10 is not fine-tuned — 6 and 15 were not measurably different on the
 * sample. What matters is that it happens repeatedly DURING the solve rather
 * than once at the end: a collapse only helps if the freed vertices then get
 * another chance to conform.
 */
const COLLAPSE_EVERY = 10;

/**
 * Vertices closer together than this fraction of MODEL SIZE are merged.
 *
 * A fraction of model size rather than of edge length, so it means the same
 * thing on a bolt and on a building. Swept on the sample: 0.1% barely helps,
 * 0.4% halves the fold percentage again but takes a third of the triangles with
 * it. 0.2% is where the quality is bought without visibly thinning the mesh.
 */
const COLLAPSE_TOLERANCE = 0.002;

/**
 * @param {import('../geom/mesh.js').IndexedMesh} cage mutated in place
 * @param {import('../geom/mesh.js').IndexedMesh} target
 * @param {import('../geom/bvh.js').BVH} bvh over the target
 * @param {object} options see src/config/settings.js
 * @param {(fraction:number, label:string)=>void} onProgress
 * @returns {{iterationsRun:number, converged:boolean, corrections:number}}
 */
export function vacuum(cage, target, bvh, options, onProgress = () => {}) {
	const {
		spanning = 0.6,
		tension = 0.5,
		iterations = 60,
		offset = 0,
		postSmooth = 2,
		collapseEvery = COLLAPSE_EVERY,
	} = options;

	// `let`, not `const`: collapsing edges partway through replaces all four.
	let positions = cage.positions;
	let vertexCount = cage.vertexCount;
	let adjacency = cage.adjacency;
	let scratch = new Float32Array(positions.length);
	const query = makeQueryResult();

	const modelSize = target.bounds.radius * 2;
	const maxStep = modelSize * MAX_STEP_FRACTION;
	const convergenceEpsilon = modelSize * CONVERGENCE_FRACTION;
	const contactEpsilon = modelSize * CONTACT_FRACTION;

	// Per-vertex relaxation multiplier, rebuilt every pass: 1 where the sheet is
	// spanning free space, ANCHOR_RESIDUAL where it is resting on the model.
	let freedom = new Float32Array(vertexCount).fill(1);

	/*
	 * Spanning RAISES the tension. This used to be inverted — it read
	 * `1 - spanning * (1 - FLOOR)`, on the reasoning that tension is what holds
	 * the sheet off the model, so removing it must tighten the wrap.
	 *
	 * That reasoning is wrong, and measurement killed it. Tension is what makes
	 * the sheet behave as a sheet, and a coherent sheet is what pulls itself
	 * down flat onto the model; a slack one tents between whatever points it
	 * touched first and traps air under them. Measured as enclosed volume
	 * against the model's own, on two fixtures, sweeping the old scale:
	 *
	 *     spanning   0.05    0.25    0.65    0.95
	 *     cross      1.000   1.001   1.039   1.091
	 *     sphere     1.124   1.138   1.160   1.167
	 *
	 * Monotonic, and backwards on both: the setting named "tightest" enclosed
	 * the MOST air. It is what made the loosest preset come out visibly tighter
	 * than the tightest one in the UI. (The presets were labelled Skin tight /
	 * Balanced / Loose / Seal holes at the time; they are now named after
	 * packaging — Dip Shell, Food Wrap, Shrink Chamber, Air Cushion — and each
	 * now carries its own hand-tuned values rather than a derived pair.)
	 */
	const baseTension = tension * (SPANNING_TENSION_FLOOR
		+ spanning * (1 - SPANNING_TENSION_FLOOR));

	let corrections = 0;
	let iterationsRun = 0;
	let converged = false;
	let lastMovement = 0;

	for (let iter = 0; iter < iterations; iter++) {
		iterationsRun = iter + 1;
		const t = iterations > 1 ? iter / (iterations - 1) : 1;

		// Anneal: start stiff, finish slack. A stiff sheet early on drapes over
		// the model's silhouette without threading into its details; slackening
		// it later lets the sheet settle into the detail it is already resting
		// on. Doing it the other way round produces a wrap that has dived into
		// every crevice and can no longer climb back out, because the constraint
		// only ever pushes outwards along the local normal.
		const iterationTension = baseTension * (1.6 - t);

		// Recomputed every iteration: the cage is deforming, and contracting
		// along the normals of the shape it had at the start would push parts of
		// a heavily-collapsed cage sideways into each other.
		const cageNormals = cage.vertexNormals;

		let maxMovement = 0;

		for (let v = 0; v < vertexCount; v++) {
			const i = v * 3;
			const px = positions[i], py = positions[i + 1], pz = positions[i + 2];

			bvh.signedDistance(px, py, pz, query);
			if (query.triangle === -1) continue;

			const clearance = query.signedDistance - offset;

			// Seated vertices are anchored against relaxation. Everything above
			// the contact band is free to be pulled around by its neighbours.
			freedom[v] = clearance <= contactEpsilon ? ANCHOR_RESIDUAL : 1;

			if (clearance <= 0) continue;   // already seated; the constraint owns it

			/*
			 * Direction of travel blends the two ways of thinking about the
			 * pull. Along the cage's own inward normal, the sheet moves as a
			 * sheet — which is what real vacuum forming does, since the pressure
			 * acts normal to the film. Straight at the nearest surface point,
			 * each vertex homes in independently.
			 *
			 * SLACKNESS drives the blend, not spanning. Nearest-point homing
			 * sounds like the tighter of the two and is not: a vertex above a
			 * gap between two features takes the shortest route to whichever one
			 * is nearer, lands on its flank, and anchors there — so the sheet
			 * pitches a tent over the gap instead of sinking into it. Pure
			 * normal travel plus a taut membrane is the tight end.
			 */
			const homing = 1 - spanning;
			let dx = -cageNormals[i], dy = -cageNormals[i + 1], dz = -cageNormals[i + 2];
			if (homing > 0) {
				const tx = query.x - px, ty = query.y - py, tz = query.z - pz;
				const tl = Math.hypot(tx, ty, tz) || 1;
				dx += (tx / tl - dx) * homing;
				dy += (ty / tl - dy) * homing;
				dz += (tz / tl - dz) * homing;
				const dl = Math.hypot(dx, dy, dz) || 1;
				dx /= dl; dy /= dl; dz /= dl;
			}

			const step = Math.min(clearance, maxStep);
			positions[i] = px + dx * step;
			positions[i + 1] = py + dy * step;
			positions[i + 2] = pz + dz * step;
			if (step > maxMovement) maxMovement = step;
		}

		laplacianStep(positions, adjacency, iterationTension, scratch, freedom);
		corrections += enforceOutside(positions, bvh, offset, query);
		cage.invalidate();

		/*
		 * Collapse the surplus, every COLLAPSE_EVERY passes.
		 *
		 * This is the operation the sheet was missing. Wherever the model is
		 * concave or narrower than the cage, the wrap has to cover LESS AREA than
		 * it started with, and a fixed vertex count cannot do that — so it
		 * buckles into pleats instead, and vertices pile up into edges of
		 * effectively zero length. Merging those removes the surplus outright,
		 * which is the one thing sliding vertices around can never do. (That was
		 * tried first and failed; see the long note in relax.js.)
		 *
		 * IT MAKES THE SOLVE FASTER, NOT SLOWER, which is the opposite of what a
		 * remeshing step usually costs. Every pass after a collapse has fewer
		 * vertices to move, and that saving outweighs the weld. Measured on the
		 * sample, against the same solve without it:
		 *
		 *   preset          fold%        degenerate%     time
		 *   Dip Shell       1.08 -> 0.94  0.13 -> 0.00   2319 -> 2187 ms
		 *   Food Wrap       6.85 -> 3.02  1.91 -> 0.03   4886 -> 4328 ms
		 *   Shrink Chamber  9.14 -> 2.38  3.24 -> 0.06   4575 -> 3557 ms
		 *   Air Cushion     4.10 -> 2.38 12.18 -> 0.21   5453 -> 3149 ms
		 *
		 * and the wrap itself is unchanged — enclosed volume and mean standoff
		 * both hold to three decimals, so this is the same shape with a better
		 * mesh rather than a looser one.
		 *
		 * The tolerance is a fraction of MODEL SIZE, not of edge length, so it
		 * means the same thing at any scale. At 0.4% the folds fall further and
		 * a third of the mesh goes with them; 0.2% is the point where quality is
		 * bought without visibly thinning the result.
		 *
		 * IT MUST BE A REAL EDGE COLLAPSE, NOT A PROXIMITY WELD. That was tried
		 * first: welding merges whatever is close, and two vertices on opposite
		 * sides of a fold are close without being neighbours, so merging them
		 * leaves edges shared by three or more triangles. It introduced up to
		 * 7,940 non-manifold edges — 12% of the mesh — on a surface that should
		 * have none, which breaks slicers and booleans and makes geom/sdf.js
		 * report the wrap as not watertight. geom/collapse.js does it properly,
		 * with the link condition and a normal-flip test; tests/watertight-check
		 * .mjs is the guard that keeps it honest.
		 */
		if (collapseEvery > 0 && iter > 0 && iter % collapseEvery === 0
			&& iter < iterations - 1) {
			cage.invalidate();
			const { mesh: merged } = collapseShortEdges(cage, modelSize * COLLAPSE_TOLERANCE);
			// Guard: a collapse that removed almost everything means the tolerance
			// is wrong for this model. Keep the mesh we had rather than ship a
			// husk — no wrap is worse than a pleated one.
			if (merged !== cage && merged.triangleCount > cage.triangleCount * 0.25) {
				cage.replaceGeometry(merged.positions, merged.indices);
				positions = cage.positions;
				vertexCount = cage.vertexCount;
				adjacency = cage.adjacency;
				scratch = new Float32Array(positions.length);
				freedom = new Float32Array(vertexCount).fill(1);
			}
		}

		onProgress(iter / iterations, `Shrinking · pass ${iter + 1}/${iterations}`);

		lastMovement = maxMovement;
		if (maxMovement < convergenceEpsilon) {
			converged = true;
			break;
		}
	}

	if (postSmooth > 0) {
		onProgress(0.95, 'Smoothing');
		// Taubin rather than plain Laplacian for the finish: a straight
		// Laplacian pass here would deflate the wrap off the model it has just
		// been fitted to, which is the one thing a final polish must not do.
		for (let i = 0; i < postSmooth; i++) {
			taubinSmooth(positions, adjacency, 1, 0.5, -0.53, scratch, freedom);
			corrections += enforceOutside(positions, bvh, offset, query);
		}
		cage.invalidate();
	}

	onProgress(1, 'Done');
	return {
		iterationsRun,
		converged,
		corrections,
		// Reported as a fraction of model size so the caller can say something
		// useful about whether more passes would change anything. Note that the
		// tension anneal keeps changing the problem right up to the last pass, so
		// a run reaching the pass limit is normal and not a sign of a bad result
		// — this number is what actually tells you.
		lastMovementFraction: lastMovement / modelSize,
	};
}
