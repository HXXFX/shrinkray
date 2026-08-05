/**
 * Image-based lighting environments, declared as arrangements of light cards.
 *
 * WHY THESE ARE PROCEDURAL RATHER THAN CAPTURED .hdr FILES:
 * a set of real HDRIs is several megabytes of binary in the repository, each
 * needing its licence checked before it can be redistributed and its metadata
 * inspected before it can be published. These weigh nothing, carry no licence,
 * and — the part that actually matters day to day — can be retuned by editing a
 * number in this file rather than by going and finding a different photograph.
 *
 * Users who want a real capture can still load their own .hdr at runtime; see
 * the Lighting control. That file never leaves the browser.
 *
 * ------------------------------------------------------------------ TUNING
 *
 * Three rules, learned by getting all three wrong first:
 *
 * 1. SIZE MAKES A LIGHT SOFT, INTENSITY ONLY MAKES IT BRIGHTER. A small card
 *    at high intensity is a hard white blob reflected in the wrap, no matter
 *    how much you blur afterwards. If a highlight looks harsh, enlarge the
 *    card and drop the intensity — do not reach for `blur`.
 *
 * 2. INTENSITY ABOVE ~8 BLOWS OUT. The renderer tone-maps, so a very hot card
 *    clips to flat white and loses all shape. Earlier versions used 14–16 here
 *    and the reflections turned into featureless paper cut-outs.
 *
 * 3. NEVER LET THE SURROUND GO FULLY BLACK. Every direction no card points at
 *    still gets sampled, and a black surround means most of a glossy wrap
 *    reflects nothing at all — which reads as broken rather than as dramatic.
 *    Even the dark preset keeps a floor.
 *
 * `blur` is the PMREM sigma. It softens what is already there; it is the last
 * adjustment, not the first.
 *
 * Card geometry is in a normalised space: positions are scaled out to a shell
 * around the model at build time, `size` is [width, height] before rotation,
 * and every card faces the origin.
 *
 * BACKGROUND IS A SEPARATE SETTING ON PURPOSE. Choosing a studio environment to
 * light the model says nothing about what should be behind it, and the default
 * is a flat neutral grey regardless of which lighting is picked.
 */

