/**
 * Saving the finished wrap.
 *
 * Everything is generated in the page and handed to the browser as a blob; no
 * server is involved at any point.
 *
 * Entry point for adding a format: EXPORTERS below.
 */

import * as THREE from 'three';

/**
 * Exporters are loaded on demand, for the same reason the loaders are — see
 * load.js. GLTFExporter is 20 KB gzipped on its own, and most sessions end
 * without exporting anything at all.
 */
const EXPORTERS = {
	obj: {
		label: 'OBJ',
		extension: 'obj',
		mime: 'text/plain',
		run: async (mesh) => {
			const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js');
			return new OBJExporter().parse(mesh);
		},
	},
	stl: {
		label: 'STL',
		extension: 'stl',
		mime: 'application/octet-stream',
		run: async (mesh) => {
			const { STLExporter } = await import('three/addons/exporters/STLExporter.js');
			// Binary STL: a dense wrap written as ASCII is roughly five times the
			// size and slower for anything downstream to read back.
			return new STLExporter().parse(mesh, { binary: true });
		},
	},
	glb: {
		label: 'GLB',
		extension: 'glb',
		mime: 'model/gltf-binary',
		run: async (mesh) => {
			const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
			return new Promise((resolve, reject) => {
				new GLTFExporter().parse(mesh, resolve, reject, { binary: true });
			});
		},
	},
};

export const EXPORT_FORMATS = Object.entries(EXPORTERS).map(([id, e]) => ({ id, label: e.label }));

/**
 * @param {THREE.BufferGeometry} geometry the wrap
 * @param {string} formatId one of EXPORT_FORMATS
 * @param {string} baseName filename without extension
 */
export async function exportWrap(geometry, formatId, baseName = 'wrap') {
	const exporter = EXPORTERS[formatId];
	if (!exporter) throw new Error(`Unknown export format "${formatId}"`);

	// The exporters walk an Object3D, so the geometry needs a host. A plain
	// material keeps the OBJ's .mtl reference and the GLB's material block
	// minimal rather than baking in whatever the viewport happened to be showing.
	const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
	mesh.name = baseName;

	// One Blob call covers all three return shapes: OBJExporter gives a string,
	// GLTFExporter an ArrayBuffer, and STLExporter a DataView. Blob accepts any
	// of them, so branching on the type would be three identical branches.
	const result = await exporter.run(mesh);
	const blob = new Blob([result], { type: exporter.mime });

	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = `${baseName}.${exporter.extension}`;
	anchor.click();
	// Revoking immediately can cancel the download in some browsers; a tick is
	// enough for the navigation to have been queued.
	setTimeout(() => URL.revokeObjectURL(url), 1000);

	return { bytes: blob.size, filename: anchor.download };
}
