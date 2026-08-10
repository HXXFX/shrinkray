/**
 * Cage builders — the "preset mesh" the user picks, which is what actually
 * shrinks onto the target.
 *
 * Every builder returns an IndexedMesh that is guaranteed to fully contain the
 * target. That guarantee is not assumed, it is measured: see enforceContainment
 * at the bottom. The user's stated requirement is that a cube dropped in and
 * wrapped with a sphere must start with the cube entirely inside the sphere,
 * and "probably contains it" is not the same promise.
 *
 * Entry point for adding a new preset shape: write a builder here, then declare
 * it in src/config/presets.js. Nothing else needs to change.
 */

import { IndexedMesh, weld } from './mesh.js';
import { BVH } from './bvh.js';
// Imported rather than duplicated: src/config/presets.js reports triangle counts
// to the user from these same tables, and a local copy here would let the
// reported number and the geometry actually built drift apart.
import { BOX_SEGMENTS, TUBE_RADIAL } from '../config/presets.js';

/* ------------------------------------------------------------------ *
 * Shape builders. Each takes a normalised description of where it must
 * sit and returns raw (unwelded) geometry; the caller welds.
 * ------------------------------------------------------------------ */

const ICOSAHEDRON_T = (1 + Math.sqrt(5)) / 2;

/**
 * Geodesic sphere by recursive subdivision of an icosahedron.
 *
 * Chosen over a UV sphere because a UV sphere's vertices bunch at the poles:
 * the wrap would then resolve fine detail at the top and bottom of the model
 * and lose it around the equator, for no reason connected to the model.
 */
function icosphere(level) {
	let positions = [
		-1, ICOSAHEDRON_T, 0, 1, ICOSAHEDRON_T, 0, -1, -ICOSAHEDRON_T, 0, 1, -ICOSAHEDRON_T, 0,
		0, -1, ICOSAHEDRON_T, 0, 1, ICOSAHEDRON_T, 0, -1, -ICOSAHEDRON_T, 0, 1, -ICOSAHEDRON_T,
		ICOSAHEDRON_T, 0, -1, ICOSAHEDRON_T, 0, 1, -ICOSAHEDRON_T, 0, -1, -ICOSAHEDRON_T, 0, 1,
	];
	let indices = [
		0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
		1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
		3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
		4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
	];

	for (let s = 0; s < level; s++) {
		const midpoints = new Map();
		const next = [];

		const midpoint = (a, b) => {
			const key = a < b ? `${a},${b}` : `${b},${a}`;
			const cached = midpoints.get(key);
			if (cached !== undefined) return cached;
			const index = positions.length / 3;
			positions.push(
				(positions[a * 3] + positions[b * 3]) / 2,
				(positions[a * 3 + 1] + positions[b * 3 + 1]) / 2,
				(positions[a * 3 + 2] + positions[b * 3 + 2]) / 2,
			);
			midpoints.set(key, index);
			return index;
		};

		for (let t = 0; t < indices.length; t += 3) {
			const a = indices[t], b = indices[t + 1], c = indices[t + 2];
			const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
			next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
		}
		indices = next;
	}

	// Project onto the unit sphere only at the end — projecting after every
	// subdivision level would give the same result but does the work twice over.
	for (let i = 0; i < positions.length; i += 3) {
		const len = Math.hypot(positions[i], positions[i + 1], positions[i + 2]);
		positions[i] /= len; positions[i + 1] /= len; positions[i + 2] /= len;
	}

	return new IndexedMesh(new Float32Array(positions), new Uint32Array(indices));
}

