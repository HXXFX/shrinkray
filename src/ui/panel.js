/**
 * Builds the control panel from src/config/settings.js.
 *
 * NOTHING IN HERE KNOWS WHAT ANY PARTICULAR SETTING IS. Every control, its
 * range, its label, its hint and the conditions under which it appears come
 * from the declaration. Adding a parameter must never mean editing this file —
 * if it does, the declaration is missing something and the fix belongs there.
 *
 * Entry point for a new control *type* (a vector, a curve): CONTROL_BUILDERS.
 */

import {
	PARAMS, isVisible, applyFitPreset, derivedSettings,
	FIT_CUSTOM, METHOD_VOLUMETRIC,
} from '../config/settings.js';
import { findCagePreset } from '../config/presets.js';
import { planShrinkGrid } from '../geom/sdf.js';
import { formatCount } from './log.js';

/**
 * Readout formatters. `context` carries whatever the app knows that a
 * formatter might need — currently the loaded model's bounds, so the voxel and
 * triangle-count readouts can report real numbers rather than ratios.
 */
const FORMATTERS = {
	percent: (value) => `${Math.round(value * 100)}%`,
	degrees: (value) => `${Math.round(value)}°`,


	/**
	 * What one Detail slider actually buys, which is a different quantity per
	 * method. Showing the real figure is the whole reason the control can be
	 * called "Detail" instead of "Grid detail" or "Cage subdivision": you do not
	 * need to know what is underneath if you can see the result.
	 */
	detail: (value, values, context) => {
		const { cageResolution, voxelResolution } = derivedSettings(values);
		if (values.method !== METHOD_VOLUMETRIC) {
			return `${formatCount(findCagePreset(values.cagePreset).triangles(cageResolution))} tris`;
		}
		if (!context.bounds) return `${voxelResolution} voxels`;
		const diameter = context.bounds.radius * 2;
		const plan = planShrinkGrid(context.bounds, {
			resolution: voxelResolution,
			gapBridging: values.gapBridging * diameter,
			offset: values.offset * diameter,
		});
		return `${plan.dims.join('×')} · ${plan.megabytes.toFixed(0)} MB`;
	},

};

function defaultFormat(value, param) {
	if (Number.isInteger(param.step) && Number.isInteger(value)) return String(value);
	const decimals = param.step >= 0.01 ? 2 : 3;
	return value.toFixed(decimals);
}

