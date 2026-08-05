/**
 * A single shared hover/focus tooltip.
 *
 * Descriptions used to sit permanently under every control, which made the
 * panel long and made the important thing — the control — harder to find. They
 * now live in here and appear only when asked for.
 *
 * WHY position: fixed AND A SINGLE SHARED ELEMENT, both of which are
 * load-bearing:
 *
 *   The panels scroll. An absolutely positioned tooltip inside a scrolling box
 *   counts towards that box's scroll extent, so a tooltip that sticks out to
 *   the side invents a horizontal scrollbar on content that fits perfectly
 *   well. Fixed positioning takes it out of the flow entirely. One shared node
 *   parked on <body> then means there is exactly one such element on the page
 *   rather than one per control.
 *
 * Shown on focus as well as hover, or the descriptions are unreachable by
 * keyboard and invisible on touch, where hover does not exist.
 */

/** Distance from the trigger, and the margin kept from the window edge. */
const GAP = 10;
const EDGE = 8;

export class Tooltip {
	constructor() {
		this.element = document.createElement('div');
		this.element.className = 'tooltip';
		this.element.setAttribute('role', 'tooltip');
		this.element.id = 'shared-tooltip';
		this.element.hidden = true;
		document.body.appendChild(this.element);
		this.current = null;

		// Scrolling moves the trigger but not a fixed element, so the tooltip
		// would detach and float over unrelated content. Cheaper and less jarring
		// to dismiss it than to track the trigger every frame.
		window.addEventListener('scroll', () => this.hide(), true);
		window.addEventListener('resize', () => this.hide());
	}

	/**
	 * Make `trigger` show `text` on hover and focus.
	 * @param {HTMLElement} trigger the row the pointer will be over
	 */
	attach(trigger, text) {
		if (!text) return;
		trigger.dataset.tip = text;
		trigger.setAttribute('aria-describedby', this.element.id);

		const show = () => this.show(trigger, trigger.dataset.tip);
		const hide = () => { if (this.current === trigger) this.hide(); };

		trigger.addEventListener('mouseenter', show);
		trigger.addEventListener('mouseleave', hide);
		// focusin/focusout rather than focus/blur: the focusable element is the
		// input inside the row, not the row itself, and only the -in variants
		// bubble up to where the listener is.
		trigger.addEventListener('focusin', show);
		trigger.addEventListener('focusout', hide);
	}

	/** Update the text of an already-attached trigger. */
	update(trigger, text) {
		trigger.dataset.tip = text ?? '';
		if (this.current === trigger) this.show(trigger, text);
	}

	show(trigger, text) {
		if (!text) { this.hide(); return; }
		this.current = trigger;
		this.element.textContent = text;
		this.element.hidden = false;

		const box = trigger.getBoundingClientRect();
		const tip = this.element.getBoundingClientRect();

		// Prefer the side with more room. The control panels hug the window
		// edges, so a tooltip that always opened one way would spend half its
		// life clamped against the frame.
		const roomRight = window.innerWidth - box.right;
		const openRight = roomRight >= tip.width + GAP + EDGE || roomRight > box.left;

		let left = openRight ? box.right + GAP : box.left - tip.width - GAP;
		left = Math.max(EDGE, Math.min(left, window.innerWidth - tip.width - EDGE));

		// Vertically centred on the trigger, then clamped into the window.
		let top = box.top + box.height / 2 - tip.height / 2;
		top = Math.max(EDGE, Math.min(top, window.innerHeight - tip.height - EDGE));

		this.element.style.left = `${Math.round(left)}px`;
		this.element.style.top = `${Math.round(top)}px`;
	}

	hide() {
		this.element.hidden = true;
		this.current = null;
	}
}
