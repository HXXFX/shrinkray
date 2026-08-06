/**
 * Identity and provenance, in one place so the wordmark, the page title, the
 * credit plate and the export filenames cannot drift apart.
 */

export const SITE = {
	name: 'Shrink Ray',
	/** Lowercase, as the wordmark sets it. */
	wordmark: 'shrink ray',
	tagline: '3D shrinkwrap, in the browser',
	privacy: 'Runs entirely on your machine. Nothing is uploaded.',

	imprint: {
		label: 'A Windnoise Solution',
		url: 'https://windnoise.org',
	},

	author: {
		handle: 'HXXFX',
		/**
		 * The handle links to THIS PROJECT'S REPOSITORY, not to the GitHub
		 * profile — from inside the app the useful destination is the source of
		 * the thing you are looking at, and the repo header carries the handle
		 * anyway, so the profile is one hop away rather than lost.
		 */
		repository: 'https://github.com/HXXFX/shrinkray',
	},

	/**
	 * The second line of the credit plate.
	 *
	 * Held here rather than typed into the markup so the year cannot drift out of
	 * step with the one in LICENSE — they are a pair, and a notice that disagrees
	 * with the licence file beside it is worse than no notice.
	 *
	 * NOT derived from `new Date()`. A copyright year is the year of publication,
	 * not the year the page happens to be open; rolling it forward automatically
	 * would restate the claim every January without anything having been
	 * published.
	 */
	copyright: {
		year: 2026,
		holder: 'Windnoise',
		reserved: 'All rights reserved',
	},

	/** Base name for exported files. */
	exportBaseName: 'shrinkray-wrap',
};
