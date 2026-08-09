/**
 * Shrink Ray — application wiring.
 *
 * This file connects things; it should not contain algorithms, geometry or
 * styling decisions. If you are looking for:
 *
 *   what a control is, says and does -> src/config/settings.js
 *   which panel a control lands in   -> SHRINK_GROUPS / SCENE_GROUPS there
 *   how the shrinkwrap works         -> src/solver/{vacuum,conform,volumetric}.js
 *   the maths underneath             -> src/geom/
 *   how it looks                     -> styles/tokens.css
 *   the model / texture readout      -> src/ui/inspector.js
 *   the log and findings drawer      -> src/ui/drawer.js
 */

import { Viewport } from './viewport/viewport.js';
import { geometryFromArrays } from './viewport/convert.js';
import { SolverClient } from './solver/client.js';
import { Panel } from './ui/panel.js';
import { Tooltip } from './ui/tooltip.js';
import { Log, formatCount, formatDuration, formatBytes } from './ui/log.js';
import { Results, buildFindings } from './ui/results.js';
import { Inspector } from './ui/inspector.js';
import { Drawer, TAB_FINDINGS, TAB_LOG } from './ui/drawer.js';
import { installDropzone } from './ui/dropzone.js';
import { loadModelFile, loadSample, SUPPORTED_LABEL, SUPPORTED_ACCEPT } from './io/load.js';
import { exportWrap } from './io/export.js';
import {
	PARAMS, LEAD_PARAMS, SHRINK_GROUPS, LOOK_GROUPS, RENDER_GROUPS, PROCESS_PARAMS, DOWNLOAD_PARAMS,
	defaultValues, toSolverOptions, derivedSettings, METHOD_VOLUMETRIC,
} from './config/settings.js';
import { findMaterialPreset } from './config/materials.js';
import { CUSTOM_ENVIRONMENT_ID } from './config/environments.js';
import { SITE } from './config/site.js';

const $ = (id) => document.getElementById(id);

/** Milliseconds to wait after the last shape-affecting change before rebuilding. */
const CAGE_REBUILD_DELAY = 160;

/**
 * How long after the last change an automatic re-run fires.
 *
 * Long enough that releasing one slider and reaching for the next does not
 * start a solve you are about to invalidate, short enough to feel like a
 * response rather than a timeout.
 */
const AUTO_RUN_DELAY = 320;

/**
 * Above this, an export that included the model says why it is so big.
 *
 * 64 MB is chosen to sit well clear of any wrap-only file — the densest of
 * those measured under 2 MB — so the note only ever fires on the texture cost
 * it is actually describing, never on geometry.
 */
const LARGE_EXPORT_WARNING_BYTES = 64 * 1024 * 1024;

class App {
	constructor() {
		this.values = defaultValues();
		this.modelName = null;
		this.modelStats = null;
		this.modelSource = null;
		this.wrapGeometry = null;
		this.cageRebuildTimer = null;
		this.running = false;

		this.tooltip = new Tooltip();

		this.log = new Log({
			listElement: $('log'),
			statusElement: $('status-text'),
			statusDot: $('status-dot'),
			progressElement: $('progress'),
			progressFill: $('progress-fill'),
			progressText: $('progress-text'),
			progressPercent: $('progress-percent'),
		});

		this.drawer = new Drawer({
			drawer: $('drawer'),
			logButton: $('log-toggle'),
			findingsButton: $('findings-toggle'),
			findingsCount: $('findings-count'),
			logPanel: $('panel-log'),
			findingsPanel: $('panel-findings'),
			findingsBody: $('findings-body'),
			logBody: $('log'),
		});

		this.results = new Results($('section-result'));
		this.inspector = new Inspector({
			modelBody: $('model-info'),
			textureBody: $('texture-info'),
			textureCount: $('texture-count'),
		});

		// The brand pink is read from CSS rather than repeated here, so the
		// wireframe and wrap-cage colours in the 3D view cannot drift from
		// the rest of the interface.
		const accent = getComputedStyle(document.documentElement)
			.getPropertyValue('--pink').trim() || '#ff2d95';

		this.viewport = new Viewport($('canvas-host'), { accentColor: accent });
		this.solver = new SolverClient((fraction, label) => this.log.update(fraction, label));

		this.panel = new Panel(
			this.values,
			(id) => this.onSettingChanged(id),
			{ loadHdr: () => this.promptForHdr() },
			this.tooltip,
		);

		this.buildPanels();
		this.bindChrome();
		this.applyViewSettings();
		this.applyMaterial();
		this.syncMethodNotes();
	}