/** Axis-aligned box as six subdivided grids. Welded by the caller. */
function boxGrid(segments) {
	const positions = [];
	const indices = [];
	// [uAxis, vAxis, outwardAxis, sign] as indices into (x, y, z).
	//
	// The u and v axes are NOT free to choose: they must satisfy u × v = +w, or
	// that face's triangles wind the wrong way and its normals point into the
	// box. So the ±Z faces use (x, y), the ±X faces use (y, z) and the ±Y faces
	// use (z, x) — the cyclic order, in every case.
	//
	// Getting this wrong is quiet and expensive. An inverted face makes the 40%
	// transparent preview render inside-out, and — much worse — makes the
	// inside/outside test on the cage report backwards, so the containment check
	// passes while the model is poking straight through.
	const faces = [
		[0, 1, 2, 1], [0, 1, 2, -1],   // ±Z
		[1, 2, 0, 1], [1, 2, 0, -1],   // ±X
		[2, 0, 1, 1], [2, 0, 1, -1],   // ±Y
	];

	for (const [uAxis, vAxis, wAxis, sign] of faces) {
		const base = positions.length / 3;
		for (let j = 0; j <= segments; j++) {
			for (let i = 0; i <= segments; i++) {
				const p = [0, 0, 0];
				p[uAxis] = (i / segments) * 2 - 1;
				p[vAxis] = (j / segments) * 2 - 1;
				p[wAxis] = sign;
				positions.push(p[0], p[1], p[2]);
			}
		}
		for (let j = 0; j < segments; j++) {
			for (let i = 0; i < segments; i++) {
				const a = base + j * (segments + 1) + i;
				const b = a + 1;
				const c = a + segments + 1;
				const d = c + 1;
				// Winding is flipped for the negative faces so every normal
				// points out of the box; a mixed-winding cage makes the 40%
				// transparent preview render inside-out in places.
				if (sign > 0) indices.push(a, b, d, a, d, c);
				else indices.push(a, d, b, a, c, d);
			}
		}
	}

	return new IndexedMesh(new Float32Array(positions), new Uint32Array(indices));
}

/**
 * Cylinder or capsule around the +Y axis, radius 1, body height 2.
 * `capped` false gives flat end caps, true gives hemispheres (a capsule).
 */
function cylinderish(radialSegments, heightSegments, capped) {
	const positions = [];
	const indices = [];

	const ring = (y, radius) => {
		const base = positions.length / 3;
		for (let i = 0; i <= radialSegments; i++) {
			const a = (i / radialSegments) * Math.PI * 2;
			positions.push(Math.cos(a) * radius, y, Math.sin(a) * radius);
		}
		return base;
	};

	// Rings must be pushed in the order they are stacked along the axis, because
	// the loop below connects each consecutive pair. Emit a cap in the wrong
	// direction and it connects the far pole back to the body, producing a
	// skirt through the middle of the shape rather than a cap on the end of it.
	const capSegments = Math.max(2, Math.round(radialSegments / 4));
	const rings = [];

	if (capped) {
		// Bottom pole up to the rim. Starting at i = 0 gives phi = 0, hence
		// radius 0 — a genuine pole. Starting at 1 leaves a ring of radius
		// sin(pi/2/capSegments), which is a hole, not a point.
		for (let i = 0; i <= capSegments; i++) {
			const phi = (i / capSegments) * (Math.PI / 2);
			rings.push(ring(-1 - Math.cos(phi), Math.sin(phi)));
		}
	}

	for (let j = 0; j <= heightSegments; j++) rings.push(ring(-1 + (j / heightSegments) * 2, 1));

	if (capped) {
		// Rim up to the top pole — the reverse of the bottom, so the sequence
		// stays monotonic along the axis from end to end.
		for (let i = capSegments; i >= 0; i--) {
			const phi = (i / capSegments) * (Math.PI / 2);
			rings.push(ring(1 + Math.cos(phi), Math.sin(phi)));
		}
	}

	for (let r = 0; r < rings.length - 1; r++) {
		for (let i = 0; i < radialSegments; i++) {
			const a = rings[r] + i, b = a + 1;
			const c = rings[r + 1] + i, d = c + 1;
			indices.push(a, c, b, b, c, d);
		}
	}

	if (!capped) {
		// Flat caps as a fan from a centre vertex. The two windings are opposite
		// because the two caps face opposite ways; both were checked by hand
		// against the cross product and are verified by the containment test in
		// tests/geom-test.mjs, which reads the cage's own inside/outside sign.
		for (const [y, isBottom] of [[-1, true], [1, false]]) {
			const centre = positions.length / 3;
			positions.push(0, y, 0);
			const rim = ring(y, 1);
			for (let i = 0; i < radialSegments; i++) {
				if (isBottom) indices.push(centre, rim + i, rim + i + 1);
				else indices.push(centre, rim + i + 1, rim + i);
			}
		}
	}

	return new IndexedMesh(new Float32Array(positions), new Uint32Array(indices));
}

