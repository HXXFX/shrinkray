/**
 * Wrap material presets.
 *
 * Pure data. src/viewport/materials.js turns an entry into a three.js material
 * and is the only file that knows what any of these fields mean to a renderer.
 *
 * ------------------------------------------------------------------ TUNING
 *
 * The wrap is a smooth, detail-free blob. It has no normal map, no roughness
 * map and no texture of any kind, so ALL of its character has to come from the
 * BRDF parameters below reacting to the environment. Two consequences worth
 * knowing before changing anything here:
 *
 * 1. THICKNESS IS ZERO ON EVERY FILM, AND THAT IS NOT LAZINESS. In three.js,
 *    `thickness` above zero switches on VOLUME refraction: the shader bends the
 *    background as if light had travelled through a solid of that depth. On a
 *    smooth ball that looks like glass. On a wrap — a crumpled sheet whose
 *    normals swing wildly across a few pixels — it smears the model behind it
 *    into streaks that read as a shading fault.
 *
 *    At zero, transmission still works: you see through the surface, refracted
 *    by its normal, with no pretend interior. That is what a film is. The
 *    attenuation pair went with it, since attenuation is absorption over a
 *    distance and there is no distance to absorb over.
 *
 * 2. A HIGHLIGHT IS WHAT SELLS A SURFACE. Without texture, the only thing
 *    telling you "this is plastic" rather than "this is glass" is the shape and
 *    sharpness of the reflection. Hence clearcoat on the films, sheen on the
 *    fabrics, and a very low roughness on the metal.
 *
 * Any distance-through-the-material is a FRACTION OF MODEL SIZE, scaled in
 * viewport/materials.js — the same convention as the solver parameters, and for
 * the same reason. Nothing uses one at present (see 1 above), but the mechanism
 * stays: it is the only correct way to express one.
 */

export const MATERIAL_PRESETS = [
	{
		id: 'plastic',
		label: 'Transparent plastic',
		hint: 'Clear vacuum-formed sheet. Sharp surface reflections, and you see the model straight through it.',
		mode: 'transmission',
		color: '#ffffff',
		roughness: 0.05,
		metalness: 0,
		transmission: 1,
		ior: 1.46,
		thickness: 0,
		specularIntensity: 1,
		clearcoat: 1,
		clearcoatRoughness: 0.03,
		envMapIntensity: 1.35,
	},
	{
		id: 'shrinkFilm',
		label: 'Shrink film',
		hint: 'Heat-shrunk polythene: tight, glossy, and slightly hazy rather than optically clear.',
		mode: 'transmission',
		color: '#f6fbff',
		// The haze is roughness on the transmission, and the tautness is a hard
		// clearcoat sitting on top of it. Both are needed — roughness alone
		// looks like frosted glass, clearcoat alone looks like clear plastic.
		roughness: 0.3,
		metalness: 0,
		transmission: 0.94,
		ior: 1.5,
		thickness: 0,
		clearcoat: 1,
		clearcoatRoughness: 0.06,
		envMapIntensity: 1.5,
	},
	{
		id: 'bubble',
		label: 'Soap bubble',
		hint: 'Thin-film interference over near-total transmission.',
		mode: 'transmission',
		color: '#ffffff',
		roughness: 0.02,
		metalness: 0,
		transmission: 1,
		ior: 1.33,
		thickness: 0,
		iridescence: 1,
		iridescenceIOR: 1.9,
		// Wide film-thickness range so the interference colours sweep across the
		// surface rather than settling on one hue.
		iridescenceThicknessRange: [180, 780],
		clearcoat: 1,
		clearcoatRoughness: 0,
		envMapIntensity: 1.4,
	},
	{
		id: 'frosted',
		label: 'Frosted glass',
		hint: 'Rough transmission. Reads the silhouette clearly and hides what is inside.',
		mode: 'transmission',
		color: '#eef4f8',
		roughness: 0.62,
		metalness: 0,
		transmission: 1,
		ior: 1.5,
		// Thicker than the films on purpose — frosting IS a volume effect, and
		// this is the one preset where you want the scattering.
		thickness: 0.09,
		clearcoat: 0.35,
		clearcoatRoughness: 0.4,
		envMapIntensity: 1.1,
	},
	{
		id: 'cloth',
		label: 'Cloth',
		hint: 'Fabric, with the bright rim you get looking across a woven surface.',
		mode: 'opaque',
		color: '#b8415f',
		// Fully rough base with a TIGHT sheen. The tight sheenRoughness is what
		// makes it fabric: it puts a bright halo on the grazing edges the way a
		// woven nap does. Broad sheen just looks like slightly dirty plastic.
		roughness: 1,
		metalness: 0,
		sheen: 1,
		sheenRoughness: 0.28,
		sheenColor: '#ffd7e4',
		envMapIntensity: 0.85,
	},
	{
		id: 'latex',
		label: 'Latex',
		hint: 'Soft rubber sheet — a broad, low-contrast highlight rather than a sharp one.',
		mode: 'opaque',
		color: '#ff4fa3',
		// The soft look is a wide specular lobe: middling roughness with a
		// deliberately BLURRED clearcoat over it. A sharp clearcoat here reads as
		// vinyl or patent leather instead.
		roughness: 0.42,
		metalness: 0,
		clearcoat: 0.55,
		clearcoatRoughness: 0.45,
		sheen: 0.35,
		sheenRoughness: 0.6,
		sheenColor: '#ffd0e6',
		envMapIntensity: 0.95,
	},
	{
		id: 'foil',
		label: 'Foil',
		hint: 'Mirror-bright metallic wrap. Every ripple in the mesh shows, which makes it the harshest test of a solve.',
		mode: 'opaque',
		color: '#e8eaee',
		// Near-mirror. Foil is a specular surface and nothing else, so anything
		// above about 0.1 roughness kills it stone dead.
		roughness: 0.06,
		metalness: 1,
		envMapIntensity: 1.6,
	},
	{
		id: 'clay',
		label: 'Matte clay',
		hint: 'Neutral study material. Use this to judge the geometry rather than the render.',
		mode: 'opaque',
		color: '#b8bcc4',
		roughness: 0.85,
		metalness: 0,
		envMapIntensity: 1,
	},
];

export function findMaterialPreset(id) {
	return MATERIAL_PRESETS.find((m) => m.id === id) ?? MATERIAL_PRESETS[0];
}