	/* ------------------------------------------------------------ startup */

	async start() {
		this.log.write(`${SITE.name} ready. ${SITE.privacy}`, 'muted');
		try {
			// Open on something working rather than on an empty state, so the app
			// lands on a finished-looking result and every control has something
			// to act on immediately.
			const { mesh, object, name, source } = await loadSample();
			await this.adoptModel(mesh, object, name, source, { isSample: true });
		} catch (error) {
			this.log.write(`Could not load the bundled sample: ${error.message}`, 'warn');
			this.log.write(`Drop a model onto the view to begin. ${SUPPORTED_LABEL}`, 'muted');
			this.log.setStatus('No model loaded', 'error');
		}

		$('boot').hidden = true;
		// Tells the inline watchdog in index.html to stand down.
		window.dispatchEvent(new Event('shrinkray:ready'));
	}

	/* --------------------------------------------------------------- panel */

	buildPanels() {
		this.panel.mount($('lead-controls'), LEAD_PARAMS);
		this.panel.mountGroups($('shrink-groups'), SHRINK_GROUPS);
		this.panel.mountGroups($('look-groups'), LOOK_GROUPS);
		// Scene controls live over the scene. See RENDER_GROUPS in settings.js
		// for why they are not duplicated into a side panel.
		this.panel.mountGroups($('render-groups'), RENDER_GROUPS);
		this.panel.mount($('process-options'), PROCESS_PARAMS);
		this.panel.mount($('download-format'), DOWNLOAD_PARAMS);
	}


	/* ---------------------------------------------------------- chrome ---- */

	bindChrome() {
		// Derived from the loader table, so adding a format cannot leave the file
		// picker filtering it out.
		$('file-input').accept = SUPPORTED_ACCEPT;
		$('dropzone-formats').textContent = SUPPORTED_LABEL;
		$('open-file').addEventListener('click', () => $('file-input').click());
		$('file-input').addEventListener('change', (event) => {
			const file = event.target.files?.[0];
			// Reset so re-picking the same file fires `change` again; without this
			// a failed load cannot be retried with the same file.
			event.target.value = '';
			if (file) this.openFiles([file]);
		});

		$('load-sample').addEventListener('click', async () => {
			try {
				const { mesh, object, name, source } = await loadSample();
				await this.adoptModel(mesh, object, name, source, { isSample: true });
			} catch (error) {
				this.log.write(`Sample failed: ${error.message}`, 'error');
			}
		});

		installDropzone($('viewport'), $('dropzone'), (files) => this.openFiles(files));


		$('download').addEventListener('click', () => this.download());

		this.installRenderPopover();
		this.installHint();

		$('run').addEventListener('click', () => this.runShrink());
		$('cancel').addEventListener('click', () => this.cancel());
		$('reset').addEventListener('click', () => {
			this.panel.reset();
			this.log.write('Settings reset to defaults.', 'muted');
		});

		// The two segmented controls mirror parameters that also appear under
		// Render in the right panel. Both write to the same value and then
		// refresh, so the panel and the toolbar can never disagree.
		for (const [attribute, id] of [['data-display', 'display'], ['data-show', 'show']]) {
			for (const button of document.querySelectorAll(`[${attribute}]`)) {
				button.addEventListener('click', () => {
					this.values[id] = button.getAttribute(attribute);
					this.panel.refresh();
					this.applyViewSettings();
				});
			}
		}

		// The badge is a hover/focus panel, but its aria-expanded has to be kept
		// truthful for anyone not using a pointer.
		for (const badge of document.querySelectorAll('.badge')) {
			const container = badge.closest('.reference');
			const sync = () => badge.setAttribute(
				'aria-expanded', String(container.matches(':hover, :focus-within')),
			);
			for (const event of ['mouseenter', 'mouseleave', 'focusin', 'focusout']) {
				container.addEventListener(event, sync);
			}
		}

		window.addEventListener('keydown', (event) => this.onKey(event));

		$('plate-name').textContent = SITE.name.toUpperCase();
		// Uppercasing happens in CSS for the rest of the plate, but the string is
		// built here so the source of truth stays config/site.js.
		$('plate-copyright').textContent =
			`© ${SITE.copyright.year} ${SITE.copyright.holder} · ${SITE.copyright.reserved}`;
		if (SITE.author.repository) {
			const link = document.createElement('a');
			link.href = SITE.author.repository;
			/**
			 * EVERY outbound link in this app opens in a new tab, and that is not
			 * a stylistic choice: a wrap can take seconds to compute and cannot be
			 * recovered by going back, so navigating away in the current tab
			 * silently destroys the user's work. The one deliberate exception is
			 * the brand link in the header, which IS "start over" and says so.
			 *
			 * `rel="noopener"` must travel with `target="_blank"` — without it the
			 * opened page gets a `window.opener` handle back into this one.
			 */
			link.target = '_blank';
			link.rel = 'noopener';
			link.textContent = SITE.author.handle;
			// Non-visual, so the plate keeps its single grey and gains no visual
			// vocabulary of its own, but screen readers still announce the jump.
			link.setAttribute('aria-label', `${SITE.author.handle} (opens in a new tab)`);
			$('plate-author').replaceWith(link);
		}
	}

