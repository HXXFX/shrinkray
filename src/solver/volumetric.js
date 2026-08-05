/**
 * Volumetric — the Rhino `ShrinkWrap` / Houdini VDB pipeline.
 *
 * Rhino 8's ShrinkWrap and the standard Houdini graph
 * (VDB from Polygons -> VDB Reshape SDF -> VDB Smooth SDF -> Convert VDB)
 * are the same idea: stop thinking about the mesh, build a distance field,
 * do the shape work as arithmetic on that field, and extract a new surface at
 * the end. The topology of the input stops mattering entirely, which is why
 * this is the only one of the three solvers that copes with a model made of
 * loose, intersecting, non-manifold parts.
 *
 * Gap bridging is a morphological close — dilate by r, then erode by r — and
 * the reason that is not a no-op is explained at length in geom/sdf.js. It is
 * the single most important thing in this file.
 *
 * Note on what this solver ignores: the cage. The user's chosen preset shape
 * plays no part in a volumetric wrap, because the result is derived from the
 * field rather than from a starting sheet. The UI says so rather than leaving
 * a control visible that quietly does nothing.
 */

import { buildSDF, offsetField, redistance, smoothField } from '../geom/sdf.js';
import { surfaceNets } from '../geom/surfacenets.js';
import { weld } from '../geom/mesh.js';
import { taubinSmooth } from './relax.js';

/**
 * @param {import('../geom/mesh.js').IndexedMesh} target
 * @param {object} options see src/config/settings.js
 * @param {(f:number,label:string)=>void} onProgress
 * @returns {{mesh:import('../geom/mesh.js').IndexedMesh, info:object}}
 */
export function volumetric(target, options, onProgress = () => {}) {
	const {
		voxelResolution = 128,
		gapBridging = 0,      // world units; how wide a gap the wrap spans
		fieldSmoothing = 2,   // curvature-flow passes on the field
		offset = 0,           // final standoff from the model surface
		postSmooth = 1,       // Taubin passes on the extracted mesh
		shellThickness = 0,   // used only when the input is not watertight
	} = options;

	const modelSize = target.bounds.radius * 2;

	onProgress(0, 'Building distance field');
	const { grid, watertight } = buildSDF(
		target,
		// Passed straight through: buildSDF works out the band and margin from
		// these via planShrinkGrid, which is the same function the panel's
		// readout uses — so what the user was shown is what gets allocated.
		{ resolution: voxelResolution, gapBridging, offset, shellThickness },
		(f, label) => onProgress(f * 0.45, label),
	);

	const info = {
		watertight,
		dims: grid.dims.slice(),
		spacing: grid.spacing,
		voxels: grid.length,
		gapBridgingVoxels: gapBridging / grid.spacing,
	};

	if (gapBridging > 0) {
		onProgress(0.5, 'Dilating');
		offsetField(grid, gapBridging);
		// MANDATORY. Without it the erode below exactly undoes the dilate and the
		// whole close operation is a very expensive no-op. See geom/sdf.js.
		redistance(grid);

		onProgress(0.6, 'Eroding');
		offsetField(grid, -gapBridging);
		// No redistance here on purpose. Adding a constant leaves the gradient
		// magnitude at 1, so the field is still a usable distance field and its
		// zero set is already the eroded solid — which is all that smoothing and
		// extraction need. Measured at 128 voxels this pass alone cost about a
		// second and changed nothing. Do not add it back "for symmetry".
	}

	if (fieldSmoothing > 0) {
		onProgress(0.68, 'Smoothing field');
		smoothField(grid, fieldSmoothing);
	}

	if (offset !== 0) {
		// The offset IS measured in world units, so it does need a true distance
		// field — and smoothing blurs magnitudes as well as position, leaving one
		// that has drifted. This is the one place the reconstruction is required.
		onProgress(0.74, 'Offsetting');
		if (fieldSmoothing > 0) redistance(grid);
		offsetField(grid, offset);
	}

	onProgress(0.76, 'Extracting surface');
	let mesh = surfaceNets(grid, (f, label) => onProgress(0.76 + f * 0.2, label));

	// Surface Nets emits one vertex per cell and references it from up to six
	// quads, so the output is already shared — but welding also drops the
	// degenerate triangles thrown by cells whose crossings all collapse onto one
	// point, which otherwise show up as black specks under a glossy material.
	mesh = weld(mesh, grid.spacing * 1e-3);

	if (postSmooth > 0 && mesh.triangleCount > 0) {
		onProgress(0.97, 'Relaxing mesh');
		// Taubin, not Laplacian: the field has already been smoothed, and a
		// deflating pass here would pull the wrap off the model it was built to
		// enclose.
		taubinSmooth(mesh.positions, mesh.adjacency, postSmooth);
		mesh.invalidate();
	}

	info.triangles = mesh.triangleCount;
	info.vertices = mesh.vertexCount;
	info.emptyResult = mesh.triangleCount === 0;
	info.modelSize = modelSize;

	onProgress(1, 'Done');
	return { mesh, info };
}
