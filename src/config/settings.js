/**
 * THE source of truth for every adjustable parameter in Shrink Ray.
 *
 * Panel controls, default values, reset behaviour, validation ranges and the
 * options object handed to the solvers are all derived from this file. Adding a
 * parameter means editing PARAMS and one group list here, plus the code that
 * consumes it in the solver — nothing else. In particular do not hand-write a
 * control in ui/panel.js; it builds itself from this.
 *
 * FOUR CONVENTIONS THAT MATTER:
 *
 * 1. Anything measuring a distance is stored as a FRACTION OF MODEL SIZE, never
 *    in world units. A wrap set up on a 2 cm bolt has to behave the same way on
 *    a 40 m building, and a millimetre means opposite things to the two.
 *    Parameters carrying `relative: true` are multiplied by the model's
 *    diameter once, in solver/run.js, and nowhere else.
 *
 * 2. Every control reads in the direction of its name. Higher Spanning spans
 *    more, higher Detail gives more detail. If you add a parameter whose
 *    underlying maths runs the other way, invert it HERE rather than shipping a
 *    slider that reads backwards — the one that got away with it was called
 *    Tightness and did the opposite of tightening, and it took two rounds of
 *    backwards presets before anyone measured it.
 *
 * 3. `label` is two or three words. `hint` is one or two sentences that say
 *    what the control does and what turning it up costs. The hint is never
 *    shown inline — it appears in a hover tooltip — so it can afford to be a
 *    real sentence rather than a cramped fragment.
 *
 * 4. Which panel a parameter lands in is decided by the group lists at the
 *    bottom, not by the parameter. The left panel is the shrink itself; the
 *    right panel is everything about the scene, the model and how it is drawn.
 */

import { CAGE_PRESETS } from './presets.js';
import { MATERIAL_PRESETS } from './materials.js';
import { ENVIRONMENTS, BACKGROUNDS } from './environments.js';

export const METHOD_VACUUM = 'vacuum';
export const METHOD_CONFORM = 'conform';
export const METHOD_VOLUMETRIC = 'volumetric';

/**
 * ============================ THE FIT PRESETS ============================
 *
 * The panel used to expose the machinery: "Grid detail", "Bridge gaps",
 * "Shell thickness", "Standoff", "Stiffness". Six controls per method, all
 * named after the mechanism rather than the outcome, and all different
 * depending on which method was selected.
 *
 * The realisation that fixed it: ALL THREE METHODS ANSWER THE SAME QUESTION —
 * how closely should the wrap follow the model? They just answer it with
 * different machinery. So the panel asks that question once, in outcomes, and
 * translates.
 *
 * Each preset is a POSITION, not an intent. It carries the five Vacuum values
 * verbatim — spanning, stiffness, passes, polish, gap — and applyFitPreset
 * writes them straight through, translating only for the other methods.
 *
 * They used to be two abstract 0-1 dials that everything else was computed
 * from. That was tidier and it was worse: it meant a preset could only ever be
 * a point on one curve somebody had reasoned out in advance, and the reasoning
 * was wrong twice. These four were found by dragging the pad until the render
 * looked right, which is the only instrument that has been reliable here.
 *
 * THE HINTS DESCRIBE THE OUTPUT, NOT THE SETTING. They used to open with
 * "Tightness 95%", which is the number this file feeds the solver — true, and
 * useless: it tells you what the app is about to do internally rather than what
 * you are about to get. A percentage is the wrong unit for this anyway, because
 * nobody knows what 65%-tight looks like. Say what survives and what does not:
 * which features are kept, which are rounded away, whether holes get bridged.
 *
 * THE LABELS ARE PACKAGING YOU HAVE HELD, for the same reason. They were
 * Skin tight / Balanced / Loose / Seal holes, which is a tightness scale — and
 * the four presets do not form one. Two of them differ mainly in whether the
 * sheet bridges an opening or sinks into it, which is not a tightness at all,
 * so the scale quietly promised an ordering it could not keep. Food wrap and an
 * air cushion are things people can already picture, and the picture is correct
 * before they read a word of the hint.
 *
 * THE ORDER IS BY APPEARANCE AND WAS SETTLED BY EYE, so do not "fix" it by
 * measuring. Enclosed volume disagrees with what people call tight, and it is
 * not close: a slack film tents locally between the features it has caught on,
 * showing every one of them while trapping small pockets underneath, whereas a
 * stiff one hugs the silhouette and shows nothing. Both are "tight" — one to
 * the detail, one to the outline — and which a person means depends on what
 * they are looking at. tests/fit-presets.mjs therefore checks only that the
 * four are DISTINCT and that none crumples, and deliberately asserts no
 * ordering of any metric.
 *
 * Ids track the labels. Nothing persists them, so they are free to move.
 *
 * ONE SEMANTIC, EVERY METHOD: HIGH SPANNING SKIPS OVER OPENINGS. On Vacuum
 * that falls out of the physics for free — a stiff sheet bridges a hole rather
 * than sinking into it. On Volumetric it has to be built, by widening the
 * gap-bridging radius as spanning goes up. Both end up meaning the same thing
 * to the person using it, which is the entire point.
 *
 * BOTH DERIVED VALUES BELOW RUN WITH SPANNING, NOT AGAINST IT, and they were
 * briefly inverted. When the presets were reordered, `gapBridging` still read
 * `(1 - spanning)`, which handed the highest-spanning preset — the one whose
 * whole job is skipping over openings — a bridging radius of ZERO. Vacuum had
 * been checked by eye and looked right; Volumetric had not been looked at at
 * all, so all four of its presets were backwards and nothing said so.
 *
 * EVERY VALUE BELOW WAS DIALLED IN BY HAND ON THE PAD AND READ OFF A RENDER,
 * so retune the same way — move the pad until it looks right and copy the
 * readout back here, rather than reasoning about what the numbers ought to be.
 * The names come from the renders too.
 *
 * `stiffness` VARIES ACROSS THEM, from 0.03 to 0.89, where it was once pinned
 * at 1.0 for every preset. That constant was a fix for a real crumple bug, but
 * far too broad a one: only the COMBINATION of very low stiffness with very low
 * spanning crumples, and pinning it threw away most of the space to avoid a
 * single corner. The pad's shaded strip fences that corner off properly
 * (spanning below 0.15), so the rest of the range is usable again.
 */