	/**
	 * The Render popover over the viewport.
	 *
	 * Click to open, not hover: it holds real controls, and a panel that
	 * vanishes when the pointer strays is unusable for dragging a slider.
	 */
	installRenderPopover() {
		const button = $('render-toggle');
		const popover = $('render-popover');

		const setOpen = (open) => {
			popover.hidden = !open;
			button.setAttribute('aria-expanded', String(open));
			button.classList.toggle('is-active', open);
		};

		button.addEventListener('click', (event) => {
			event.stopPropagation();
			setOpen(popover.hidden);
		});
		// Clicks inside must not reach the document handler below, or adjusting
		// any control would close the thing being adjusted.
		popover.addEventListener('click', (event) => event.stopPropagation());
		document.addEventListener('click', () => setOpen(false));
		document.addEventListener('keydown', (event) => {
			if (event.key === 'Escape') setOpen(false);
		});
	}

	/**
	 * The viewport hint retires itself once the camera moves — by then you have
	 * plainly worked out how to move the camera — and can be dismissed by hand
	 * before that. Afterwards it PEEKS BACK whenever the pointer nears the
	 * bottom edge, reappearing exactly where it used to live so it is easy to
	 * rediscover without occupying the view permanently.
	 *
	 * Done with a mousemove test rather than a hover zone element: an absolutely
	 * positioned strip across the bottom would need pointer events to register
	 * :hover, and would then swallow every orbit drag starting in the lower part
	 * of the viewport.
	 */
	installHint() {
		const hint = $('viewport-hint');
		const viewport = $('viewport');
		// How close to the bottom edge counts as "reaching for the hint".
		const PEEK_BAND = 56;

		const retire = () => {
			hint.hidden = true;
			hint.classList.remove('is-peeking');
			this.hintRetired = true;
		};

		this.viewport.controls.addEventListener('start', retire);

		viewport.addEventListener('mousemove', (event) => {
			if (!this.hintRetired) return;
			const box = viewport.getBoundingClientRect();
			const near = event.clientY > box.bottom - PEEK_BAND;
			hint.hidden = !near;
			hint.classList.toggle('is-peeking', near);
		});
		viewport.addEventListener('mouseleave', () => {
			if (this.hintRetired) hint.hidden = true;
		});
	}

	onKey(event) {
		// Never steal a key from a control that is going to act on it itself.
		// BUTTON matters as much as the text inputs: Enter on a focused button
		// already activates it, so without this, tabbing to Reset and pressing
		// Enter would reset the settings AND start a shrink.
		const tag = event.target.tagName;
		if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
		if (event.metaKey || event.ctrlKey || event.altKey) return;

		switch (event.key.toLowerCase()) {
			case 'f':
				this.viewport.frameContents({ animate: true });
				break;
			case 'l':
				this.drawer.toggle(TAB_LOG);
				break;
			case 'w': {
				const order = ['shaded', 'both', 'wireframe'];
				this.values.display = order[(order.indexOf(this.values.display) + 1) % order.length];
				this.panel.refresh();
				this.applyViewSettings();
				break;
			}
			case 'enter':
				if (!this.running && !$('run').disabled) this.runShrink();
				break;
			default:
				return;
		}
		event.preventDefault();
	}