const CONTROL_BUILDERS = {
	slider(id, param, panel) {
		const input = document.createElement('input');
		input.type = 'range';
		input.id = `param-${id}`;
		input.min = param.min;
		input.max = param.max;
		input.step = param.step;
		input.addEventListener('input', () => panel._set(id, Number(input.value)));
		return {
			element: input,
			apply(value) {
				input.value = String(value);
				// Drives the filled portion of the track. Doing it with a custom
				// property rather than a second element keeps one source of truth
				// for where the fill ends.
				const range = param.max - param.min;
				const fraction = range > 0 ? (value - param.min) / range : 0;
				input.style.setProperty('--fill', `${(fraction * 100).toFixed(2)}%`);
			},
		};
	},

	/**
	 * A 2D field driving two parameters at once — see the fitPad declaration.
	 *
	 * SVG rather than canvas: the preset markers are real elements, so they can
	 * carry a title, take focus and be styled from the stylesheet like anything
	 * else. A canvas would have to reimplement all three.
	 *
	 * The viewBox is 400x300 and the CSS box is 4/3, so the default
	 * preserveAspectRatio leaves the scale uniform. Do not switch it to `none`
	 * to "fill the width" — it stretches the dots into ellipses.
	 */
	pad(id, param, panel) {
		const NS = 'http://www.w3.org/2000/svg';
		const W = 400, H = 300, PAD = 14;          // PAD keeps edge dots on-canvas
		const minX = param.dangerBelowX ?? 0;

		const wrap = document.createElement('div');
		wrap.className = 'pad';

		const svg = document.createElementNS(NS, 'svg');
		svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
		svg.id = `param-${id}`;
		svg.tabIndex = 0;
		svg.setAttribute('role', 'application');
		svg.setAttribute('aria-label', param.label);

		const toPx = (x, y) => [
			PAD + x * (W - PAD * 2),
			H - PAD - y * (H - PAD * 2),
		];
		const fromPx = (px, py) => [
			(px - PAD) / (W - PAD * 2),
			1 - (py - PAD) / (H - PAD * 2),
		];

		const add = (tag, attrs, cls) => {
			const el = document.createElementNS(NS, tag);
			for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
			if (cls) el.setAttribute('class', cls);
			svg.appendChild(el);
			return el;
		};

		add('rect', { x: 0, y: 0, width: W, height: H, rx: 6 }, 'pad-bg');

		// The measured crumple zone, fenced off rather than merely discouraged.
		if (minX > 0) {
			const [dx] = toPx(minX, 0);
			add('rect', { x: 0, y: 0, width: dx, height: H }, 'pad-danger');
		}
		for (let i = 1; i < 4; i++) {
			const [gx] = toPx(i / 4, 0);
			const [, gy] = toPx(0, i / 4);
			add('line', { x1: gx, y1: 0, x2: gx, y2: H }, 'pad-grid');
			add('line', { x1: 0, y1: gy, x2: W, y2: gy }, 'pad-grid');
		}

		const markers = (param.presetMarkers ?? []).map((m) => {
			const [mx, my] = toPx(m.x, m.y);
			const dot = add('circle', { cx: mx, cy: my, r: 5 }, 'pad-marker');
			const title = document.createElementNS(NS, 'title');
			title.textContent = m.label;
			dot.appendChild(title);
			// Selects the PRESET, not its coordinates. Writing the raw values
			// would land on exactly the same point and then flip the buttons to
			// Custom, so clicking a marker would report you were not on it.
			dot.addEventListener('pointerdown', (event) => {
				event.stopPropagation();
				panel._set('fitPreset', m.id);
			});
			return dot;
		});

		const cross = add('g', {}, 'pad-cursor');
		const crossH = document.createElementNS(NS, 'line');
		const crossV = document.createElementNS(NS, 'line');
		const knob = document.createElementNS(NS, 'circle');
		knob.setAttribute('r', 7);
		cross.append(crossH, crossV, knob);

		const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
		const round = (v) => Math.round(v * 100) / 100;

		function commit(x, y) {
			panel._setMany([
				[param.axes.x, round(clamp(x, minX, 1))],
				[param.axes.y, round(clamp(y, 0, 1))],
			]);
		}

		function pointerTo(event) {
			const box = svg.getBoundingClientRect();
			const px = ((event.clientX - box.left) / box.width) * W;
			const py = ((event.clientY - box.top) / box.height) * H;
			commit(...fromPx(px, py));
		}

		// The value moves FIRST, and capture is attempted after. Capture only
		// exists so a drag can continue outside the box; it is not a precondition
		// for registering a click, and setPointerCapture throws outright for a
		// pointer id it does not know about — which silently swallowed the click
		// when it ran first.
		let dragging = false;
		svg.addEventListener('pointerdown', (event) => {
			dragging = true;
			svg.focus();
			pointerTo(event);
			try { svg.setPointerCapture(event.pointerId); } catch { /* drag stays inside */ }
		});
		svg.addEventListener('pointermove', (event) => {
			if (dragging) pointerTo(event);
		});
		const endDrag = (event) => {
			dragging = false;
			try { svg.releasePointerCapture(event.pointerId); } catch { /* never captured */ }
		};
		svg.addEventListener('pointerup', endDrag);
		svg.addEventListener('pointercancel', endDrag);

		// Keyboard, because a drag surface that cannot be reached without a
		// pointer is not reachable at all for some people.
		svg.addEventListener('keydown', (event) => {
			const step = event.shiftKey ? 0.1 : 0.02;
			const dx = { ArrowLeft: -step, ArrowRight: step }[event.key] ?? 0;
			const dy = { ArrowDown: -step, ArrowUp: step }[event.key] ?? 0;
			if (!dx && !dy) return;
			event.preventDefault();
			commit(panel.values[param.axes.x] + dx, panel.values[param.axes.y] + dy);
		});

		// Captions outside the SVG, so they are real text at real sizes rather
		// than glyphs scaled by the viewBox.
		const caption = (text, cls) => {
			const el = document.createElement('span');
			el.className = cls;
			el.textContent = text;
			return el;
		};
		wrap.append(
			caption(param.captions.y[1], 'pad-cap pad-cap-top'),
			svg,
			caption(param.captions.y[0], 'pad-cap pad-cap-bottom'),
			caption(param.captions.x[0], 'pad-cap pad-cap-left'),
			caption(param.captions.x[1], 'pad-cap pad-cap-right'),
		);

		return {
			element: wrap,
			apply(_value, values) {
				const x = values[param.axes.x] ?? 0;
				const y = values[param.axes.y] ?? 0;
				const [px, py] = toPx(clamp(x, 0, 1), clamp(y, 0, 1));
				crossH.setAttribute('x1', 0); crossH.setAttribute('x2', W);
				crossH.setAttribute('y1', py); crossH.setAttribute('y2', py);
				crossV.setAttribute('y1', 0); crossV.setAttribute('y2', H);
				crossV.setAttribute('x1', px); crossV.setAttribute('x2', px);
				knob.setAttribute('cx', px);
				knob.setAttribute('cy', py);
				svg.setAttribute('aria-valuetext',
					`${param.captions.x[1]} ${Math.round(x * 100)}%, `
					+ `${param.captions.y[1]} ${Math.round(y * 100)}%`);
				for (const dot of markers) {
					const near = Math.abs(Number(dot.getAttribute('cx')) - px) < 3
						&& Math.abs(Number(dot.getAttribute('cy')) - py) < 3;
					dot.classList.toggle('is-current', near);
				}
			},
			readoutFor(_value, values) {
				return `${Math.round((values[param.axes.x] ?? 0) * 100)}% · `
					+ `${Math.round((values[param.axes.y] ?? 0) * 100)}%`;
			},
		};
	},

	select(id, param, panel) {
		const select = document.createElement('select');
		select.id = `param-${id}`;
		for (const option of param.options) {
			const element = document.createElement('option');
			element.value = option.value;
			element.textContent = option.label;
			if (option.hint) element.title = option.hint;
			select.appendChild(element);
		}
		select.addEventListener('change', () => panel._set(id, select.value));
		return {
			element: select,
			apply(value) { select.value = value; },
			// The hint under a select follows the chosen option, so the panel
			// explains what is selected rather than what the control is for.
			hintFor(value) {
				return param.options.find((o) => o.value === value)?.hint ?? param.hint;
			},
		};
	},

	color(id, param, panel) {
		const input = document.createElement('input');
		input.type = 'color';
		input.id = `param-${id}`;
		input.addEventListener('input', () => panel._set(id, input.value));
		return {
			element: input,
			apply(value, values, context) {
				// An empty value means "inherit from the preset"; show what the
				// preset actually resolves to rather than a stale or black swatch.
				input.value = value || context.resolvedTint || '#ffffff';
			},
		};
	},

	/**
	 * A button rather than a value. The declaration names an `action` key and
	 * the app supplies the handler, so settings.js can describe every control in
	 * the panel without importing any behaviour.
	 */
	action(id, param, panel) {
		const button = document.createElement('button');
		button.className = 'button';
		button.type = 'button';
		button.id = `param-${id}`;
		button.style.width = '100%';
		button.textContent = param.label;
		button.addEventListener('click', () => {
			const handler = panel.actions[param.action];
			if (handler) handler();
			else console.warn(`No handler registered for panel action "${param.action}"`);
		});
		return {
			element: button,
			ownLabel: true,   // the button's own text is the label
			apply() {},
		};
	},

	/**
	 * A row of mutually exclusive buttons — outcomes you pick, rather than a
	 * value you dial. Used for the fit presets, where the whole point is that
	 * you choose a result and the app works out the numbers.
	 *
	 * Options marked `implicit` are rendered only while selected: "Custom" is a
	 * truthful readout of "you have edited this by hand", never something you
	 * can choose.
	 */
	buttons(id, param, panel) {
		const row = document.createElement('div');
		row.className = 'buttonset';
		const made = [];

		for (const option of param.options) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'segment';
			button.textContent = option.label;
			button.dataset.value = option.value;
			if (option.hint) panel.tooltip?.attach(button, option.hint);
			button.addEventListener('click', () => panel._set(id, option.value));
			row.append(button);
			made.push({ button, option });
		}

		return {
			element: row,
			apply(value) {
				for (const { button, option } of made) {
					button.setAttribute('aria-pressed', String(option.value === value));
					button.hidden = Boolean(option.implicit) && option.value !== value;
				}
			},
			hintFor(value) {
				return param.options.find((o) => o.value === value)?.hint ?? param.hint;
			},
		};
	},

	toggle(id, param, panel) {
		const label = document.createElement('label');
		label.className = 'toggle';
		const text = document.createElement('span');
		text.className = 'control-label';
		text.textContent = param.label;
		const input = document.createElement('input');
		input.type = 'checkbox';
		input.id = `param-${id}`;
		const track = document.createElement('span');
		track.className = 'toggle-track';
		label.append(text, input, track);
		input.addEventListener('change', () => panel._set(id, input.checked));
		return {
			element: label,
			ownLabel: true,   // the toggle draws its own label inside the row
			apply(value) { input.checked = Boolean(value); },
		};
	},
};