export const FIT_PRESETS = [
	{
		id: 'dipshell',
		label: 'Dip Shell',
		spanning: 0.98, stiffness: 0.04, passes: 60, polish: 4, gap: 0.01,
		hint: 'A thin hard skin taken straight off the surface, as though the model had been dipped and left to set. Edges stay crisp and every face is followed, so the shape reads through almost unchanged.',
	},
	{
		id: 'foodwrap',
		label: 'Food Wrap',
		spanning: 0.26, stiffness: 0.03, passes: 65, polish: 5, gap: 0.01,
		hint: 'Cling film pulled over by hand. Slack between the high points and creased along the lines of pull — the least tidy of the four, and the most like real packaging.',
	},
	{
		id: 'shrinkchamber',
		label: 'Shrink Chamber',
		spanning: 0.25, stiffness: 0.89, passes: 55, polish: 8, gap: 0.01,
		hint: 'Heat-shrunk taut. Sweeps between features in clean unbroken curves with none of the creasing, so it comes out looking machine-finished rather than hand-wrapped.',
	},
	{
		id: 'aircushion',
		label: 'Air Cushion',
		spanning: 0.71, stiffness: 0.64, passes: 70, polish: 8, gap: 0.08,
		hint: 'Inflated rather than shrunk. Stands off the surface all over and rounds every edge, like bubble packaging. Fine detail is gone.',
	},
];

export const FIT_CUSTOM = 'custom';

export function findFitPreset(id) {
	return FIT_PRESETS.find((p) => p.id === id) ?? FIT_PRESETS[1];
}

/**
 * Translate a preset's intent into the raw solver parameters, in place.
 *
 * Called whenever the preset changes. Every parameter it writes is marked
 * `fromPreset: true` below, which is what makes editing one of them by hand
 * flip the preset to Custom — the buttons never claim credit for values they
 * did not set.
 */
export function applyFitPreset(values, presetId) {
	if (presetId === FIT_CUSTOM) return values;
	const { spanning, stiffness, passes, polish, gap } = findFitPreset(presetId);

	// The five Vacuum values, written straight through. Every one of these is
	// marked `fromPreset: true` below — miss one and editing that control will
	// not flip the buttons to Custom, so they will keep claiming a preset the
	// settings have left.
	values.spanning = spanning;
	values.tension = stiffness;
	values.iterations = passes;
	values.postSmooth = polish;
	values.offset = gap;

	/*
	 * Volumetric has no sheet at all, so the two Vacuum axes are translated into
	 * the nearest things its level set has: spanning becomes reach — the radius
	 * over which the field bridges an opening before it can sink in — and polish
	 * becomes how hard the field itself is smoothed.
	 *
	 * BOTH MUST RUN WITH THEIR SOURCE, NOT AGAINST IT. gapBridging once read
	 * `(1 - spanning)` and handed the hole-skipping preset a radius of zero,
	 * which went unnoticed for a while because Vacuum had been checked by eye and
	 * Volumetric had not. Checking one method says nothing about the others.
	 */
	values.gapBridging = spanning * 0.2;
	values.fieldSmoothing = Math.round((polish / PARAMS.postSmooth.max) * PARAMS.fieldSmoothing.max);
	return values;
}