	/* --------------------------------------------------------------- model */

	async openFiles(files) {
		const file = files[0];
		if (files.length > 1) {
			this.log.write(`${files.length} files dropped; loading ${file.name} only.`, 'warn');
		}
		try {
			this.log.begin(`Reading ${file.name}`);
			const { mesh, object, name, skipped, source } = await loadModelFile(file);
			if (skipped > 0) this.log.write(`${skipped} object(s) had no geometry and were skipped.`, 'warn');
			await this.adoptModel(mesh, object, name, source);
		} catch (error) {
			this.log.end();
			this.log.setStatus(error.message, 'error');
			this.log.write(error.message, 'error');
			// A failure is the one time the transcript is worth more than the
			// summary line, so surface it rather than leaving it behind a button.
			this.drawer.show(TAB_LOG);
		}
	}

	/**
	 * Take a freshly loaded mesh: show it, send it to the solver, build the
	 * starting-shape preview, and frame the camera.
	 */
	/**
	 * @param {IndexedMesh} mesh   flattened surface, for the solvers
	 * @param {THREE.Object3D} object the imported hierarchy, for the viewport —
	 *   these are two different things on purpose, see io/load.js
	 */
	async adoptModel(mesh, object, name, source, { isSample = false } = {}) {
		this.modelName = name;
		this.modelSource = source;
		this.clearWrap({ quiet: true });

		this.log.begin(`Preparing ${name}`);
		this.log.setStatus(`Loading ${name}…`, 'busy');

		this.viewport.setModel(object);

		const stats = await this.solver.load(mesh.positions, mesh.indices);
		this.modelStats = stats;
		this.panel.setContext({ bounds: stats.bounds });

		this.log.end();

		this.inspector.renderModel(name, stats, source);
		this.inspector.renderTextures(source);
		$('run').disabled = false;

		this.log.write(
			`${isSample ? 'Sample' : 'Loaded'} ${name}: ${formatCount(stats.inputTriangles)} triangles, `
			+ `${formatCount(stats.inputVertices)} vertices.`,
		);
		if (stats.merged > 0) {
			this.log.write(
				`Merged ${formatCount(stats.merged)} duplicate points `
				+ `(${formatCount(stats.vertices)} remain). Needed for correct inside/outside tests.`,
				'muted',
			);
		}
		this.log.write(`BVH: ${formatCount(stats.bvhNodes)} nodes, depth ${stats.bvhDepth}.`, 'muted');

		await this.refreshCagePreview();

		// Chrome that describes content is revealed only now that content exists.
		$('chrome').hidden = false;
		$('viewport-hint').hidden = false;

		this.applyViewSettings();
		this.viewport.frameContents();
		this.log.setStatus(
			`${name} — ${formatCount(stats.triangles)} triangles, ${formatCount(stats.vertices)} vertices`,
			'idle',
		);
	}


	/* --------------------------------------------------------- wrap cage */

	async refreshCagePreview() {
		if (!this.modelStats) return;
		if (this.values.method === METHOD_VOLUMETRIC) {
			this.viewport.setCage(null);
			return;
		}

		try {
			const { positions, indices, containment, cached } = await this.solver.buildCage(
				this.values.cagePreset, derivedSettings(this.values).cageResolution, this.values.cagePadding,
			);
			this.viewport.setCage(geometryFromArrays(positions, indices));
			this.applyViewSettings();

			// The containment guarantee is measured, not assumed — say so when it
			// actually had to do something.
			if (!cached && containment.iterations > 0) {
				const grew = (containment.grewBy - 1) * 100;
				this.log.write(
					`Wrap cage checked to enclose the model in ${containment.iterations} `
					+ `pass(es)${grew > 0.05 ? `, grown by ${grew.toFixed(1)}%` : ''}.`,
					'muted',
				);
			}
		} catch (error) {
			if (!error.cancelled) this.log.write(`Wrap cage failed: ${error.message}`, 'error');
		}
	}

	scheduleCageRebuild() {
		clearTimeout(this.cageRebuildTimer);
		// Debounced because dragging the detail slider would otherwise queue a
		// full rebuild per pixel of travel.
		this.cageRebuildTimer = setTimeout(() => this.refreshCagePreview(), CAGE_REBUILD_DELAY);
	}

