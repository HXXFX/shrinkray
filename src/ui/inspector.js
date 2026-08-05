/**
 * Model and texture inspection — the Info tab of the right panel.
 *
 * What was loaded, what it is made of, and what came with it. Read while
 * setting a shrink up, which is why it sits opposite the controls rather than
 * in the diagnostics drawer: this is reference, not fault-finding.
 *
 * HOW THE NUMBERS ARE PRESENTED, because a flat list of label/value rows is
 * what this replaced and it was hard to read:
 *
 *   - The four counts that matter go in a STAT GRID — big figure, small caption
 *     — so they can be taken in at a glance instead of read.
 *   - Yes/no facts become CHIPS. "Solid", "UVs", "Normals" as small tags say
 *     more in less space than three rows saying "yes", and a missing chip is as
 *     informative as a present one.
 *   - Everything else that is genuinely a pair stays a row.
 *   - Process detail ("merged 88 duplicate points") is not model information.
 *     It belongs in the log, and that is where it went.
 *
 * Entry point for a new fact: renderModel. For a new texture slot, the
 * TEXTURE_SLOTS table in viewport/convert.js.
 */

import { formatCount, formatBytes } from './log.js';

/** Thumbnails are drawn at this pixel size. */
const THUMB = 38;

export class Inspector {
	constructor({ modelBody, textureBody, textureCount }) {
		this.modelBody = modelBody;
		this.textureBody = textureBody;
		this.textureCount = textureCount;
	}

	/**
	 * @param {string} name filename
	 * @param {object} stats from SolverSession.load
	 * @param {object} source from fromObject3D
	 */
	renderModel(name, stats, source) {
		this.modelBody.replaceChildren();

		// The filename heads this section rather than sitting in the Load step.
		// It is a fact ABOUT the imported model, so it belongs with the rest of
		// them; repeating it next to the Import button said nothing the button
		// did not already imply.
		const file = document.createElement('p');
		file.className = 'filename';
		file.textContent = name;
		file.title = name;
		this.modelBody.append(file);

		this.modelBody.append(statGrid([
			['Triangles', formatCount(stats.triangles)],
			['Vertices', formatCount(stats.vertices)],
			['Parts', formatCount(source?.parts?.length ?? 1)],
			['Materials', formatCount(source?.materials?.length ?? 0)],
		]));

		const attributes = source?.attributes ?? [];
		this.modelBody.append(chipRow([
			stats.watertight ? { label: 'Solid' } : { label: 'Not solid', level: 'warn' },
			attributes.includes('uv') ? { label: 'UVs' } : null,
			attributes.includes('normal') ? { label: 'Normals' } : null,
			attributes.includes('color') ? { label: 'Vertex colours' } : null,
		]));

		// Dimensions carry no unit because a mesh file does not record one.
		// Saying "mm" would be a guess, and a wrong one about half the time.
		this.modelBody.append(rows([
			['Size', stats.bounds.size.map(trimNumber).join(' × ')],
		]));

		if (!stats.watertight) {
			this.modelBody.append(note(
				'Not closed, so it has no inside. Vacuum and Conform wrap it fine. Volumetric '
				+ 'needs a solid, so it treats the surfaces as a thin shell using Shell thickness.',
			));
		}
	}