/**
 * Detail is one slider covering two very different quantities: how many
 * triangles the cage starts with, and how finely the volumetric grid samples.
 *
 * Derived rather than stored, so there is exactly one number to set and no way
 * for the two to disagree. Nothing else in the app may read
 * `values.cageResolution` — it does not exist.
 */
export function derivedSettings(values) {
	const detail = values.detail / 100;
	return {
		// 0–6 subdivision levels: 20 to 81,920 triangles. Linear, because
		// subdivision is already exponential in triangles.
		cageResolution: Math.round(detail * 6),

		/*
		 * 48–192 voxels along the longest axis, curved.
		 *
		 * The range and the curve are both deliberate, and a linear map over the
		 * solver's full 32–320 range is what they replaced. Memory here grows with
		 * the CUBE of this number: at the default Detail of 80, a linear map over
		 * that range produced a 272³ grid needing 463 MB — enough to take the tab
		 * down on a modest machine, for a control the user reasonably reads as
		 * "fairly detailed". The gamma keeps the middle of the slider in the tens
		 * of megabytes and puts the expensive end where it belongs, at the very
		 * top. 192 caps the peak near 105 MB.
		 *
		 * The solver still accepts up to 320 — this is the range the single
		 * Detail slider offers, not a limit on the method.
		 */
		voxelResolution: Math.round((48 + detail ** 1.6 * (192 - 48)) / 8) * 8,
	};
}