	/* ------------------------------------------------------------ settings */

	onSettingChanged(id) {
		const param = id ? PARAMS[id] : null;
		const isReset = !param;
		// `scope: 'view'` is the single test for "changes only how it looks".
		// Material, tint, opacity and every render control carry it, so this stays
		// correct as controls are added without a list here to keep in step.
		const appearanceOnly = !isReset && param.scope === 'view';

		this.syncMethodNotes();

		if (isReset || appearanceOnly) {
			this.applyViewSettings();
			this.applyMaterial();
		}

		// Anything that changes what a solve would produce invalidates the wrap on
		// screen — leaving a stale result visible under changed settings breaks
		// the rule that what you see is what you get. With Update automatically
		// on, it is re-solved instead of discarded.
		if ((isReset || !appearanceOnly) && this.wrapGeometry) {
			if (this.values.autoRun && !isReset) this.scheduleAutoRun();
			else this.clearWrap();
		}

		if (isReset || ['cagePreset', 'detail', 'cagePadding', 'method'].includes(id)) {
			this.scheduleCageRebuild();
		}
	}

	/** Explains the Wrap cage group's absence under Volumetric. */
	syncMethodNotes() {
		$('no-cage-note').hidden = this.values.method !== METHOD_VOLUMETRIC;
	}

	applyViewSettings() {
		this.viewport.applyEnvironment(
			this.values.environment, this.values.envIntensity, this.values.envRotation,
		);
		this.viewport.applyBackground(this.values.background);
		this.viewport.applyDisplay(this.values);

		for (const [attribute, id] of [['data-display', 'display'], ['data-show', 'show']]) {
			for (const button of document.querySelectorAll(`[${attribute}]`)) {
				button.setAttribute(
					'aria-pressed', String(button.getAttribute(attribute) === this.values[id]),
				);
			}
		}
	}

	applyMaterial() {
		const preset = findMaterialPreset(this.values.material);
		this.panel.setContext({ resolvedTint: preset.color });
		this.viewport.applyWrapMaterial(this.values.material, {
			tint: this.values.tint,
			opacity: this.values.wrapOpacity,
		});
	}

	/**
	 * Ask for an .hdr and use it as the environment.
	 *
	 * The file input is created here rather than sitting in the markup because
	 * it is an implementation detail of the Lighting control, and a stray
	 * `<input type=file>` in index.html invites someone to wire a second, silent
	 * path to it.
	 */
	promptForHdr() {
		if (!this.hdrInput) {
			this.hdrInput = document.createElement('input');
			this.hdrInput.type = 'file';
			this.hdrInput.accept = '.hdr';
			this.hdrInput.className = 'visually-hidden';
			this.hdrInput.addEventListener('change', async (event) => {
				const file = event.target.files?.[0];
				event.target.value = '';
				if (!file) return;
				try {
					this.log.setStatus(`Reading ${file.name}…`, 'busy');
					await this.viewport.loadCustomEnvironment(file);

					// The Custom option only exists once there is something for it to
					// select. Offering it on an empty slot would be a control that
					// does nothing until an unrelated button has been pressed.
					const select = $('param-environment');
					if (select && !select.querySelector(`option[value="${CUSTOM_ENVIRONMENT_ID}"]`)) {
						const option = document.createElement('option');
						option.value = CUSTOM_ENVIRONMENT_ID;
						option.textContent = 'Your .hdr';
						select.appendChild(option);
					}
					this.values.environment = CUSTOM_ENVIRONMENT_ID;
					this.panel.refresh();
					this.applyViewSettings();

					this.log.write(`Lighting set from ${file.name}. It stayed on your machine.`, 'ok');
					this.log.setStatus(`Lighting from ${file.name}`, 'done');
				} catch (error) {
					this.log.write(`Could not read ${file.name}: ${error.message}`, 'error');
					this.log.setStatus(`Could not read ${file.name}`, 'error');
				}
			});
			document.body.appendChild(this.hdrInput);
		}
		this.hdrInput.click();
	}

	/* --------------------------------------------------------------- solve */

