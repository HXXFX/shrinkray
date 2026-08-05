/**
 * Triangle primitives: closest point, ray intersection, area/angle helpers.
 *
 * Everything here is allocation-free and takes flat coordinates, because these
 * run inside the innermost loop of the solvers (millions of calls on a dense
 * cage). Results are written into caller-supplied arrays rather than returned
 * as objects.
 *
 * Entry point for changing how "nearest surface point" behaves: closestPointOnTriangle.
 */

/**
 * Which part of the triangle the closest point landed on.
 *
 * This matters far more than it looks. The sign of a signed distance field
 * cannot be taken from the face normal when the closest point is on an edge or
 * a vertex — at a concave crease the face normal points the wrong way and the
 * inside/outside test flips incorrectly. The fix is the angle-weighted
 * pseudonormal (Baerentzen & Aanaes 2005), which needs to know the feature.
 * See mesh.js for where the per-feature normals are built.
 */
export const FEATURE_VERTEX_A = 0;
export const FEATURE_VERTEX_B = 1;
export const FEATURE_VERTEX_C = 2;
export const FEATURE_EDGE_AB = 3;
export const FEATURE_EDGE_BC = 4;
export const FEATURE_EDGE_CA = 5;
export const FEATURE_FACE = 6;

/**
 * Closest point on triangle ABC to point P — Ericson, Real-Time Collision
 * Detection, §5.1.5. Walks the seven Voronoi regions of the triangle in
 * barycentric space.
 *
 * Writes [x, y, z] into `out` and returns the FEATURE_* code of the region
 * that won, so the caller can pick the matching pseudonormal.
 */
export function closestPointOnTriangle(
	px, py, pz,
	ax, ay, az,
	bx, by, bz,
	cx, cy, cz,
	out,
) {
	const abx = bx - ax, aby = by - ay, abz = bz - az;
	const acx = cx - ax, acy = cy - ay, acz = cz - az;
	const apx = px - ax, apy = py - ay, apz = pz - az;

	const d1 = abx * apx + aby * apy + abz * apz;
	const d2 = acx * apx + acy * apy + acz * apz;
	if (d1 <= 0 && d2 <= 0) {
		out[0] = ax; out[1] = ay; out[2] = az;
		return FEATURE_VERTEX_A;
	}

	const bpx = px - bx, bpy = py - by, bpz = pz - bz;
	const d3 = abx * bpx + aby * bpy + abz * bpz;
	const d4 = acx * bpx + acy * bpy + acz * bpz;
	if (d3 >= 0 && d4 <= d3) {
		out[0] = bx; out[1] = by; out[2] = bz;
		return FEATURE_VERTEX_B;
	}

	const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
	const d5 = abx * cpx + aby * cpy + abz * cpz;
	const d6 = acx * cpx + acy * cpy + acz * cpz;
	if (d6 >= 0 && d5 <= d6) {
		out[0] = cx; out[1] = cy; out[2] = cz;
		return FEATURE_VERTEX_C;
	}

	const vc = d1 * d4 - d3 * d2;
	if (vc <= 0 && d1 >= 0 && d3 <= 0) {
		const t = d1 / (d1 - d3);
		out[0] = ax + abx * t; out[1] = ay + aby * t; out[2] = az + abz * t;
		return FEATURE_EDGE_AB;
	}

	const vb = d5 * d2 - d1 * d6;
	if (vb <= 0 && d2 >= 0 && d6 <= 0) {
		const t = d2 / (d2 - d6);
		out[0] = ax + acx * t; out[1] = ay + acy * t; out[2] = az + acz * t;
		return FEATURE_EDGE_CA;
	}

	const va = d3 * d6 - d5 * d4;
	if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
		const t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
		out[0] = bx + (cx - bx) * t; out[1] = by + (cy - by) * t; out[2] = bz + (cz - bz) * t;
		return FEATURE_EDGE_BC;
	}

	const denom = 1 / (va + vb + vc);
	const v = vb * denom;
	const w = vc * denom;
	out[0] = ax + abx * v + acx * w;
	out[1] = ay + aby * v + acy * w;
	out[2] = az + abz * v + acz * w;
	return FEATURE_FACE;
}

/**
 * Moller-Trumbore ray/triangle intersection.
 *
 * Returns the ray parameter t (distance along a unit direction) or -1 for a
 * miss. Two-sided on purpose: the solvers cast rays at geometry whose winding
 * cannot be trusted, and rejecting back faces there would silently drop hits
 * on any model imported with flipped normals.
 */
const RAY_EPSILON = 1e-12;

export function rayTriangle(
	ox, oy, oz,
	dx, dy, dz,
	ax, ay, az,
	bx, by, bz,
	cx, cy, cz,
) {
	const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
	const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;

	const hx = dy * e2z - dz * e2y;
	const hy = dz * e2x - dx * e2z;
	const hz = dx * e2y - dy * e2x;

	const det = e1x * hx + e1y * hy + e1z * hz;
	if (det > -RAY_EPSILON && det < RAY_EPSILON) return -1;

	const invDet = 1 / det;
	const sx = ox - ax, sy = oy - ay, sz = oz - az;
	const u = (sx * hx + sy * hy + sz * hz) * invDet;
	if (u < 0 || u > 1) return -1;

	const qx = sy * e1z - sz * e1y;
	const qy = sz * e1x - sx * e1z;
	const qz = sx * e1y - sy * e1x;

	const v = (dx * qx + dy * qy + dz * qz) * invDet;
	if (v < 0 || u + v > 1) return -1;

	const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
	return t > RAY_EPSILON ? t : -1;
}

/** Unnormalised triangle normal (cross of the two edges) written into `out`. */
export function triangleNormal(ax, ay, az, bx, by, bz, cx, cy, cz, out) {
	const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
	const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
	out[0] = e1y * e2z - e1z * e2y;
	out[1] = e1z * e2x - e1x * e2z;
	out[2] = e1x * e2y - e1y * e2x;
}

/**
 * Interior angle at vertex `a` of triangle abc, in radians.
 * Used as the weight in angle-weighted vertex pseudonormals.
 */
export function cornerAngle(ax, ay, az, bx, by, bz, cx, cy, cz) {
	let ux = bx - ax, uy = by - ay, uz = bz - az;
	let vx = cx - ax, vy = cy - ay, vz = cz - az;
	const ul = Math.hypot(ux, uy, uz);
	const vl = Math.hypot(vx, vy, vz);
	if (ul === 0 || vl === 0) return 0;
	ux /= ul; uy /= ul; uz /= ul;
	vx /= vl; vy /= vl; vz /= vl;
	// Clamp guards against acos(1 + 1e-16) returning NaN on degenerate slivers.
	const dot = Math.min(1, Math.max(-1, ux * vx + uy * vy + uz * vz));
	return Math.acos(dot);
}