export const PARAMS = {
	/* ---------------------------------------------------------- method --- */

	method: {
		type: 'select',
		label: 'Method',
		default: METHOD_VACUUM,
		options: [
			{
				value: METHOD_VACUUM,
				label: 'Vacuum',
				hint: 'Pulls the cage down onto the model, like vacuum packing. Tight where the model holds it up, flat across the gaps in between. The one to start with.',
			},
			{
				value: METHOD_CONFORM,
				label: 'Conform',
				hint: 'Snaps every point of the cage straight onto the nearest surface, in one pass. Very fast, but it follows every crevice instead of spanning them.',
			},
			{
				value: METHOD_VOLUMETRIC,
				label: 'Volumetric',
				hint: 'Rebuilds the surface from a solid grid rather than a cage. Always watertight, and the only one that copes with models made of loose or overlapping parts. Slower, and it needs no cage.',
			},
		],
	},

	/* ----------------------------------------------------------- shape --- */

	cagePreset: {
		type: 'select',
		label: 'Shape',
		default: 'sphere',
		options: CAGE_PRESETS.map((p) => ({ value: p.id, label: p.label, hint: p.hint })),
	},

	/**
	 * The outcome buttons. Hidden for Conform — see the note below.
	 *
	 * "Wrap style", not "How tight": the four are not points on a spanning
	 * scale. Dip Shell and Food Wrap sit at opposite ends of Spanning yet both
	 * read as tight, differing in whether the sheet creases or stays smooth —
	 * which is a different question entirely. A heading that named one axis would be
	 * promising an ordering the buttons underneath do not form.
	 */
	fitPreset: {
		type: 'buttons',
		// Intentionally blank: the "Wrap style" group heading directly above is
		// this control's label. See the note on the group in SHRINK_GROUPS.
		label: '',
		default: 'foodwrap',
		options: [
			...FIT_PRESETS.map((p) => ({ value: p.id, label: p.label, hint: p.hint })),
			{
				value: FIT_CUSTOM,
				label: 'Custom',
				hint: 'Your own settings, from Advanced below.',
				// Never offered — it appears only once you have edited something
				// under Advanced, as a truthful readout rather than a choice.
				implicit: true,
			},
		],
		// Conform has no spanning to set: it snaps every point onto the nearest
		// surface, always, by definition. Offering four degrees of spanning for
		// a method with exactly one would be a lie told in buttons.
		when: { method: [METHOD_VACUUM, METHOD_VOLUMETRIC] },
	},

	/**
	 * One slider for what used to be two: cage subdivision on the mesh methods,
	 * grid resolution on the volumetric one. See derivedSettings.
	 */
	detail: {
		type: 'slider',
		label: 'Detail',
		// 80 lands on cage subdivision level 5 (20,480 triangles) and a 148-voxel
		// grid — the two values these were separately defaulted to before one
		// slider drove both.
		default: 80,
		min: 0, max: 100, step: 1,
		format: 'detail',
		hint: 'How fine the finished wrap is. The readout shows what you will actually get. More detail resolves smaller features and takes longer.',
	},

	cagePadding: {
		type: 'slider',
		label: 'Start gap',
		default: 0.15,
		min: 0, max: 1, step: 0.01,
		format: 'percent',
		hint: 'How far outside the model the cage starts. It has no effect on the finished wrap, only on how far it has to travel.',
	},

	/* ------------------------------------------------------------ tune --- */

	/*
	 * NAMED "SPANNING", NOT "TIGHTNESS", and the rename is the whole lesson of
	 * this parameter. It reads high = spans across hollows, low = sinks into
	 * them, which is exactly the axis the Wrap style buttons move along — this
	 * slider is their continuous form.
	 *
	 * It was labelled "Tightness", hinted "high reaches into every crevice", and
	 * did the exact opposite, which is what made the presets built on top of it
	 * come out backwards twice running.
	 *
	 * NOT "Stiffness": that is `tension` below, and the two are different
	 * things — tension is the nominal stiffness of the material, this is how the
	 * sheet is being driven. Naming this one Stiffness put two identically
	 * labelled sliders in the same panel.
	 *
	 * The key in the settings object is still `spanning` (see the note in
	 * solver/vacuum.js); renaming that too is worth doing and is deliberately
	 * not bundled into a wording change.
	 */
	spanning: {
		fromPreset: true,
		type: 'slider',
		label: 'Spanning',
		default: 0.45,
		min: 0, max: 1, step: 0.01,
		format: 'percent',
		when: { method: [METHOD_VACUUM] },
		hint: 'How much the wrap spans across hollows instead of sinking into them. Low sinks in and picks up every detail; high holds a smooth outline and bridges.',
	},

	/**
	 * ONE CONTROL FOR TWO PARAMETERS THAT ONLY MEAN ANYTHING TOGETHER.
	 *
	 * Spanning and Stiffness were two sliders, and they multiply: vacuum.js
	 * computes `tension * (FLOOR + spanning * (1 - FLOOR))`, so moving either one
	 * changes what the other does. Two independent-looking sliders for a pair
	 * that is not independent is what made this corner of the app so easy to get
	 * backwards — you cannot see an interaction by looking at two rows.
	 *
	 * `axes` names the parameters each direction drives. They keep their own
	 * declarations above: this is a second way to reach them, not a replacement,
	 * and `toSolverOptions` still reads them by name.
	 *
	 * `dangerBelowX` shades and clamps the left edge. Measured on the sample with
	 * tests/fit-map.mjs: below spanning 0.15 the wrap crumples at EVERY stiffness
	 * — 11.5% to 14.3% of edges folded past 120 degrees — while everything from
	 * 0.2 up stays under 1.5%. A slider could only reach that by dragging to the
	 * end; a pad puts it one click away, so it has to be fenced off.
	 *
	 * Presets appear as markers, at their real coordinates. They were briefly all
	 * at Stiffness 1.0 — a line rather than a cloud — because applyFitPreset
	 * pinned it there; now that each preset carries its own, they spread across
	 * the space they were actually found in.
	 */
	fitPad: {
		type: 'pad',
		label: 'Wrap behaviour',
		axes: { x: 'spanning', y: 'tension' },
		captions: { x: ['Sinks in', 'Skips over'], y: ['Slack', 'Stiff'] },
		dangerBelowX: 0.15,
		// Derived, never typed: retuning a preset moves its dot with it.
		presetMarkers: FIT_PRESETS.map((p) => ({ id: p.id, label: p.label, x: p.spanning, y: p.stiffness })),
		when: { method: [METHOD_VACUUM] },
		hint: 'Across: how much the sheet skips over hollows instead of sinking into them. Up: how stiff the material is. The dots are the wrap styles; drag anywhere for combinations they do not offer.',
	},

	iterations: {
		fromPreset: true,
		type: 'slider',
		label: 'Passes',
		default: 80,
		min: 5, max: 300, step: 5,
		when: { method: [METHOD_VACUUM] },
		hint: 'How long the wrap keeps settling. It stops early once it stops moving, so this is a ceiling rather than a cost.',
	},

	tension: {
		fromPreset: true,
		type: 'slider',
		label: 'Stiffness',
		default: 0.5,
		min: 0, max: 1, step: 0.01,
		format: 'percent',
		when: { method: [METHOD_VACUUM] },
		hint: 'How much the cage resists being stretched. Higher keeps it smooth and spanning; lower lets it follow detail. Spanning scales this up as you raise it.',
	},

	wrapMethod: {
		type: 'select',
		label: 'Projection',
		default: 'nearestSurface',
		options: [
			{ value: 'nearestSurface', label: 'Nearest surface', hint: 'Each point moves to the closest spot on the model. The straightforward choice.' },
			{ value: 'project', label: 'Ray', hint: 'Each point fires a ray and lands where it hits. Leaves points that hit nothing where they were.' },
			{ value: 'nearestVertex', label: 'Nearest corner', hint: "Snaps to the model's own corner points, giving a faceted, low-poly result." },
			{ value: 'targetNormal', label: 'Along normals', hint: "Follows the model's smooth surface direction. Cleaner than nearest surface, and slower." },
		],
		when: { method: [METHOD_CONFORM] },
	},

	snapMode: {
		type: 'select',
		label: 'Side',
		default: 'onSurface',
		options: [
			{ value: 'onSurface', label: 'Keep side', hint: 'Each point stays on whichever side of the surface it started.' },
			{ value: 'outside', label: 'Outside', hint: 'Every point ends up outside the model.' },
			{ value: 'inside', label: 'Inside', hint: 'Every point ends up inside the model.' },
		],
		when: { method: [METHOD_CONFORM] },
	},

	projectAxis: {
		type: 'select',
		label: 'Direction',
		default: 'normal',
		options: [
			{ value: 'normal', label: 'Inwards', hint: 'Straight in, along the cage\'s own surface direction.' },
			{ value: 'x', label: 'X axis' },
			{ value: 'y', label: 'Y axis' },
			{ value: 'z', label: 'Z axis' },
		],
		when: { method: [METHOD_CONFORM], wrapMethod: ['project'] },
		hint: 'Which way the rays are fired.',
	},


	gapBridging: {
		fromPreset: true,
		type: 'slider',
		label: 'Bridge gaps',
		default: 0.04,
		min: 0, max: 0.25, step: 0.005,
		relative: true,
		format: 'percent',
		when: { method: [METHOD_VOLUMETRIC] },
		hint: 'The widest gap the wrap spans instead of sinking into. Raise it to skip over slots and openings; too high and small features get swallowed.',
	},

	fieldSmoothing: {
		fromPreset: true,
		type: 'slider',
		label: 'Smoothing',
		default: 2,
		min: 0, max: 12, step: 1,
		when: { method: [METHOD_VOLUMETRIC] },
		hint: 'Rounds the result off. It also thins fine parts, so be sparing on anything delicate.',
	},

	shellThickness: {
		type: 'slider',
		label: 'Shell thickness',
		default: 0.01,
		min: 0.002, max: 0.1, step: 0.002,
		relative: true,
		format: 'percent',
		when: { method: [METHOD_VOLUMETRIC] },
		hint: 'Only used when the model is not solid. Its surfaces are given this thickness so there is something to wrap.',
	},

	/* ---------------------------------------------------------- finish --- */

	offset: {
		fromPreset: true,
		type: 'slider',
		label: 'Gap',
		default: 0,
		min: -0.05, max: 0.15, step: 0.002,
		relative: true,
		format: 'percent',
		hint: 'How far the wrap floats off the model surface. Zero means touching. Negative pulls it in tighter than contact, which is useful for a wrap you intend to 3D print.',
	},

	postSmooth: {
		fromPreset: true,
		type: 'slider',
		label: 'Polish',
		default: 2,
		min: 0, max: 20, step: 1,
		hint: 'Final smoothing pass. It keeps the volume, so raising it smooths the wrap rather than shrinking it away from the model.',
	},

	/* -------------------------------------------------------- material --- */

	material: {
		type: 'select',
		/*
		 * "Material type", not "Preset". Preset says only that somebody chose
		 * these in advance, which is true of most controls here and tells you
		 * nothing about what this one changes. The group heading carried the
		 * meaning and headings scan poorly, so the label now stands on its own.
		 *
		 * "Material", not "Wrapper material": the app says WRAP everywhere —
		 * Wrap cage, Wrap style, Wrap material, Wrap result — and a second word
		 * for the same object would read as a second concept.
		 */
		label: 'Material type',
		default: 'plastic',
		options: MATERIAL_PRESETS.map((m) => ({ value: m.id, label: m.label, hint: m.hint })),
		scope: 'view',
	},

	modelMaterial: {
		type: 'select',
		label: 'Model shading',
		default: 'original',
		options: [
			{ value: 'original', label: 'As imported', hint: "The model's own materials and textures, exactly as they came in the file." },
			{ value: 'clay', label: 'Plain clay', hint: 'A neutral grey, so the shape can be judged without texture detail getting in the way.' },
		],
		scope: 'view',
	},

	tint: {
		type: 'color',
		/*
		 * "Colour", not "Colour blend" — because it does not blend. materials.js
		 * does `material.color = tint || preset.color`: the chosen colour REPLACES
		 * the material's own outright, with nothing mixed and no ratio. Calling it
		 * a blend would promise a control that is not there.
		 *
		 * "Tint" was accurate in the paint sense and read as an effect rather than
		 * the object's colour, which is what people came here to set.
		 */
		label: 'Colour',
		// Empty means "use whatever the chosen material declares". Storing a
		// concrete colour here would make switching material silently keep the
		// previous one's tint, which reads as the preset not working.
		default: '',
		followsPreset: 'material',
		scope: 'view',
		hint: 'Colours the wrap. Changing material resets it to that material\'s own colour.',
	},

	wrapOpacity: {
		type: 'slider',
		label: 'Opacity',
		// A plain 0–100% control that starts fully opaque. It used to default to
		// a magic -1 meaning "inherit from the preset", which made the readout say
		// "preset" instead of a number and made the slider's own position a lie.
		default: 1,
		min: 0, max: 1, step: 0.01,
		format: 'percent',
		scope: 'view',
		hint: 'Fades the whole wrap out: 100% is solid, 0% is invisible. Separate from the material — Transparent plastic and Soap bubble are see-through at 100% because of how they refract light, which is a different thing.',
	},

	/* ---------------------------------------------------------- render --- */

	show: {
		/**
		 * One enum rather than a toggle per object: the three useful states are
		 * model / wrap / both, and a pair of independent toggles also expresses
		 * "neither", which is a blank viewport nobody wants.
		 */
		type: 'select',
		label: 'Show',
		default: 'both',
		options: [
			{ value: 'model', label: 'Model' },
			{ value: 'wrap', label: 'Wrap' },
			{ value: 'both', label: 'Both' },
		],
		scope: 'view',
		hint: 'Which of the two is on screen. Before a shrink, Wrap shows the cage.',
	},

	display: {
		type: 'select',
		label: 'Draw as',
		default: 'shaded',
		options: [
			{ value: 'shaded', label: 'Shaded' },
			{ value: 'both', label: 'Shaded + wire' },
			{ value: 'wireframe', label: 'Wireframe' },
		],
		scope: 'view',
		hint: 'Wireframe shows the triangles, which is how you judge whether the wrap has enough detail.',
	},

	environment: {
		type: 'select',
		label: 'Lighting',
		default: 'softStudio',
		options: ENVIRONMENTS.map((e) => ({ value: e.id, label: e.label, hint: e.hint })),
		scope: 'view',
	},

	envIntensity: {
		type: 'slider',
		label: 'Brightness',
		default: 1,
		min: 0, max: 3, step: 0.05,
		scope: 'view',
		hint: 'Overall strength of the lighting.',
	},

	envRotation: {
		type: 'slider',
		label: 'Rotation',
		default: 0,
		min: 0, max: 360, step: 1,
		format: 'degrees',
		scope: 'view',
		hint: 'Spins the lighting around the model, which moves the highlights without moving the camera.',
	},

	loadHdr: {
		/**
		 * Not a value — a button. Declared here anyway so that "every control in
		 * the panel comes from this file" stays true; the handler is supplied by
		 * main.js against the `action` key, so this file still describes without
		 * doing.
		 */
		type: 'action',
		label: 'Load your own .hdr…',
		action: 'loadHdr',
		default: null,
		scope: 'view',
		hint: 'Use a real captured environment instead of a generated one. The file is read in this tab and stays on your machine.',
	},

	/**
	 * Re-run automatically when a setting changes.
	 *
	 * Deliberately NOT live-during-drag. A Vacuum solve is about a second and a
	 * Volumetric one several, so recomputing on every pixel of slider travel
	 * would queue dozens of solves and make the drag itself stutter. It fires
	 * once you let go, which is the moment you actually want to see the result.
	 *
	 * `scope: 'app'` keeps it out of the solver options — it changes when a
	 * shrink happens, never what the shrink does.
	 */
	autoRun: {
		type: 'toggle',
		label: 'Update automatically',
		default: false,
		scope: 'app',
		hint: 'Re-runs the shrink whenever you change a setting, as soon as you let go of the control. Handy for Vacuum and Conform; Volumetric can take several seconds a time.',
	},

	/**
	 * Whether the saved file carries the model as well as the wrap.
	 *
	 * Wrap only is the default because it is what the tool is for, and because
	 * the model is already on the user's disk — a file that silently doubled in
	 * size to hand back something they supplied would be a poor default.
	 *
	 * Listed BEFORE the format on purpose: what is in the file is a bigger
	 * decision than how it is encoded, and it changes which formats are a
	 * sensible pick (see the hint on `exportFormat`).
	 */
	exportContents: {
		type: 'select',
		label: 'Include',
		default: 'wrap',
		options: [
			{ value: 'wrap', label: 'Wrap only' },
			{ value: 'wrapAndModel', label: 'Wrap and model' },
		],
		scope: 'view',
		hint: 'Wrap and model keeps the two aligned in one file, so the wrap can be checked against what it was made from. The model is written exactly as it sits on screen, including its pose.',
	},

	exportFormat: {
		type: 'select',
		label: 'Format',
		default: 'glb',
		options: [
			{ value: 'glb', label: 'GLB — glTF Binary' },
			{ value: 'obj', label: 'OBJ — Wavefront' },
			{ value: 'stl', label: 'STL — Stereolithography' },
		],
		scope: 'view',
		hint: 'GLB keeps everything in one file and is the safest choice, and the only one that carries the model’s materials and textures. OBJ is text and opens anywhere. STL is geometry only, for 3D printing.',
	},

	background: {
		type: 'select',
		label: 'Background',
		// Mid grey by default and deliberately independent of the lighting: a
		// studio environment lighting the model does not imply a studio backdrop
		// behind it, and a neutral grey is the only background against which both
		// white and black wraps show their edges.
		default: 'midGrey',
		options: BACKGROUNDS.map((b) => ({ value: b.id, label: b.label })),
		scope: 'view',
		hint: 'What sits behind the model. Separate from the lighting on purpose — a studio light does not have to mean a studio backdrop.',
	},
};