	clearWrap({ quiet = false } = {}) {
		if (!this.wrapGeometry) return;
		this.viewport.setWrap(null);
		this.wrapGeometry = null;
		this.results.clear();
		this.drawer.setFindings([]);
		$('group-download').hidden = true;
		this.applyViewSettings();
		if (!quiet) {
			this.log.write('Settings changed — previous wrap cleared.', 'muted');
			this.log.setStatus('Settings changed — run again', 'idle');
		}
	}

	/**
	 * Re-solve shortly after the last change, when Update automatically is on.
	 *
	 * Debounced rather than immediate, and the OLD WRAP STAYS ON SCREEN until
	 * the new one arrives — clearing first would make every adjustment flash the
	 * model bare for a second, which reads as breakage. If a solve is already
	 * running, this just marks that another is wanted; runShrink picks it up when
	 * it finishes, so a burst of changes costs one extra solve rather than one
	 * per change.
	 */
	scheduleAutoRun() {
		this.autoRunWanted = true;
		clearTimeout(this.autoRunTimer);
		this.autoRunTimer = setTimeout(() => {
			if (this.running || !this.autoRunWanted) return;
			this.autoRunWanted = false;
			this.runShrink({ auto: true });
		}, AUTO_RUN_DELAY);
	}

	async runShrink({ auto = false } = {}) {
		if (this.running || !this.modelStats) return;
		this.running = true;
		$('run').disabled = true;
		$('cancel').hidden = false;
		this.log.setStatus('Shrinking…', 'busy');
		this.log.begin('Starting');

		const diameter = this.modelStats.bounds.radius * 2;
		const options = toSolverOptions(this.values, diameter);

		try {
			const { positions, indices, stats } = await this.solver.shrink(options);

			if (indices.length === 0) {
				this.log.setStatus('The shrink produced nothing', 'error');
				this.log.write(
					'The shrink produced no geometry. With Volumetric this usually means Grid '
					+ 'detail is too low for the model, or the model is not solid and needs a '
					+ 'larger Shell thickness.',
					'warn',
				);
				this.drawer.show(TAB_LOG);
			} else {
				this.wrapGeometry = geometryFromArrays(positions, indices);
				this.viewport.setWrap(this.wrapGeometry);
				this.applyViewSettings();

				this.results.render(stats);
				const findings = buildFindings({ ...stats, watertight: this.modelStats.watertight });
				this.drawer.setFindings(findings);
				this.reportShrink(stats);

				$('group-download').hidden = false;
				// The drawer is NEVER opened for you on a successful run, even when
				// a finding is a warning. Finishing a shrink is the moment you want
				// to look at the result, and having a panel take a third of the
				// window at exactly that moment is an interruption, not a service.
				// The Findings button appears with a count and turns amber; that is
				// enough of a signal, and it waits until you are ready.
			}
		} catch (error) {
			if (error.cancelled) {
				this.log.write('Cancelled.', 'warn');
				this.log.setStatus('Cancelled', 'idle');
			} else {
				this.log.write(`Shrink failed: ${error.message}`, 'error');
				this.log.setStatus(`Shrink failed: ${error.message}`, 'error');
				this.drawer.show(TAB_LOG);
				if (error.workerStack) console.error(error.workerStack);
			}
		} finally {
			this.log.end();
			this.running = false;
			$('run').disabled = false;
			$('cancel').hidden = true;
			// A setting changed while this was solving; go again with the latest.
			if (this.values.autoRun && this.autoRunWanted) this.scheduleAutoRun();
		}
	}

