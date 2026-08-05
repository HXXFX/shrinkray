/**
 * Wrap-cage presets — the shapes the user can pick to shrink onto their model.
 *
 * "Cage" is the word the UI uses too, so the labels and the code finally agree:
 * this file, geom/cage.js, `cagePreset` and the panel's "Wrap cage" group are
 * all naming the same object.
 *
 * Declarative only. The geometry that implements each one lives in
 * src/geom/cage.js under the matching id, and the panel builds its dropdown
 * from this list. To add a shape: write the builder there, add an entry here.
 *
 * `triangles` exists so the UI can tell the user what a resolution setting will
 * cost before they run it. It must stay in step with the builders — if a
 * builder's subdivision scheme changes and this does not, the panel confidently
 * reports the wrong number, which is worse than reporting none.
 */

export const CAGE_PRESETS = [
	{
		id: 'sphere',
		label: 'Sphere',
		hint: 'Geodesic sphere on the bounding sphere. Contains the model by construction.',
		// Icosahedron subdivided L times: 20 faces, each becoming four.
		triangles: (resolution) => 20 * 4 ** resolution,
	},
	{
		id: 'box',
		label: 'Box',
		hint: 'Bounding box as six subdivided grids. Good for boxy models and packaging.',
		triangles: (resolution) => {
			const segments = BOX_SEGMENTS[resolution] ?? 16;
			return 6 * segments * segments * 2;
		},
	},
	{
		id: 'cylinder',
		label: 'Cylinder',
		hint: 'Tube around the longest axis, with flat caps.',
		triangles: (resolution) => {
			const radial = TUBE_RADIAL[resolution] ?? 32;
			const height = Math.max(1, Math.round(radial / 2));
			return radial * height * 2 + radial * 2;
		},
	},
	{
		id: 'capsule',
		label: 'Capsule',
		hint: 'Tube with rounded ends. Fewer creases than a cylinder on organic shapes.',
		triangles: (resolution) => {
			const radial = TUBE_RADIAL[resolution] ?? 32;
			const height = Math.max(1, Math.round(radial / 2));
			const cap = Math.max(2, Math.round(radial / 4));
			return radial * (height + cap * 2) * 2;
		},
	},
	{
		id: 'convex',
		label: 'Convex fit',
		hint: "Sphere pulled onto the model's support function — a near convex hull. Best for anything long or thin, and the closest match to Houdini's Shrinkwrap SOP.",
		triangles: (resolution) => 20 * 4 ** resolution,
	},
];

/**
 * Subdivision schedules, shared with src/geom/cage.js.
 *
 * These live here rather than being duplicated in the builders so that the
 * triangle counts reported above and the geometry actually built cannot drift
 * apart. cage.js imports them.
 */
export const BOX_SEGMENTS = [2, 4, 8, 16, 24, 40, 64];
export const TUBE_RADIAL = [8, 12, 20, 32, 48, 72, 112];

export function findCagePreset(id) {
	return CAGE_PRESETS.find((p) => p.id === id) ?? CAGE_PRESETS[0];
}
