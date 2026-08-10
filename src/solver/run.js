/**
 * Solver session — owns the loaded model and drives one shrink from start to
 * finish.
 *
 * Lives inside the Web Worker (see worker.js). Holding state here rather than
 * passing everything in per call is what lets the BVH be built once per model
 * instead of once per shrink; on a large mesh that build is the single most
 * expensive step, and rebuilding it every time the user nudged a slider would
 * make the whole app feel broken.
 *
 * Entry point for changing what happens when Shrink is pressed: shrink().
 */

import { IndexedMesh, weld, countNonManifoldEdges } from '../geom/mesh.js';
import { BVH, makeQueryResult } from '../geom/bvh.js';
import { buildCage } from '../geom/cage.js';
import { conform } from './conform.js';
import { vacuum } from './vacuum.js';
import { volumetric } from './volumetric.js';
import { METHOD_CONFORM, METHOD_VACUUM, METHOD_VOLUMETRIC } from '../config/settings.js';

export class SolverSession {
	constructor() {
		this.target = null;
		this.bvh = null;
		this.cage = null;
		this.cageKey = null;
	}

	/**
	 * Take a raw mesh, weld it, and build the acceleration structure.
	 * @returns {object} stats worth showing the user
	 */
	load(positions, indices, onProgress = () => {}) {
		onProgress(0.05, 'Reading mesh');
		const raw = new IndexedMesh(positions, indices);

		/*
		 * Tolerance is relative to the model so it means the same thing at any
		 * scale. 1e-5 of the diameter is far below any real modelling precision
		 * and well above float32 noise from an exporter.
		 *
		 * AND IT HAS TO STAY RELATIVE. This carried a `Math.max(…, 1e-9)` floor,
		 * which quietly stopped being a floor and started being the whole value
		 * once the model was small enough: on a 2e-9 mesh it was around 60% of
		 * the radius, and welding at that distance merged a 960-triangle knot
		 * down to 44 triangles before the solver ever saw it. The comment above
		 * had claimed scale independence the entire time.
		 *
		 * The only case a floor must handle is a radius of zero — every vertex at
		 * one point — where the tolerance would be zero and weld's 1/tolerance
		 * infinite.
		 */
		const rawBounds = raw.bounds;
		const tolerance = rawBounds.radius > 0 ? rawBounds.radius * 1e-5 : Number.EPSILON;

		onProgress(0.2, 'Welding vertices');
		this.target = weld(raw, tolerance);

		onProgress(0.5, 'Building acceleration structure');
		this.bvh = new BVH(this.target);

		this.cage = null;
		this.cageKey = null;

		onProgress(1, 'Ready');
		return {
			inputVertices: raw.vertexCount,
			inputTriangles: raw.triangleCount,
			vertices: this.target.vertexCount,
			triangles: this.target.triangleCount,
			merged: raw.vertexCount - this.target.vertexCount,
			bounds: this.target.bounds,
			bvhNodes: this.bvh.nodeCount,
			bvhDepth: this.bvh.maxDepth,
			// Decided once here rather than per solve. It governs whether
			// Volumetric can find an interior at all, and the right panel says so
			// up front instead of letting the user discover it from a bad result.
			watertight: countNonManifoldEdges(this.target) === 0,
		};
	}

	/**
	 * Build (or reuse) the wrap sheet for the given preset settings.
	 *
	 * Cached on the settings that affect it, because this is called every time
	 * the preview needs refreshing — including on settings changes that have
	 * nothing to do with the cage.
	 */
	buildCage(preset, resolution, padding) {
		if (!this.target) throw new Error('No model loaded');
		const key = `${preset}|${resolution}|${padding}`;
		if (this.cageKey === key && this.cage) {
			return { cage: this.cage, containment: this.lastContainment, cached: true };
		}

		const { cage, containment } = buildCage(preset, this.target, { resolution, padding });
		this.cage = cage;
		this.cageKey = key;
		this.lastContainment = containment;
		return { cage, containment, cached: false };
	}