/* ------------------------------------------------------------------------ *
 * Panel layout
 * ------------------------------------------------------------------------ */

/**
 * The left panel: the shrink, and nothing else.
 *
 * The four steps are the workflow, and their names are the four verbs of it —
 * bring a model in, get it ready, run it, take it away. "Prepare" rather than
 * "Settings" on purpose: it is a step you perform, not a drawer you open, and
 * naming it as an action keeps the column reading as a sequence.
 *
 * Anything that does not move that sequence forward belongs in the right panel.
 */
export const STEPS = [
	{ id: 'load', step: 1, label: 'Load model' },
	{ id: 'prepare', step: 2, label: 'Prepare wrap' },
	{ id: 'process', step: 3, label: 'Process' },
	{ id: 'download', step: 4, label: 'Download' },
];

/**
 * Groups inside step 2, in the order the shrink actually happens:
 * pick a method, pick the shape it starts from, tune the pull, finish it off.
 *
 * `open` is the initial state. A group whose `when` fails disappears rather
 * than sitting there doing nothing.
 */
/**
 * Shown above the groups, not inside one.
 *
 * Method used to sit in a collapsible group of its own called "Method",
 * containing a single control also called "Method" — a heading and its only
 * child saying the same word, which reads as a mistake. It is the one decision
 * that changes what every group below it contains, so it belongs above them all
 * as a plain control.
 */
