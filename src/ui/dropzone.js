/**
 * Drag-and-drop onto the 3D view.
 *
 * The visible drop target is the whole viewport rather than a small rectangle,
 * because that is where someone is already looking when they decide to load
 * something.
 *
 * The overlay only appears while a drag is actually in progress. An always-on
 * "drop a model here" panel would have to be dismissed once a model exists,
 * which is exactly the pattern that leaves people with no visible way to load a
 * second file — hence the explicit Open button in the Load section, which never
 * goes away.
 */

export function installDropzone(element, overlay, onFiles) {
	// dragenter/dragleave fire for every child element the pointer crosses, so a
	// simple boolean flickers. Counting entries and exits is the standard fix.
	let depth = 0;

	const show = () => overlay.classList.add('is-active');
	const hide = () => { depth = 0; overlay.classList.remove('is-active'); };

	element.addEventListener('dragenter', (event) => {
		event.preventDefault();
		depth++;
		show();
	});

	element.addEventListener('dragover', (event) => {
		// Without preventDefault on dragover the drop event never fires and the
		// browser navigates to the file instead — which looks like the app
		// crashing.
		event.preventDefault();
		event.dataTransfer.dropEffect = 'copy';
	});

	element.addEventListener('dragleave', (event) => {
		event.preventDefault();
		depth--;
		if (depth <= 0) hide();
	});

	element.addEventListener('drop', (event) => {
		event.preventDefault();
		hide();
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (files.length > 0) onFiles(files);
	});

	// A drag that ends outside the window never fires drop or a final
	// dragleave, which would strand the overlay on screen.
	window.addEventListener('dragend', hide);
	window.addEventListener('drop', (event) => {
		if (!element.contains(event.target)) hide();
	});
}
