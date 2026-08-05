/**
 * The Result section of the right panel, and the findings that feed the
 * diagnostics drawer.
 *
 * The split is deliberate. The RESULT is reference — what you just made, sitting
 * next to what you loaded, consulted while you decide whether to run it again.
 * The FINDINGS are fault-finding — read when something looks wrong — so they
 * live in the drawer alongside the log rather than competing for space here.
 *
 * It reuses the stat grid, chips and rows from ui/inspector.js on purpose:
 * Result and Model sit one above the other, and two different ways of showing
 * a triangle count in the same column would read as two different apps.
 *
 * Everything is measured, not asserted. The fit numbers come from one
 * signed-distance query per wrap vertex against the original model (see
 * measureFit in solver/run.js), so "the wrap does not pass through the model"
 * is a reading rather than a claim.
 */

import { formatCount, formatDuration } from './log.js';
import { statGrid, chipRow, rows, note } from './inspector.js';
import { findCagePreset } from '../config/presets.js';
import { METHOD_VOLUMETRIC, METHOD_CONFORM, METHOD_VACUUM } from '../config/settings.js';

const METHOD_LABELS = {
	[METHOD_VACUUM]: 'Vacuum',
	[METHOD_CONFORM]: 'Conform',
	[METHOD_VOLUMETRIC]: 'Volumetric',
};

/** Percentage of model diameter, at a precision that stays readable when tiny. */
function percentOfModel(fraction) {
	const percent = fraction * 100;
	if (percent === 0) return '0';
	if (Math.abs(percent) < 0.01) return `${percent.toExponential(1)}%`;
	return `${percent.toFixed(percent < 1 ? 3 : 2)}%`;
}

export class Results {
	/** @param {HTMLElement} section the Result section of the right panel */
	constructor(section) {
		this.section = section;
		this.body = section.querySelector('[data-results-body]');
	}

	clear() {
		this.section.hidden = true;
		this.body.replaceChildren();
	}

	render(stats) {
		this.body.replaceChildren();
		this.section.hidden = false;

		// The two figures anyone actually wants, at a size that does not need
		// reading, plus how they compare to the model underneath.
		this.body.append(statGrid([
			['Triangles', formatCount(stats.triangles)],
			['Vertices', formatCount(stats.vertices)],
		]));

		this.body.append(chipRow([
			{ label: METHOD_LABELS[stats.method] ?? stats.method },
			stats.method === METHOD_VOLUMETRIC
				? { label: `grid ${stats.dims.join('×')}` }
				: { label: findCagePreset(stats.cagePreset).label },
			{ label: formatDuration(stats.milliseconds) },
		]));

		const detail = [
			['vs. model', `${compare(stats.inputTriangles, stats.triangles)} triangles`],
		];
		if (stats.method === METHOD_VOLUMETRIC) {
			if (stats.gapBridgingVoxels > 0) {
				detail.push(['Bridged', `${stats.gapBridgingVoxels.toFixed(1)} voxels`]);
			}
		} else if (stats.iterationsRun !== undefined) {
			detail.push(['Passes', stats.converged
				? `${stats.iterationsRun}, settled`
				: `${stats.iterationsRun}, hit limit`]);
		}
		if (stats.fit) {
			detail.push(['Standoff', percentOfModel(stats.fit.meanStandoff)]);
			detail.push(['Deepest dip', percentOfModel(stats.fit.penetration)]);
		}
		this.body.append(rows(detail));

		if (stats.fit) this.body.append(note(fitSentence(stats.fit, stats.method)));
	}
}

/** "×569" or "−50%", whichever reads better for the magnitude. */
function compare(from, to) {
	if (!from) return '—';
	const change = (to - from) / from;
	if (Math.abs(change) < 4) {
		const percent = change * 100;
		return `${percent >= 0 ? '+' : ''}${percent.toFixed(0)}%`;
	}
	return `×${(to / from).toFixed(0)}`;
}

function fitSentence(fit, method) {
	if (fit.penetration === 0) {
		return 'The wrap sits entirely outside the model, reaching up to '
			+ `${percentOfModel(fit.maxStandoff)} away where it bridges a gap.`;
	}
	const why = method === METHOD_VOLUMETRIC
		? ' Expected here — the surface is rebuilt from a grid rather than held out by a constraint.'
		: '';
	return `The wrap dips inside the model at its worst point.${why}`;
}

/**
 * Turn the raw stats into plain statements about the result, for the drawer.
 *
 * Ordered worst-first, because the point of the section is to surface anything
 * that needs attention rather than to congratulate the solver.
 *
 * @returns {{level:'ok'|'warn'|'info', title:string, detail:string}[]}
 */
export function buildFindings(stats) {
	const findings = [];
	const fit = stats.fit;

	if (stats.method === METHOD_VOLUMETRIC && stats.watertight === false) {
		findings.push({
			level: 'warn',
			title: 'Model is not solid',
			detail: 'It has no inside to find, so its surfaces were wrapped as a thin shell '
				+ 'using Shell thickness. Raise that setting if parts of the wrap came out '
				+ 'flimsy or broke up.',
		});
	}

	if (fit && fit.nonManifoldEdges > 0) {
		findings.push({
			level: 'warn',
			title: `${formatCount(fit.nonManifoldEdges)} edges leave a gap in the wrap`,
			detail: stats.method === METHOD_VOLUMETRIC
				? 'A known limit of building the surface from a grid — a few cells cannot be '
					+ 'resolved cleanly. Raising Grid detail usually clears them. The wrap is '
					+ 'still fine for rendering, but may not be for 3D printing.'
				: 'Unexpected for this method, which keeps the wrap cage\'s structure. '
					+ 'The cage itself may have been faulty.',
		});
	} else if (fit) {
		findings.push({
			level: 'ok',
			title: 'Wrap is fully closed',
			detail: 'Every edge joins exactly two triangles, so it is watertight and safe to '
				+ 'export for printing or simulation.',
		});
	}

	if (fit) {
		if (fit.penetration === 0) {
			findings.push({
				level: 'ok',
				title: 'Nothing pokes through',
				detail: 'Every point of the wrap was measured against the original surface. '
					+ 'None of them ended up inside it.',
			});
		} else {
			findings.push({
				level: 'info',
				title: `Wrap dips ${percentOfModel(fit.penetration)} into the model`,
				detail: 'Measured at the worst point, as a fraction of the model\'s size.',
			});
		}
	}

	if (stats.containmentIterations > 0 && stats.containmentGrowth > 1.0005) {
		findings.push({
			level: 'info',
			title: `Wrap cage grew ${((stats.containmentGrowth - 1) * 100).toFixed(1)}% to fit round the model`,
			detail: 'The cage you chose did not enclose the model at the start gap you set, '
				+ 'so it was expanded until it did. Checked, not assumed.',
		});
	}

	if (stats.corrections > 0) {
		findings.push({
			level: 'info',
			title: `${formatCount(stats.corrections)} points pushed back out during the run`,
			detail: 'Each time smoothing moved a point inside the model, it was put back. '
				+ 'Normal, and it is what stops the wrap sinking through.',
		});
	}

	return findings;
}
