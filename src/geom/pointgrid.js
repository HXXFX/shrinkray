/**
 * Uniform spatial hash over a mesh's vertices, for nearest-*vertex* queries.
 *
 * The BVH answers "nearest point on the surface". Blender's Nearest Vertex wrap
 * method needs a different question — "nearest of the target's actual vertices"
 * — and the two give visibly different results on a coarse target: nearest
 * vertex snaps the wrap onto the target's corners and produces the faceted,
 * low-poly look that method exists for.
 *
 * A uniform grid rather than a k-d tree because vertices of a mesh are close to
 * uniformly distributed over its surface, which is the case a uniform grid is
 * good at, and it builds in one linear pass.
 */

export class PointGrid {
	/** @param {import('./mesh.js').IndexedMesh} mesh */
	constructor(mesh) {
		this.positions = mesh.positions;
		const count = mesh.vertexCount;
		const { min, size } = mesh.bounds;

		// Aim for roughly one vertex per cell. Cube-rooting the count gives the
		// cells per axis that achieves that for a volume-filling distribution;
		// surface distributions end up a little denser per cell, which is fine.
		const perAxis = Math.max(1, Math.min(128, Math.round(Math.cbrt(count))));
		this.min = min;
		this.cell = [
			Math.max(size[0] / perAxis, 1e-9),
			Math.max(size[1] / perAxis, 1e-9),
			Math.max(size[2] / perAxis, 1e-9),
		];
		this.dims = [perAxis, perAxis, perAxis];

		// CSR layout: count per cell, prefix sum, then fill. Avoids an array of
		// arrays and the allocation churn that comes with it.
		const cellCount = perAxis * perAxis * perAxis;
		const counts = new Uint32Array(cellCount);
		const cellOf = new Uint32Array(count);
		for (let i = 0; i < count; i++) {
			const c = this._cellIndex(
				this.positions[i * 3], this.positions[i * 3 + 1], this.positions[i * 3 + 2],
			);
			cellOf[i] = c;
			counts[c]++;
		}

		this.offsets = new Uint32Array(cellCount + 1);
		for (let c = 0; c < cellCount; c++) this.offsets[c + 1] = this.offsets[c] + counts[c];
		this.items = new Uint32Array(count);
		const cursor = this.offsets.slice(0, cellCount);
		for (let i = 0; i < count; i++) this.items[cursor[cellOf[i]]++] = i;
	}

	_clampAxis(v, axis) {
		return Math.max(0, Math.min(this.dims[axis] - 1, v));
	}

	_cellIndex(x, y, z) {
		const i = this._clampAxis(Math.floor((x - this.min[0]) / this.cell[0]), 0);
		const j = this._clampAxis(Math.floor((y - this.min[1]) / this.cell[1]), 1);
		const k = this._clampAxis(Math.floor((z - this.min[2]) / this.cell[2]), 2);
		return (k * this.dims[1] + j) * this.dims[0] + i;
	}

	/**
	 * Index of the nearest vertex to (x, y, z), or -1 on an empty mesh.
	 *
	 * Searches shells of cells outwards from the query cell and stops one shell
	 * after the first hit. The extra shell is not optional: a vertex found in
	 * the current shell can still be further away than one in the next, because
	 * a cell's far corner is further than a neighbouring cell's near face.
	 */
	nearest(x, y, z) {
		const ci = this._clampAxis(Math.floor((x - this.min[0]) / this.cell[0]), 0);
		const cj = this._clampAxis(Math.floor((y - this.min[1]) / this.cell[1]), 1);
		const ck = this._clampAxis(Math.floor((z - this.min[2]) / this.cell[2]), 2);
		const maxRing = Math.max(this.dims[0], this.dims[1], this.dims[2]);

		let best = -1;
		let bestD2 = Infinity;
		let foundAtRing = -1;

		for (let ring = 0; ring <= maxRing; ring++) {
			if (foundAtRing >= 0 && ring > foundAtRing + 1) break;

			for (let k = ck - ring; k <= ck + ring; k++) {
				if (k < 0 || k >= this.dims[2]) continue;
				for (let j = cj - ring; j <= cj + ring; j++) {
					if (j < 0 || j >= this.dims[1]) continue;
					for (let i = ci - ring; i <= ci + ring; i++) {
						if (i < 0 || i >= this.dims[0]) continue;
						// Only the shell, not the solid block — interior cells were
						// already visited on an earlier ring.
						const onShell = Math.abs(i - ci) === ring
							|| Math.abs(j - cj) === ring
							|| Math.abs(k - ck) === ring;
						if (!onShell) continue;

						const cell = (k * this.dims[1] + j) * this.dims[0] + i;
						for (let s = this.offsets[cell]; s < this.offsets[cell + 1]; s++) {
							const v = this.items[s];
							const dx = this.positions[v * 3] - x;
							const dy = this.positions[v * 3 + 1] - y;
							const dz = this.positions[v * 3 + 2] - z;
							const d2 = dx * dx + dy * dy + dz * dz;
							if (d2 < bestD2) { bestD2 = d2; best = v; }
						}
					}
				}
			}

			if (best >= 0 && foundAtRing < 0) foundAtRing = ring;
		}

		return best;
	}
}