export class Panel {
	/**
	 * @param {object} values mutated in place as the user changes things
	 * @param {(id:string, value:any, values:object)=>void} onChange
	 * @param {Record<string, Function>} actions handlers for `type: 'action'`
	 *   controls, keyed by their declared `action`
	 * @param {import('./tooltip.js').Tooltip} tooltip shared, one per page
	 */
	constructor(values, onChange, actions = {}, tooltip = null) {
		this.values = values;
		this.onChange = onChange;
		this.actions = actions;
		this.tooltip = tooltip;
		this.context = {};
		this.controls = new Map();
		this.groups = [];
	}

	/** Extra information formatters may read. Triggers a refresh. */
	setContext(context) {
		this.context = { ...this.context, ...context };
		this.refresh();
	}

	/** Build the given parameters into `container`. */
	mount(container, paramIds) {
		for (const id of paramIds) {
			const param = PARAMS[id];
			if (!param) throw new Error(`Panel asked for unknown parameter "${id}"`);

			const builder = CONTROL_BUILDERS[param.type];
			if (!builder) throw new Error(`No builder for control type "${param.type}"`);

			const row = document.createElement('div');
			row.className = 'control';

			const control = builder(id, param, this);

			let readout = null;
			// An empty `label` means the group heading already names this control,
			// so drawing one would stack two headings on a single row. Only safe
			// for a control that is alone in its group — anywhere else the row
			// becomes anonymous.
			if (!control.ownLabel && param.label) {
				const head = document.createElement('div');
				head.className = 'control-head';

				const label = document.createElement('label');
				label.className = 'control-label';
				label.textContent = param.label;
				label.htmlFor = `param-${id}`;
				head.appendChild(label);

				// Sliders get one by type; anything else earns one by supplying a
				// readoutFor, which is how a control over several values says what
				// it is currently showing.
				if (param.type === 'slider' || control.readoutFor) {
					readout = document.createElement('span');
					readout.className = 'control-readout';
					head.appendChild(readout);
				}
				row.appendChild(head);
			}

			row.appendChild(control.element);
			container.appendChild(row);

			// The description lives in the shared tooltip rather than under the
			// control. Attached to the whole row, so hovering the label, the
			// slider or the readout all reveal it.
			if (this.tooltip && (param.hint || control.hintFor)) {
				this.tooltip.attach(row, param.hint ?? '');
			}

			this.controls.set(id, { param, control, row, readout });
		}
		this.refresh();
	}