export const LEAD_PARAMS = ['method'];

export const SHRINK_GROUPS = [
	{
		id: 'shape',
		label: 'Wrap cage',
		open: true,
		params: ['cagePreset', 'cagePadding'],
		// Volumetric derives its surface from a grid rather than from a cage,
		// so these genuinely do nothing for it. Hiding the group is more
		// honest than leaving controls that quietly have no effect.
		when: { method: [METHOD_VACUUM, METHOD_CONFORM] },
	},
	{
		id: 'fit',
		label: 'Wrap style',
		open: true,
		/*
		 * FOUR BUTTONS AND NOTHING ELSE. Detail and Gap used to sit here too, and
		 * moved down to Advanced: someone meeting this app does not need to
		 * choose a triangle budget or a standoff distance to get a good wrap,
		 * they need to pick what it should look like and press the button. Both
		 * still work exactly as before, one fold away.
		 *
		 * `fitPreset` carries no label of its own — this heading is its label.
		 * That only works while it is ALONE in this group; add a second control
		 * and give it its label back, or the new row will be the only one
		 * captioned and the buttons will look like they belong to it.
		 */
		params: ['fitPreset'],
	},
	{
		id: 'advanced',
		label: 'Advanced',
		open: false,
		// The machinery, still reachable and still complete — just not in the way.
		// Most of these are conditional on their own method, so opening Advanced
		// shows only what the current method actually uses; Detail and Gap apply
		// to all three and so are always here.
		// `spanning` and `tension` are NOT listed: fitPad drives both, and listing
		// them here as well would put two controls on one value. They still exist
		// in PARAMS — the solver reads them, presets write them, and the pad
		// names them in its `axes`.
		params: [
			'detail', 'offset',
			'fitPad', 'iterations',
			'wrapMethod', 'snapMode', 'projectAxis',
			'gapBridging', 'fieldSmoothing', 'shellThickness',
			'postSmooth',
		],
	},
];

