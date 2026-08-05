/**
 * The log panel and the progress bar.
 *
 * These are one module because they answer the same question — "what is it
 * doing?" — and are always updated together. The progress bar says what is
 * happening now; the log says what happened.
 *
 * The log is the app's honesty mechanism. Timings, triangle counts, whether the
 * solver converged or ran out of passes, how far the wrap cage had to grow to
 * contain the model: all of it goes here rather than being smoothed over.
 */

const LEVELS = new Set(['info', 'ok', 'warn', 'error', 'muted']);

export class Log {
	/**
	 * Opening and closing is owned by ui/drawer.js, which shares the surface with
	 * the findings tab. This class only writes into it.
	 */
	constructor({
		listElement, statusElement, statusDot,
		progressElement, progressFill, progressText, progressPercent,
	}) {
		this.list = listElement;
		this.status = statusElement;
		this.dot = statusDot;
		this.progress = progressElement;
		this.fill = progressFill;
		this.text = progressText;
		this.percent = progressPercent;
		this.startedAt = 0;
	}

	/** @param {'info'|'ok'|'warn'|'error'|'muted'} level */
	write(message, level = 'info') {
		const line = document.createElement('div');
		line.className = 'log-line';
		line.dataset.level = LEVELS.has(level) ? level : 'info';

		const time = document.createElement('span');
		time.className = 'log-time';
		const now = new Date();
		time.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

		const text = document.createElement('span');
		text.className = 'log-text';
		text.textContent = message;

		line.append(time, text);
		this.list.appendChild(line);

		// Only autoscroll when the user is already at the bottom. Yanking the
		// view down while they are reading an earlier line is worse than letting
		// new lines arrive unseen.
		const nearBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
		if (nearBottom) this.list.scrollTop = this.list.scrollHeight;
	}

	clear() {
		this.list.replaceChildren();
	}

	/**
	 * The single line above the log. This is the one piece of feedback that is
	 * always visible, so it says what happened rather than naming a state:
	 * "Done in 1.39 s — 20,480 triangles" beats "Idle".
	 *
	 * @param {'idle'|'busy'|'done'|'error'} state drives the dot only
	 */
	setStatus(text, state = 'idle') {
		this.status.textContent = text;
		this.dot.dataset.state = state;
	}

	/**
	 * Show the progress panel.
	 *
	 * Anything slower than roughly half a second needs this, and it names the
	 * phase rather than showing a bare spinner — "Voxelising" and "Sweeping
	 * distance" tell you the app is progressing through real work, where a
	 * rotating circle tells you nothing a frozen one would not.
	 */
	begin(label) {
		this.startedAt = performance.now();
		this.progress.hidden = false;
		this.update(0, label);
	}

	update(fraction, label) {
		const clamped = Math.max(0, Math.min(1, fraction));
		this.fill.style.width = `${(clamped * 100).toFixed(1)}%`;
		this.percent.textContent = `${Math.round(clamped * 100)}%`;
		if (label) this.text.textContent = label;
	}

	end() {
		this.progress.hidden = true;
		return performance.now() - this.startedAt;
	}
}

/** 12345678 -> "12,345,678". Used everywhere a count is shown. */
export function formatCount(value) {
	return Math.round(value).toLocaleString('en-US');
}

/** Milliseconds -> a short human string. */
export function formatDuration(ms) {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60000) return `${(ms / 1000).toFixed(2)} s`;
	const minutes = Math.floor(ms / 60000);
	return `${minutes}m ${((ms % 60000) / 1000).toFixed(0)}s`;
}

/** Bytes -> KB / MB. */
export function formatBytes(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
