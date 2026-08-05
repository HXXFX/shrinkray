/**
 * Web Worker entry point — a thin message adapter around SolverSession.
 *
 * The solve is seconds of unbroken numeric work. On the main thread that would
 * freeze the viewport and, worse, freeze the progress bar reporting on it,
 * which is the one piece of UI whose entire job is to prove the app has not
 * hung.
 *
 * ON CANCELLATION: there is none in here, deliberately. A worker cannot receive
 * a message while it is inside a loop, so a cancel flag would only be read
 * between jobs — which is never, since there is only one job. The main thread
 * cancels by terminating this worker outright and starting a fresh one; see
 * solverClient.js. The cost is that the model has to be re-sent and its BVH
 * rebuilt afterwards, which is why cancel is not offered as a casual control.
 *
 * The alternative — polling a SharedArrayBuffer flag from inside the loops —
 * needs cross-origin isolation headers that GitHub Pages does not send, so it
 * is not available to this app at all.
 */

import { SolverSession } from './run.js';

const session = new SolverSession();

/**
 * Progress messages are throttled. Posting from inside the per-vertex loop
 * uncapped floods the main thread's message queue badly enough that the UI gets
 * *less* responsive than with no progress reporting at all.
 */
function makeProgressReporter(jobId) {
	let lastFraction = -1;
	let lastLabel = '';
	return (fraction, label) => {
		if (label === lastLabel && fraction - lastFraction < 0.005) return;
		lastFraction = fraction;
		lastLabel = label;
		self.postMessage({ type: 'progress', jobId, fraction, label });
	};
}

self.onmessage = (event) => {
	const { type, jobId, payload } = event.data;

	try {
		switch (type) {
			case 'load': {
				const stats = session.load(
					payload.positions, payload.indices, makeProgressReporter(jobId),
				);
				self.postMessage({ type: 'loaded', jobId, stats });
				break;
			}

			case 'cage': {
				const { cage, containment, cached } = session.buildCage(
					payload.preset, payload.resolution, payload.padding,
				);
				// Copies rather than transfers: the session keeps this cage as its
				// pristine preview copy, and transferring would detach the buffers
				// out from under it.
				self.postMessage({
					type: 'cage',
					jobId,
					containment,
					cached,
					positions: cage.positions.slice(),
					indices: cage.indices.slice(),
				});
				break;
			}

			case 'shrink': {
				const { mesh, stats } = session.shrink(payload.options, makeProgressReporter(jobId));
				const positions = mesh.positions;
				const indices = mesh.indices;
				self.postMessage(
					{ type: 'result', jobId, stats, positions, indices },
					// Transferred, not copied: a dense wrap is tens of megabytes and
					// structured-cloning it costs more than the last few solver
					// passes did. `mesh` is dead after this line.
					[positions.buffer, indices.buffer],
				);
				break;
			}

			default:
				throw new Error(`Unknown worker message "${type}"`);
		}
	} catch (error) {
		self.postMessage({
			type: 'error',
			jobId,
			message: error?.message ?? String(error),
			stack: error?.stack ?? '',
		});
	}
};