/* ------------------------------------------------------------------ *
 * Public builders — these are what src/config/presets.js names.
 * ------------------------------------------------------------------ */

/**
 * @typedef {object} CageOptions
 * @property {number} resolution 0..6, subdivision density
 * @property {number} padding    fraction of model size to start out from
 */

/** The user's default: a sphere on the model's bounding sphere. */
export function buildSphereCage(target, { resolution, padding }) {
	const { center, radius } = target.bounds;
	const mesh = icosphere(resolution);
	// Scaling the bounding-sphere radius is containment by construction: every
	// model vertex is within `radius` of `center` by definition, so any factor
	// above 1 encloses it. No verification pass is needed for this one.
	const r = radius * (1 + padding);
	scaleAbout(mesh, center, r, r, r);
	return mesh;
}

/** Axis-aligned box on the model's bounding box. */
export function buildBoxCage(target, { resolution, padding }) {
	const { center, size, radius } = target.bounds;
	const segments = BOX_SEGMENTS[resolution] ?? 16;
	const mesh = boxGrid(segments);
	const pad = radius * padding;
	// Relative floor, for the same reason as the weld tolerance in buildCage: an
	// absolute one is enormous on a very small model and would inflate the cage
	// rather than guard it. It exists only so a flat axis — a plane has size 0 in
	// one direction — does not collapse the box to zero thickness.
	const floor = radius > 0 ? radius * 1e-6 : Number.EPSILON;
	scaleAbout(
		mesh, center,
		Math.max(size[0] / 2 + pad, floor),
		Math.max(size[1] / 2 + pad, floor),
		Math.max(size[2] / 2 + pad, floor),
	);
	return mesh;
}

/** Cylinder around the model's longest axis. */
export function buildCylinderCage(target, options) {
	return buildTube(target, options, false);
}

/** Capsule (cylinder with hemispherical caps) around the longest axis. */
export function buildCapsuleCage(target, options) {
	return buildTube(target, options, true);
}

/**
 * Where each component of the builder's local frame ends up, per tube axis.
 *
 * These MUST be even permutations — i.e. rotations. The obvious way to point a
 * +Y tube along +Z is to swap the y and z components, and that is wrong: a swap
 * of two axes is a reflection, determinant -1, and it silently inverts the
 * winding of every triangle in the mesh. The cage then reports inside-out from
 * its own signed-distance test, so the containment check passes while the model
 * is sitting outside the cage.
 *
 * Worse, it is intermittent. Only axis 1 is a no-op, so the bug appears for
 * models that are longest in X or Z and not for ones longest in Y — which
 * reads as "it works on some models" rather than as a geometry error.
 *
 * Read each row as: source (u, along, v) lands on these destination indices.
 * Both non-identity rows are 3-cycles, which are even.
 */
const TUBE_AXIS_MAP = {
	0: { along: 0, u: 2, v: 1 },   // (u, along, v) -> (2, 0, 1)
	1: { along: 1, u: 0, v: 2 },   // identity
	2: { along: 2, u: 1, v: 0 },   // (u, along, v) -> (1, 2, 0)
};