	/** Everything the solver measured, written down rather than summarised away. */
	reportShrink(stats) {
		this.log.setStatus(
			`Done in ${formatDuration(stats.milliseconds)} — `
			+ `${formatCount(stats.inputTriangles)} → ${formatCount(stats.triangles)} triangles`,
			'done',
		);

		this.log.write(
			`${stats.method} · ${formatCount(stats.triangles)} triangles, `
			+ `${formatCount(stats.vertices)} vertices in ${formatDuration(stats.milliseconds)}.`,
			'ok',
		);

		if (stats.fit) {
			// The raw figure, not the epsilon-clamped one: the results panel rounds
			// float32 noise away so it does not read as a defect, but the log is
			// where you go when you actually want the number.
			this.log.write(
				`Fit: worst penetration ${(stats.fit.rawPenetration * 100).toPrecision(2)}% of model size, `
				+ `mean standoff ${(stats.fit.meanStandoff * 100).toPrecision(2)}%, `
				// "non-manifold", not "open". countNonManifoldEdges counts every
				// edge NOT shared by exactly two triangles, which is two different
				// faults: an edge with one triangle is a hole, an edge with three
				// or more is a surface folded onto itself. Calling both "open"
				// sends you looking for a hole that is not there — it cost real
				// time once already.
				+ `${stats.fit.nonManifoldEdges === 0 ? 'fully closed' : `${formatCount(stats.fit.nonManifoldEdges)} non-manifold edges`}.`,
				stats.fit.nonManifoldEdges === 0 ? 'muted' : 'warn',
			);
		}

		if (stats.method === METHOD_VOLUMETRIC) {
			this.log.write(
				`Grid ${stats.dims.join('×')} at ${stats.spacing.toPrecision(3)} per voxel `
				+ `(${formatCount(stats.voxels)} samples).`, 'muted',
			);
			if (stats.gapBridgingVoxels > 0) {
				this.log.write(`Bridged gaps up to ${stats.gapBridgingVoxels.toFixed(1)} voxels wide.`, 'muted');
			}
		} else if (stats.iterationsRun !== undefined) {
			// Reaching the pass limit is normal, not a failure: the tension anneal
			// keeps changing the problem until the last pass, so the solver rarely
			// sits still long enough to trip the early exit. What actually says
			// whether more passes would help is how far anything still moved.
			const movement = (stats.lastMovementFraction ?? 0) * 100;
			this.log.write(
				stats.converged
					? `Settled after ${stats.iterationsRun} passes.`
					: `Ran all ${stats.iterationsRun} passes; the last one moved the cage by at most `
						+ `${movement.toFixed(3)}% of model size.`,
				'muted',
			);
		}

		if (stats.corrections > 0) {
			this.log.write(
				`${formatCount(stats.corrections)} points pushed back out to keep the wrap outside the model.`,
				'muted',
			);
		}
	}

	async cancel() {
		$('cancel').disabled = true;
		this.log.update(0, 'Cancelling…');
		await this.solver.cancel();
		$('cancel').disabled = false;
	}

	/* -------------------------------------------------------------- export */

	async download() {
		if (!this.wrapGeometry) return;
		try {
			const withModel = this.values.exportContents === 'wrapAndModel';
			if (withModel && !this.viewport.model) {
				this.log.write('No model loaded, so the wrap was saved on its own.', 'warn');
			}
			const base = `${SITE.exportBaseName}-${this.values.method}`;
			// withAuthoredModel, not viewport.model directly: clay mode and the
			// opaque-queue forcing that makes the model visible through a
			// transmissive wrap both swap materials for display, and neither
			// should end up in the file.
			const { bytes, filename, wroteModel } = await this.viewport.withAuthoredModel(
				async (model) => {
					const included = withModel ? model : null;
					const saved = await exportWrap(
						this.wrapGeometry, this.values.exportFormat, base, included);
					return { ...saved, wroteModel: !!included };
				});
			const what = wroteModel ? 'wrap and model' : 'wrap';
			this.log.write(`Saved ${what}: ${filename} (${formatBytes(bytes)}).`, 'ok');
			this.log.setStatus(`Saved ${filename} (${formatBytes(bytes)})`, 'done');
			/*
			 * Including a textured model in a GLB is expensive in a way nothing on
			 * screen hints at, so say so once it has happened rather than letting
			 * the number pass without comment.
			 *
			 * GLTFExporter re-encodes every texture as PNG — it only does
			 * otherwise when a texture carries userData.mimeType — and PNG is a
			 * poor fit for photographic maps. Measured: a 20 MB source car with 24
			 * textures came out at 332 MB. The geometry is a small fraction of it.
			 */
			if (wroteModel && bytes > LARGE_EXPORT_WARNING_BYTES) {
				this.log.write(
					`That file is large because the model's textures are stored uncompressed. `
					+ `Choosing "Wrap only", or a format other than GLB, avoids it.`, 'warn');
			}
		} catch (error) {
			this.log.write(`Export failed: ${error.message}`, 'error');
			this.log.setStatus(`Export failed: ${error.message}`, 'error');
		}
	}
}

const app = new App();
app.start().catch((error) => {
	console.error(error);
	$('boot-status').innerHTML =
		`<strong>Shrink Ray could not start.</strong><br>${error.message}`;
});