export const ENVIRONMENTS = [
	{
		id: 'softStudio',
		label: 'Soft studio',
		hint: 'Large diffuse key with a broad fill. The default, and the safest.',
		gradient: { top: '#9a9aa2', bottom: '#3e3e44' },
		blur: 0.18,
		cards: [
			// Big, close key from upper front-left. Size is what makes a highlight
			// soft — a large source wraps around the form.
			{ position: [-0.85, 0.75, 0.7], size: [2.6, 2.6], color: '#ffffff', intensity: 2.6 },
			// Broad low fill opposite, to keep the shadow side readable.
			{ position: [1.0, 0.1, 0.55], size: [2.8, 2.6], color: '#eef1f6', intensity: 1.0 },
			// Overhead sheet — the thing that gives a studio its even top light.
			{ position: [0, 1.2, -0.1], size: [3.0, 3.0], color: '#ffffff', intensity: 1.3 },
			// Weak rim from behind so the silhouette separates from the backdrop.
			{ position: [0.1, 0.35, -1.15], size: [2.0, 1.6], color: '#dfe6f0', intensity: 0.85 },
		],
	},
	{
		id: 'hardStudio',
		label: 'Hard studio',
		hint: 'Smaller, brighter sources. Crisp highlights that show every ripple.',
		gradient: { top: '#5a5a62', bottom: '#26262a' },
		blur: 0.05,
		cards: [
			{ position: [-0.9, 0.85, 0.75], size: [0.9, 0.9], color: '#ffffff', intensity: 7 },
			{ position: [1.05, 0.15, 0.5], size: [0.8, 0.8], color: '#f2f6ff', intensity: 3 },
			{ position: [0.2, 0.5, -1.1], size: [0.7, 1.3], color: '#ffffff', intensity: 3.5 },
		],
	},
	{
		id: 'softbox',
		label: 'Overhead softbox',
		hint: 'One very large light directly above, like a light tent. Almost shadowless.',
		gradient: { top: '#a4a4ac', bottom: '#55555c' },
		blur: 0.25,
		cards: [
			{ position: [0, 1.25, 0], size: [3.6, 3.6], color: '#ffffff', intensity: 2.6 },
			{ position: [0, -1.2, 0], size: [3.2, 3.2], color: '#c8ccd4', intensity: 0.7 },
		],
	},
	{
		id: 'threePoint',
		label: 'Three point',
		hint: 'Key, fill and rim at classic angles. Good separation on a complex silhouette.',
		// Was the worst of the set: three small hot cards over a near-black
		// surround, which put hard white patches on the wrap and left everything
		// between them dead. Bigger, dimmer, and a surround with something in it.
		gradient: { top: '#4c4c56', bottom: '#232329' },
		blur: 0.14,
		cards: [
			// Key: large and warm, upper front-left.
			{ position: [-0.95, 0.7, 0.8], size: [2.2, 2.2], color: '#fff4e6', intensity: 3.0 },
			// Fill: larger still, cooler, and only just present — it is there to
			// lift the shadow side, not to compete with the key.
			{ position: [1.1, -0.05, 0.6], size: [2.8, 2.8], color: '#e2ecff', intensity: 1.1 },
			// Rim: narrow and the brightest of the three, high and behind, so it
			// draws a line along the top edge instead of flooding the back.
			{ position: [0.4, 0.95, -1.05], size: [1.5, 1.5], color: '#ffffff', intensity: 3.4 },
			// Ambient bounce from below, standing in for a floor.
			{ position: [0, -1.15, 0.2], size: [2.6, 2.6], color: '#9aa0b0', intensity: 0.5 },
		],
	},
	{
		id: 'warmCool',
		label: 'Warm / cool',
		hint: 'Warm key against a cool fill. Standard product-shot separation.',
		gradient: { top: '#5e5866', bottom: '#2c2e38' },
		blur: 0.16,
		cards: [
			{ position: [-0.9, 0.6, 0.75], size: [2.4, 2.4], color: '#ffd9b0', intensity: 3.0 },
			{ position: [1.05, 0.25, 0.4], size: [2.6, 2.6], color: '#a8c8ff', intensity: 1.7 },
			{ position: [0, 1.2, -0.3], size: [2.6, 2.6], color: '#ffffff', intensity: 1.0 },
		],
	},
	{
		id: 'darkContrast',
		label: 'Dark contrast',
		hint: 'Near-black surround with two broad strips. Draws long highlights along a glossy wrap.',
		// Was two narrow strips at intensity 16 over pure black: the strips
		// clipped to flat white and the rest of the wrap reflected nothing. Wider
		// strips, a quarter of the intensity, and a surround with a floor in it.
		gradient: { top: '#26262c', bottom: '#141418' },
		blur: 0.1,
		cards: [
			{ position: [-1.1, 0.3, 0.35], size: [0.9, 3.0], color: '#ffffff', intensity: 6.5 },
			{ position: [1.1, 0.45, -0.2], size: [0.7, 2.8], color: '#dce6ff', intensity: 4.5 },
			// A soft top card so the upper surfaces are not pitch dark between
			// the two strips.
			{ position: [0, 1.25, 0.1], size: [2.2, 2.2], color: '#ffffff', intensity: 0.9 },
		],
	},
];

/**
 * Backdrop colours. Deliberately not tied to the lighting.
 *
 * `midGrey` is the default because it is the only neutral against which both a
 * white wrap and a black one show their edges — a light backdrop loses the
 * former and a dark one loses the latter.
 */
export const BACKGROUNDS = [
	{ id: 'midGrey', label: 'Mid grey', color: '#6b6b70' },
	{ id: 'lightGrey', label: 'Light grey', color: '#c7c7cc' },
	{ id: 'darkGrey', label: 'Dark grey', color: '#3a3a3e' },
	{ id: 'charcoal', label: 'Charcoal', color: '#1a1a1c' },
	{ id: 'white', label: 'White', color: '#f2f2f4' },
	// Shows the environment itself rather than a flat colour. Off by default —
	// the whole point of separating the two settings is that picking a studio
	// light does not drag a studio backdrop in with it.
	{ id: 'environment', label: 'Show lighting', color: null },
];

export const CUSTOM_ENVIRONMENT_ID = 'custom';

/** Fallback when a declaration omits `blur`. */
export const DEFAULT_ENV_BLUR = 0.14;

export function findEnvironment(id) {
	return ENVIRONMENTS.find((e) => e.id === id) ?? ENVIRONMENTS[0];
}

export function findBackground(id) {
	return BACKGROUNDS.find((b) => b.id === id) ?? BACKGROUNDS[0];
}