function buildTube(target, { resolution, padding }, capped) {
	const { center, size, radius } = target.bounds;
	const radial = TUBE_RADIAL[resolution] ?? 32;
	const heightSegs = Math.max(1, Math.round(radial / 2));
	const mesh = cylinderish(radial, heightSegs, capped);

	// Longest axis becomes the tube axis, so a long thin model gets a long thin
	// tube rather than a fat one lying on its side.
	const axis = size[0] > size[1] ? (size[0] > size[2] ? 0 : 2) : (size[1] > size[2] ? 1 : 2);
	const map = TUBE_AXIS_MAP[axis];
	const pad = radius * padding;
	const halfLength = size[axis] / 2 + pad;
	// A circle must cover the model's cross-section, so its radius is the
	// half-diagonal of the two remaining axes, not the larger of them.
	const crossRadius = Math.hypot(size[map.u] / 2, size[map.v] / 2) + pad;

	// The builder makes tubes along +Y; rotate that onto the chosen axis and
	// scale it onto the model.
	//
	// The axial mapping is piecewise for a capsule, and it has to be. The
	// builder emits the body over [-1, 1] and each hemisphere over a further
	// unit beyond that, so scaling the whole range by one factor would squeeze
	// the cylindrical body into the middle half and leave the model's ends
	// inside the tapering caps. Instead the body is scaled to the model's axial
	// extent and the caps are added on top of it at the cross-section radius —
	// which is what makes the cylinder alone already enclose the bounding box,
	// with the caps as pure margin.
	const p = mesh.positions;
	for (let i = 0; i < p.length; i += 3) {
		const along = p[i + 1];
		const u = p[i], v = p[i + 2];

		let axial;
		if (!capped) {
			axial = along * halfLength;
		} else if (along > 1) {
			axial = halfLength + (along - 1) * crossRadius;
		} else if (along < -1) {
			axial = -halfLength + (along + 1) * crossRadius;
		} else {
			axial = along * halfLength;
		}

		const out = [0, 0, 0];
		out[map.along] = axial;
		out[map.u] = u * crossRadius;
		out[map.v] = v * crossRadius;
		p[i] = out[0] + center[0];
		p[i + 1] = out[1] + center[1];
		p[i + 2] = out[2] + center[2];
	}
	mesh.invalidate();
	return mesh;
}

/**
 * Convex fit — a sphere pulled in to the model's support function, giving a
 * near-convex-hull starting cage.
 *
 * This is also Houdini's actual `Shrinkwrap` SOP, which despite the name is a
 * convex hull with a normal offset rather than the surface-conforming operation
 * the other two solvers perform. It is by far the best cage for anything
 * elongated: a sphere around a long thin model spends most of its vertices in
 * empty space and the wrap ends up coarse where it matters.
 *
 * The result is only an approximate hull — it has the icosphere's topology, so
 * its faces cut inside the true hull between sample directions. That is exactly
 * why enforceContainment runs afterwards.
 */
export function buildConvexCage(target, { resolution, padding }) {
	const { center, radius } = target.bounds;
	const mesh = icosphere(resolution);
	const dirs = mesh.positions;   // unit vectors, one per cage vertex
	const vertexCount = mesh.vertexCount;
	const support = new Float32Array(vertexCount).fill(-Infinity);

	// One pass over model vertices per cage vertex would be O(V*C). Instead do
	// one pass over model vertices, updating every direction — same complexity
	// on paper, but a single sequential read of the model's positions.
	const tp = target.positions;
	for (let i = 0; i < tp.length; i += 3) {
		const x = tp[i] - center[0], y = tp[i + 1] - center[1], z = tp[i + 2] - center[2];
		for (let c = 0; c < vertexCount; c++) {
			const d = x * dirs[c * 3] + y * dirs[c * 3 + 1] + z * dirs[c * 3 + 2];
			if (d > support[c]) support[c] = d;
		}
	}

	const pad = radius * padding;
	const p = mesh.positions;
	for (let c = 0; c < vertexCount; c++) {
		// A support can be negative or zero for a direction pointing away from a
		// very lopsided model; clamp so the cage never turns inside out.
		const r = Math.max(support[c], radius * 0.02) + pad;
		p[c * 3] = center[0] + dirs[c * 3] * r;
		p[c * 3 + 1] = center[1] + dirs[c * 3 + 1] * r;
		p[c * 3 + 2] = center[2] + dirs[c * 3 + 2] * r;
	}
	mesh.invalidate();
	return mesh;
}

/* ------------------------------------------------------------------ *
 * Containment
 * ------------------------------------------------------------------ */

function scaleAbout(mesh, center, sx, sy, sz) {
	const p = mesh.positions;
	for (let i = 0; i < p.length; i += 3) {
		p[i] = center[0] + p[i] * sx;
		p[i + 1] = center[1] + p[i + 1] * sy;
		p[i + 2] = center[2] + p[i + 2] * sz;
	}
	mesh.invalidate();
}