	renderTextures(source) {
		const textures = source?.textures ?? [];
		this.textureCount.textContent = String(textures.length);
		this.textureBody.replaceChildren();

		if (textures.length === 0) {
			this.textureBody.append(note(
				'None. OBJ, STL and PLY carry no textures; a GLB usually does.',
			));
			return;
		}

		const list = document.createElement('div');
		list.className = 'texlist';
		let total = 0;

		for (const texture of textures) {
			total += texture.bytes;

			const item = document.createElement('div');
			item.className = 'texitem';

			const thumb = document.createElement('canvas');
			thumb.className = 'texthumb';
			thumb.width = THUMB;
			thumb.height = THUMB;
			drawThumbnail(thumb, texture.image);

			const body = document.createElement('div');
			body.className = 'texbody';

			const title = document.createElement('strong');
			title.textContent = texture.slots.join(' · ');

			const meta = document.createElement('p');
			meta.className = 'texmeta';
			meta.textContent = `${texture.width}×${texture.height} · ${formatBytes(texture.bytes)}`;

			// sRGB vs linear is the single most common thing wrong with an
			// exported asset — a normal map tagged sRGB lights incorrectly and
			// looks merely "a bit off" rather than broken. Worth its own chip.
			const space = document.createElement('span');
			space.className = 'chip chip-quiet';
			space.textContent = texture.colorSpace;

			body.append(title, meta, space);
			item.append(thumb, body);
			list.append(item);
		}

		this.textureBody.append(list);
		this.textureBody.append(note(
			`${formatBytes(total)} in total, as held on the GPU uncompressed. The files `
			+ 'themselves are smaller.',
		));
	}

	clear() {
		this.modelBody.replaceChildren();
		this.textureBody.replaceChildren();
		this.textureCount.textContent = '0';
	}
}

/* ---------------------------------------------------------------- shared */

/** Four figures across two columns: the numbers you take in without reading. */
export function statGrid(entries) {
	const grid = document.createElement('div');
	grid.className = 'statgrid';
	for (const [caption, value] of entries) {
		const cell = document.createElement('div');
		cell.className = 'stat';
		const figure = document.createElement('span');
		figure.className = 'stat-value';
		figure.textContent = value;
		const label = document.createElement('span');
		label.className = 'stat-label';
		label.textContent = caption;
		cell.append(figure, label);
		grid.append(cell);
	}
	return grid;
}

/** Small tags for yes/no facts. Nulls are skipped, so absence says something. */
export function chipRow(entries) {
	const row = document.createElement('div');
	row.className = 'chiprow';
	for (const entry of entries) {
		if (!entry) continue;
		const chip = document.createElement('span');
		chip.className = 'chip';
		if (entry.level) chip.dataset.level = entry.level;
		chip.textContent = entry.label;
		row.append(chip);
	}
	return row;
}

export function rows(entries) {
	const table = document.createElement('div');
	table.className = 'kv';
	for (const [label, value] of entries) {
		const row = document.createElement('div');
		row.className = 'kv-row';
		const name = document.createElement('span');
		name.className = 'kv-label';
		name.textContent = label;
		const val = document.createElement('span');
		val.className = 'kv-value';
		val.textContent = value;
		row.append(name, val);
		table.append(row);
	}
	return table;
}

export function note(text) {
	const p = document.createElement('p');
	p.className = 'note';
	p.textContent = text;
	return p;
}

/** 12.3456 -> "12.35", 1200 -> "1200". Keeps a size readable at any scale. */
function trimNumber(value) {
	const abs = Math.abs(value);
	if (abs >= 100) return value.toFixed(0);
	if (abs >= 1) return value.toFixed(2);
	return value.toPrecision(3);
}

/**
 * Draw a texture into a small square, letterboxed so a non-square map is not
 * stretched into a misleading shape.
 *
 * Wrapped in try/catch because the image can be an ImageBitmap, an
 * HTMLImageElement, a canvas, or a compressed-texture descriptor with no
 * drawable image at all — and a KTX2 or DDS texture has the last of those. A
 * blank swatch is a fine outcome; a thrown exception that takes the whole panel
 * down is not.
 */
function drawThumbnail(canvas, image) {
	const ctx = canvas.getContext('2d');
	ctx.fillStyle = '#1e1e23';
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	try {
		const w = image.width, h = image.height;
		if (!w || !h) return;
		const scale = Math.min(canvas.width / w, canvas.height / h);
		const dw = w * scale, dh = h * scale;
		ctx.drawImage(image, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
	} catch {
		ctx.fillStyle = '#686870';
		ctx.font = '9px sans-serif';
		ctx.textAlign = 'center';
		ctx.fillText('?', canvas.width / 2, canvas.height / 2 + 3);
	}
}