/**
 * The right panel, top to bottom. ONE column, no tabs.
 *
 * Tabs were tried and removed: Look held a single group, so half the panel was
 * an empty tab and the other half was a click away. In one column the wrap's
 * appearance sits at the top where it is reached for after every run, and the
 * readings follow underneath — which is also the order they become relevant in.
 *
 * The reading sections (Wrap result, Imported model, Model textures) are built
 * from data in ui/results.js and ui/inspector.js and live in index.html; only
 * this one comes from parameters.
 *
 * Everything about the SCENE — lighting, backdrop, how the model is shaded — is
 * in the viewport's Render popover instead, where you are already looking when
 * you change it. Those controls exist in exactly one place; duplicating them
 * here would be two switches for one light.
 */
export const LOOK_GROUPS = [
	{
		id: 'material',
		label: 'Wrap material',
		open: true,
		params: ['material', 'tint', 'wrapOpacity'],
	},
];

/**
 * The viewport's Render popover: everything about the 3D scene itself.
 *
 * Deliberately NOT in a side panel. You judge lighting and backdrop by looking
 * at the model, so the controls belong over the model.
 */
export const RENDER_GROUPS = [
	{
		id: 'lighting',
		label: 'Lighting',
		open: true,
		params: ['environment', 'envIntensity', 'envRotation', 'loadHdr'],
	},
	{
		id: 'scene',
		label: 'Scene',
		open: true,
		params: ['background', 'modelMaterial'],
	},
];