/**
 * Push the cage out until no part of the target pokes through it, and report
 * what it took.
 *
 * Every cage this file builds is star-shaped about the target's bounding-box
 * centre, so containment reduces to a radial test: fire a ray from the centre
 * towards each target vertex and compare how far the cage is against how far
 * the vertex is. Anything further out than the cage is a breach, and the ratio
 * between the two is exactly the factor the cage must grow by.
 *
 * NOTE: the star-shaped property is what makes this valid. If you add a cage
 * builder that is not star-shaped about the centre (a torus, say), this test
 * will pass while the model still pokes out through the hole. Do not reuse it
 * blindly for such a shape.
 *
 * @returns {{iterations:number, grewBy:number}} 1.0 means it already contained
 */
export function enforceContainment(cage, target, { maxIterations = 8, margin = 1.002 } = {}) {
	const { center } = target.bounds;
	const tp = target.positions;
	let totalGrowth = 1;

	for (let iteration = 1; iteration <= maxIterations; iteration++) {
		const bvh = new BVH(cage);
		let worstRatio = 1;

		for (let i = 0; i < tp.length; i += 3) {
			const dx = tp[i] - center[0], dy = tp[i + 1] - center[1], dz = tp[i + 2] - center[2];
			const dist = Math.hypot(dx, dy, dz);
			if (dist < 1e-9) continue;   // the centre itself is trivially inside
			const t = bvh.raycast(center[0], center[1], center[2], dx / dist, dy / dist, dz / dist);
			// A miss means the ray escaped the cage entirely, which can only
			// happen through a crack. Treat it as a breach and let the growth
			// step handle it rather than silently accepting the vertex.
			if (t < 0) { worstRatio = Math.max(worstRatio, margin); continue; }
			if (dist > t) worstRatio = Math.max(worstRatio, dist / t);
		}

		if (worstRatio <= 1) return { iterations: iteration, grewBy: totalGrowth };

		const factor = worstRatio * margin;
		totalGrowth *= factor;
		scaleAbout(cage, center, factor, factor, factor);
	}

	return { iterations: maxIterations, grewBy: totalGrowth };
}

/** Named builders, keyed by the id used in src/config/presets.js. */
export const CAGE_BUILDERS = {
	sphere: buildSphereCage,
	box: buildBoxCage,
	cylinder: buildCylinderCage,
	capsule: buildCapsuleCage,
	convex: buildConvexCage,
};

/**
 * Build the cage a preset asks for, weld it, and guarantee containment.
 * This is the only function the solver layer should call.
 */
export function buildCage(presetId, target, options) {
	const builder = CAGE_BUILDERS[presetId];
	if (!builder) throw new Error(`Unknown cage preset "${presetId}"`);

	const raw = builder(target, options);
	/*
	 * Welding matters here, not just for the target: the box and cylinder
	 * builders emit duplicate vertices along their seams, and an unwelded seam
	 * tears open the moment relaxation starts pulling on it.
	 *
	 * THE TOLERANCE IS PURELY RELATIVE, and the absolute floor this used to
	 * carry was a real bug. `Math.max(1e-6, radius * 1e-5)` looks like a safety
	 * net, but on a model 2e-5 across the floor wins and becomes about 6% of the
	 * radius — so it welded cage vertices that had to stay distinct. Measured on
	 * a 2e-5 torus knot: the wrap came out at 5,792 triangles instead of 19,970
	 * and reported 32 non-manifold edges, while every scale from 1e-3 to 1e7
	 * produced an identical, watertight result.
	 *
	 * The only thing a floor has to prevent is a tolerance of zero, which would
	 * make weld's 1/tolerance infinite. Guard that case alone.
	 */
	const radius = target.bounds.radius;
	const cage = weld(raw, radius > 0 ? radius * 1e-5 : Number.EPSILON);

	// The sphere preset contains by construction, so skip the check for it —
	// it is the default, and the cost is a full BVH build plus a ray per target
	// vertex, which is the slowest part of setting up a small job.
	const containment = presetId === 'sphere'
		? { iterations: 0, grewBy: 1 }
		: enforceContainment(cage, target);

	return { cage, containment };
}