	/**
	 * Build a set of collapsible groups into `container`.
	 *
	 * Uses native <details>/<summary> rather than a hand-rolled disclosure. That
	 * gets keyboard operation, the correct ARIA expanded state and find-in-page
	 * reaching collapsed content for free — all things a div with a click
	 * handler has to reimplement and usually does not.
	 */
	mountGroups(container, groups) {
		for (const group of groups) {
			const details = document.createElement('details');
			details.className = 'group';
			details.open = Boolean(group.open);

			const summary = document.createElement('summary');
			summary.className = 'group-summary';

			const name = document.createElement('span');
			name.className = 'group-name';
			name.textContent = group.label;

			// Shown only while collapsed: an expanded group already shows what is
			// in it, so the number would just be noise sitting next to the answer.
			const count = document.createElement('span');
			count.className = 'group-count';

			summary.append(name, count);
			details.append(summary);

			const body = document.createElement('div');
			body.className = 'group-body';
			details.append(body);
			container.append(details);

			this.mount(body, group.params);
			this.groups.push({ element: details, spec: group, count, params: group.params });
			details.addEventListener('toggle', () => this.refresh());
		}
		this.refresh();
	}

	/** Register a whole section so it can hide when none of it applies. */
	registerGroup(element, spec) {
		this.groups.push({ element, spec });
	}