/** Step 4. One format, one button — see the Download section in index.html. */
export const PROCESS_PARAMS = ['autoRun'];

export const DOWNLOAD_PARAMS = ['exportContents', 'exportFormat'];

/** A fresh values object with every parameter at its default. */
export function defaultValues() {
	const values = {};
	for (const [id, param] of Object.entries(PARAMS)) values[id] = param.default;

	/*
	 * THE DEFAULT PRESET MUST ACTUALLY BE APPLIED, not merely selected.
	 *
	 * Without this the app booted with the default preset lit while every
	 * parameter that preset writes still held its own raw default — Stiffness at
	 * 0.5 where the preset sets its own. The buttons named a preset the settings
	 * were not in, and the very first run produced something no preset would.
	 *
	 * It survived because nothing could show the disagreement: the sliders read
	 * out their own values, correctly, and no one had a reason to check them
	 * against the lit button. The 2D pad drew the cursor and the preset markers
	 * in one picture and it was obvious immediately.
	 *
	 * Deriving here rather than hand-syncing the individual defaults, so that
	 * retuning a preset cannot leave the boot state behind.
	 */
	applyFitPreset(values, values.fitPreset);
	return values;
}

/**
 * Should a control be shown, given the current values?
 *
 * `when` is a plain object of id -> allowed values rather than a predicate
 * function so that the condition can be read, logged and tested without being
 * executed. Every listed key must match for the control to appear.
 */
export function isVisible(spec, values) {
	if (!spec?.when) return true;
	for (const [id, allowed] of Object.entries(spec.when)) {
		if (!allowed.includes(values[id])) return false;
	}
	return true;
}

/**
 * Turn UI values into the options object a solver expects, converting every
 * `relative: true` parameter from a fraction of model size into world units.
 *
 * This is the ONLY place that conversion happens. If you find yourself
 * multiplying by model size inside a solver, the parameter is missing its
 * `relative` flag here.
 */
export function toSolverOptions(values, modelDiameter) {
	const out = {};
	for (const [id, param] of Object.entries(PARAMS)) {
		// Any scope at all means the parameter is about the app or its appearance,
		// never about what the solver computes.
		if (param.scope) continue;
		const value = values[id];
		out[id] = param.relative ? value * modelDiameter : value;
	}
	// The two resolutions are derived from the single Detail slider, not stored.
	// Merged last so they cannot be shadowed by a stale stored value.
	return { ...out, ...derivedSettings(values) };
}