	/**
	 * How well the finished wrap actually fits, measured rather than assumed.
	 *
	 * One signed-distance query per wrap vertex — roughly the cost of a single
	 * solver pass, for a number that says whether the result is any good. All
	 * three distances are returned as fractions of model diameter so they mean
	 * the same thing on a bolt and on a building.
	 *
	 * `penetration` is the one that matters most: it is how far the worst vertex
	 * ended up INSIDE the model. For the cage solvers it should be zero, because
	 * the non-penetration constraint enforces exactly that; anything else is a
	 * bug. For Volumetric a fraction of a voxel is normal and expected, since
	 * the surface is reconstructed from a sampled field rather than pushed
	 * around by a constraint.
	 */
	/**
	 * Penetration below this fraction of model diameter is reported as zero.
	 *
	 * The constraint places a corrected vertex exactly on the offset surface,
	 * and that position is then stored in a Float32Array — whose relative
	 * precision is about 1e-7. Re-measuring it therefore comes back a hair
	 * negative, every time, on a wrap that is geometrically perfect. Reporting
	 * that as "the wrap dips inside the model" dresses up storage rounding as a
	 * defect, which is worse than not measuring at all.
	 *
	 * An order of magnitude above float32 noise, and orders of magnitude below
	 * anything visible.
	 */
	static PENETRATION_EPSILON = 1e-6;

	measureFit(mesh, onProgress = () => {}) {
		const query = makeQueryResult();
		const diameter = this.target.bounds.radius * 2;
		const positions = mesh.positions;
		const count = mesh.vertexCount;

		let penetration = 0;
		let maxStandoff = 0;
		let total = 0;

		const reportEvery = Math.max(1, Math.floor(count / 50));
		for (let v = 0; v < count; v++) {
			const i = v * 3;
			this.bvh.signedDistance(positions[i], positions[i + 1], positions[i + 2], query);
			const d = query.signedDistance;
			if (d < 0 && -d > penetration) penetration = -d;
			if (d > maxStandoff) maxStandoff = d;
			total += d;
			if (v % reportEvery === 0) onProgress(v / count, 'Measuring fit');
		}

		const relative = penetration / diameter;
		return {
			penetration: relative < SolverSession.PENETRATION_EPSILON ? 0 : relative,
			// Kept unrounded so the raw figure is still available in the log if a
			// real penetration ever needs investigating.
			rawPenetration: relative,
			maxStandoff: maxStandoff / diameter,
			meanStandoff: total / count / diameter,
			nonManifoldEdges: countNonManifoldEdges(mesh),
		};
	}

	/**
	 * Run a shrink. Returns the wrap mesh and a stats block for the log.
	 *
	 * @param {object} options already converted to world units by
	 *   config/settings.js toSolverOptions — this function does no unit
	 *   conversion of its own and must not start doing any.
	 */
	shrink(options, onProgress = () => {}) {
		if (!this.target) throw new Error('No model loaded');
		const started = performance.now();

		if (options.method === METHOD_VOLUMETRIC) {
			const { mesh, info } = volumetric(
				this.target, options, (f, label) => onProgress(f * 0.92, label),
			);
			const fit = mesh.triangleCount > 0
				? this.measureFit(mesh, (f, label) => onProgress(0.92 + f * 0.08, label))
				: null;
			return {
				mesh,
				stats: {
					method: METHOD_VOLUMETRIC,
					milliseconds: performance.now() - started,
					triangles: mesh.triangleCount,
					vertices: mesh.vertexCount,
					inputTriangles: this.target.triangleCount,
					inputVertices: this.target.vertexCount,
					fit,
					...info,
				},
			};
		}

		onProgress(0.02, 'Building wrap sheet');
		const { cage, containment } = this.buildCage(
			options.cagePreset, options.cageResolution, options.cagePadding,
		);

		// The session's cached cage is the pristine one used for the preview.
		// Shrinking mutates positions in place, so the solver gets a copy —
		// otherwise the second run would start from the first run's result and
		// the same settings would give a different answer each time.
		const working = cage.clone();

		let solverStats = {};
		const report = (f, label) => onProgress(0.05 + f * 0.87, label);
		if (options.method === METHOD_CONFORM) {
			conform(working, this.target, this.bvh, options, report);
		} else {
			solverStats = vacuum(working, this.target, this.bvh, options, report);
		}

		const fit = this.measureFit(working, (f, label) => onProgress(0.92 + f * 0.08, label));

		return {
			mesh: working,
			stats: {
				method: options.method,
				milliseconds: performance.now() - started,
				triangles: working.triangleCount,
				vertices: working.vertexCount,
				inputTriangles: this.target.triangleCount,
				inputVertices: this.target.vertexCount,
				cagePreset: options.cagePreset,
				containmentIterations: containment.iterations,
				containmentGrowth: containment.grewBy,
				fit,
				...solverStats,
			},
		};
	}
}

export { METHOD_CONFORM, METHOD_VACUUM, METHOD_VOLUMETRIC };
