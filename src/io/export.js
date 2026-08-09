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
 * A copy of the imported model with its geometry baked into world space.
 *
 * The wrap the solver produces is already in world space, so the model has to be
 * put there too or the two would not line up in the saved file — the model would
 * sit wherever its own transforms happened to place it.
 *
 * BAKED THROUGH `getVertexPosition`, NOT read off the attribute. On a rigged or
 * morphed model the position attribute is the rest pose, which is not what is on
 * screen and not what the wrap was built around. Exporting that would hand back
 * a file whose wrap and model disagree — the same mistake that once put the cage
 * around a body that was not there. STL and OBJ have no concept of a skeleton,
 * so baking is the only way they can be correct at all.
 *
 * Materials and UVs come across untouched, so a GLB still carries the textures.
 * Callers must dispose the returned geometries; `disposeBaked` does it.
 */
function bakeToWorld(root) {
	const group = new THREE.Group();
	group.name = 'model';
	root.updateMatrixWorld(true);

	const vertex = new THREE.Vector3();
	const normalMatrix = new THREE.Matrix3();

	root.traverse((child) => {
		if (!child.isMesh || !child.geometry) return;
		const source = child.geometry;
		const position = source.getAttribute('position');
		if (!position) return;

		// Clone rather than build from scratch: uv, uv2 and vertex colour come
		// along unchanged, which is what keeps a GLB's textures working.
		const geometry = source.clone();

		/*
		 * Strip the deformation data, because it has already been APPLIED.
		 *
		 * getVertexPosition bakes both the skinning and the morph targets into
		 * the positions below. Leaving the inputs attached would have an importer
		 * deform an already-deformed mesh — the pose applied twice — and a plain
		 * Mesh carrying JOINTS_0/WEIGHTS_0 with no skin behind them is not valid
		 * glTF either, which GLTFExporter is entitled to choke on.
		 */
		geometry.deleteAttribute('skinIndex');
		geometry.deleteAttribute('skinWeight');
		geometry.morphAttributes = {};
		geometry.morphTargetsRelative = false;
		const baked = new Float32Array(position.count * 3);
		for (let i = 0; i < position.count; i++) {
			child.getVertexPosition(i, vertex);
			vertex.applyMatrix4(child.matrixWorld);
			baked[i * 3] = vertex.x; baked[i * 3 + 1] = vertex.y; baked[i * 3 + 2] = vertex.z;
		}
		geometry.setAttribute('position', new THREE.BufferAttribute(baked, 3));

		/*
		 * Normals: transformed for a static mesh, recomputed for a skinned one.
		 *
		 * three.js exposes getVertexPosition but has no equivalent for normals,
		 * so a skinned mesh's authored normals cannot be posed the same way.
		 * Recomputing loses hard edges where the file split them, which is a
		 * visible but small cost; keeping the rest-pose normals would light the
		 * model as though it were still in its bind pose, which is worse.
		 */
		const normal = geometry.getAttribute('normal');
		if (child.isSkinnedMesh || !normal) {
			geometry.deleteAttribute('normal');
			geometry.computeVertexNormals();
		} else {
			normalMatrix.getNormalMatrix(child.matrixWorld);
			for (let i = 0; i < normal.count; i++) {
				vertex.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
				normal.setXYZ(i, vertex.x, vertex.y, vertex.z);
			}
			normal.needsUpdate = true;
		}

		// A plain Mesh, never a SkinnedMesh: the geometry is already posed, and a
		// skinned node would have the exporter apply the skeleton a second time.
		const mesh = new THREE.Mesh(geometry, child.material);
		mesh.name = child.name || 'part';
		group.add(mesh);
	});

	return group;
}

/** Free only what bakeToWorld allocated. The materials are the model's own. */
function disposeBaked(group) {
	group.traverse((child) => { if (child.isMesh) child.geometry.dispose(); });
}

/**
 * @param {THREE.BufferGeometry} geometry the wrap
 * @param {string} formatId one of EXPORT_FORMATS
 * @param {string} baseName filename without extension
 * @param {THREE.Object3D|null} model include the imported model beside the wrap
 */
export async function exportWrap(geometry, formatId, baseName = 'wrap', model = null) {
	const exporter = EXPORTERS[formatId];
	if (!exporter) throw new Error(`Unknown export format "${formatId}"`);

	// The exporters walk an Object3D, so the geometry needs a host. A plain
	// material keeps the OBJ's .mtl reference and the GLB's material block
	// minimal rather than baking in whatever the viewport happened to be showing.
	const wrapMaterial = new THREE.MeshStandardMaterial();
	const wrapMesh = new THREE.Mesh(geometry, wrapMaterial);
	wrapMesh.name = 'wrap';

	// Named nodes, so the two are still tellable apart after import somewhere
	// else. STL flattens them — it has no node structure at all — which is worth
	// knowing before choosing it for a two-object export.
	let root = wrapMesh;
	let baked = null;
	if (model) {
		baked = bakeToWorld(model);
		root = new THREE.Group();
		root.name = baseName;
		root.add(wrapMesh, baked);
	} else {
		wrapMesh.name = baseName;
	}

	// One Blob call covers all three return shapes: OBJExporter gives a string,
	// GLTFExporter an ArrayBuffer, and STLExporter a DataView. Blob accepts any
	// of them, so branching on the type would be three identical branches.
	let result;
	try {
		result = await exporter.run(root);
	} finally {
		// Even on failure: these are throwaway copies of a possibly huge mesh.
		if (baked) disposeBaked(baked);
		wrapMaterial.dispose();
	}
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
