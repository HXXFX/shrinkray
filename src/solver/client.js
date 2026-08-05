/**
 * Main-thread side of the solver worker: promises in, typed arrays out.
 *
 * Keeps the last loaded model so that cancelling — which terminates the worker
 * — can transparently rebuild the session in a fresh one. Callers never see
 * that happen beyond the time it takes.
 */

const WORKER_URL = new URL('./worker.js', import.meta.url);

export class SolverClient {
	/**
	 * @param {(fraction:number, label:string)=>void} onProgress
	 */
	constructor(onProgress = () => {}) {
		this.onProgress = onProgress;
		this.worker = null;
		this.pending = new Map();
		this.nextJobId = 1;
		this.loadedModel = null;   // kept so a cancelled worker can be rebuilt
		this.busy = false;
	}

	_ensureWorker() {
		if (this.worker) return this.worker;
		// A module worker, so it can `import` the same solver files the rest of
		// the app uses rather than needing a bundled copy.
		this.worker = new Worker(WORKER_URL, { type: 'module' });
		this.worker.onmessage = (event) => this._handleMessage(event.data);
		this.worker.onerror = (event) => {
			// A module-level failure (syntax error, bad import) surfaces here and
			// never reaches any individual job, so every waiting caller has to be
			// failed explicitly or the UI hangs on a promise that cannot settle.
			const error = new Error(`Solver worker failed: ${event.message || 'unknown error'}`);
			for (const { reject } of this.pending.values()) reject(error);
			this.pending.clear();
			this.busy = false;
		};
		return this.worker;
	}

	_handleMessage(data) {
		if (data.type === 'progress') {
			this.onProgress(data.fraction, data.label);
			return;
		}
		const entry = this.pending.get(data.jobId);
		if (!entry) return;
		this.pending.delete(data.jobId);
		this.busy = this.pending.size > 0;
		if (data.type === 'error') {
			const error = new Error(data.message);
			error.workerStack = data.stack;
			entry.reject(error);
		} else {
			entry.resolve(data);
		}
	}

	_post(type, payload, transfer = []) {
		const worker = this._ensureWorker();
		const jobId = this.nextJobId++;
		this.busy = true;
		return new Promise((resolve, reject) => {
			this.pending.set(jobId, { resolve, reject });
			worker.postMessage({ type, jobId, payload }, transfer);
		});
	}

	/**
	 * Send a mesh to the worker and build its acceleration structure.
	 *
	 * The arrays are copied rather than transferred because a copy is kept here
	 * for the rebuild-after-cancel path. That is a deliberate trade of memory
	 * against being able to cancel at all.
	 */
	async load(positions, indices) {
		this.loadedModel = { positions, indices };
		const copyP = positions.slice();
		const copyI = indices.slice();
		const { stats } = await this._post(
			'load', { positions: copyP, indices: copyI }, [copyP.buffer, copyI.buffer],
		);
		return stats;
	}

	async buildCage(preset, resolution, padding) {
		const data = await this._post('cage', { preset, resolution, padding });
		return {
			positions: data.positions,
			indices: data.indices,
			containment: data.containment,
			cached: data.cached,
		};
	}

	async shrink(options) {
		const data = await this._post('shrink', { options });
		return { positions: data.positions, indices: data.indices, stats: data.stats };
	}

	/**
	 * Stop whatever is running. Resolves once a replacement worker is ready with
	 * the model loaded again, so the next call can proceed immediately.
	 */
	async cancel() {
		if (!this.worker) return;
		this.worker.terminate();
		this.worker = null;
		const cancelled = new Error('Cancelled');
		cancelled.cancelled = true;
		for (const { reject } of this.pending.values()) reject(cancelled);
		this.pending.clear();
		this.busy = false;

		if (this.loadedModel) {
			await this.load(this.loadedModel.positions, this.loadedModel.indices);
		}
	}
}