	/**
	 * Set several parameters as one edit.
	 *
	 * A 2D control moves both its axes on every pointermove, and routing that
	 * through _set twice would rebuild and re-notify the whole panel twice per
	 * frame — and briefly leave the values half-updated, which any listener
	 * reading both would see. One refresh, one onChange, at the end.
	 */
	_setMany(entries) {
		for (const [id, value] of entries) this._apply(id, value);
		this.refresh();
		const [lastId, lastValue] = entries[entries.length - 1];
		this.onChange(lastId, lastValue, this.values);
	}

	_set(id, value) {
		this._apply(id, value);
		this.refresh();
		this.onChange(id, value, this.values);
	}

	/** The value write and its knock-on effects, without the redraw. */
	_apply(id, value) {
		this.values[id] = value;

		// A parameter marked `followsPreset` is an override of something a preset
		// already decides. When that preset changes, the override has to go back
		// to "inherit" — otherwise switching material silently keeps the previous
		// material's tint and the presets look broken.
		for (const [otherId, param] of Object.entries(PARAMS)) {
			if (param.followsPreset === id) this.values[otherId] = param.default;
		}

		// Picking a fit preset writes the raw solver parameters; editing one of
		// those raw parameters by hand flips the buttons to Custom. The buttons
		// never claim credit for values they did not set.
		if (id === 'fitPreset') applyFitPreset(this.values, value);
		else if (PARAMS[id]?.fromPreset) this.values.fitPreset = FIT_CUSTOM;
	}

	/** Re-apply every value, visibility rule and readout. */
	refresh() {
		for (const [id, entry] of this.controls) {
			const { param, control, row, readout } = entry;
			const value = this.values[id];

			// Applied BEFORE the visibility check, not after. A hidden control
			// still has to track its value, or a parameter changed while it was
			// out of view (a fit preset writing Bridge gaps, say) shows the old
			// number the moment the control reappears.
			control.apply(value, this.values, this.context);

			const visible = isVisible(param, this.values);
			row.hidden = !visible;
			if (!visible) continue;

			if (readout) {
				const formatter = FORMATTERS[param.format];
				if (control.readoutFor) {
					readout.textContent = control.readoutFor(value, this.values);
				} else {
					readout.textContent = formatter
						? formatter(value, this.values, this.context)
						: defaultFormat(value, param);
				}
			}

			// A select's description follows the chosen option, so the tooltip
			// explains what is selected rather than what the control is for.
			if (this.tooltip && control.hintFor) {
				this.tooltip.update(row, control.hintFor(value));
			}
		}

		for (const entry of this.groups) {
			const { element, spec, count, params } = entry;
			const groupVisible = isVisible(spec, this.values);

			// A group whose every control is conditionally hidden is an empty
			// disclosure that expands to nothing. Hide the group itself instead.
			const visibleParams = params
				? params.filter((id) => isVisible(PARAMS[id], this.values)).length
				: 1;

			element.hidden = !groupVisible || visibleParams === 0;
			if (count) count.textContent = element.open ? '' : String(visibleParams);
		}
	}

	/** Put every parameter back to its declared default. */
	reset(scope = null) {
		for (const [id, param] of Object.entries(PARAMS)) {
			if (scope && param.scope !== scope) continue;
			if (!scope && param.scope === 'view') continue;
			this.values[id] = param.default;
		}
		this.refresh();
		this.onChange(null, null, this.values);
	}
}
