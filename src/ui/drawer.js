/**
 * The diagnostics drawer: the log and the findings, across the foot of the
 * window.
 *
 * WHY THESE TWO SHARE A SURFACE. Both are read after the fact, when something
 * looks wrong — never while setting a shrink up. The right-hand panel is for
 * what you consult *during* the work, and putting findings there would have
 * them competing with it. One drawer means one place to look when a result is
 * not what was expected, and no standing cost when it is.
 *
 * THE TWO PANELS ARE INDEPENDENT TOGGLES, NOT TABS. Either can be open, both
 * can be open, and when both are the drawer splits side by side. Tabs forced a
 * choice between two things you often want to read together — a warning in the
 * findings and the log line that produced it. The status-bar buttons are the
 * only control, in the same left-to-right order as the panels they open; an
 * earlier version had buttons in one order and tabs inside in the other.
 *
 * It is a grid row, not an overlay — opening it shortens the viewport rather
 * than covering it, so nothing being looked at hides behind the thing opened to
 * read.
 */

export const TAB_LOG = 'log';
export const TAB_FINDINGS = 'findings';

/**
 * Severity marks, as characters rather than drawn icons.
 *
 * The shape still carries the meaning — see the colour rule in tokens.css —
 * but three glyphs do not need an icon system behind them, and a tick that
 * matches the surrounding type reads better than one that does not.
 */
const FINDING_MARKS = { ok: '✓', warn: '!', info: 'i' };

export class Drawer {
	constructor({ drawer, logButton, findingsButton, findingsCount, findingsPanel, logPanel, findingsBody, logBody }) {
		this.drawer = drawer;
		this.logButton = logButton;
		this.findingsButton = findingsButton;
		this.findingsCount = findingsCount;
		this.panels = { [TAB_LOG]: logPanel, [TAB_FINDINGS]: findingsPanel };
		this.buttons = { [TAB_LOG]: logButton, [TAB_FINDINGS]: findingsButton };
		this.findingsBody = findingsBody;
		this.logBody = logBody;
		this.open = new Set();

		for (const name of [TAB_LOG, TAB_FINDINGS]) {
			this.buttons[name].addEventListener('click', () => this.toggle(name));
		}

		this.setFindings([]);
		this._sync();
	}

	get isOpen() { return this.open.size > 0; }

	toggle(name) {
		if (this.open.has(name)) this.open.delete(name);
		else this.open.add(name);
		this._sync();
	}

	/** Open `name`, leaving whatever else is open alone. */
	show(name) {
		this.open.add(name);
		this._sync();
	}

	hideAll() {
		this.open.clear();
		this._sync();
	}

	_sync() {
		for (const name of [TAB_LOG, TAB_FINDINGS]) {
			const isOpen = this.open.has(name);
			this.panels[name].hidden = !isOpen;
			this.buttons[name].setAttribute('aria-pressed', String(isOpen));
			this.buttons[name].classList.toggle('is-active', isOpen);
		}
		this.drawer.hidden = this.open.size === 0;
		if (this.open.has(TAB_LOG)) this.logBody.scrollTop = this.logBody.scrollHeight;
	}

	/**
	 * @param {{level:string,title:string,detail:string}[]} findings
	 */
	setFindings(findings) {
		this.findings = findings;
		this.findingsCount.textContent = String(findings.length);

		// The button is only worth showing when there is something behind it, and
		// only worth drawing attention to when something actually went wrong.
		const problems = findings.filter((f) => f.level === 'warn').length;
		this.findingsButton.hidden = findings.length === 0;
		this.findingsButton.dataset.alert = problems > 0 ? 'true' : 'false';

		this.findingsBody.replaceChildren();
		if (findings.length === 0) {
			// Nothing to show and no button to reopen it — close the panel rather
			// than leaving an empty box with no way to dismiss it.
			this.open.delete(TAB_FINDINGS);
			this._sync();
			return;
		}

		const list = document.createElement('div');
		list.className = 'findings';
		for (const finding of findings) {
			const item = document.createElement('div');
			item.className = 'finding';
			item.dataset.level = finding.level;

			// The MARK carries the severity, not the colour — see the colour rule
			// at the top of styles/tokens.css. `ok` and `info` are neutral grey;
			// only `warn` gets a hue, because only `warn` needs interrupting for.
			const glyph = document.createElement('span');
			glyph.className = 'finding-icon';
			glyph.textContent = FINDING_MARKS[finding.level] ?? 'i';
			glyph.setAttribute('aria-hidden', 'true');

			const text = document.createElement('div');
			const title = document.createElement('strong');
			title.textContent = finding.title;
			const detail = document.createElement('p');
			detail.textContent = finding.detail;
			text.append(title, detail);

			item.append(glyph, text);
			list.append(item);
		}
		this.findingsBody.append(list);
		this._sync();
	}
}
