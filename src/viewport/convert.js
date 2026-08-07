/**
 * The only bridge between IndexedMesh (what the solvers use) and three.js
 * BufferGeometry (what the renderer uses).
 *
 * Keeping the conversion in one file is what allows everything under geom/ and
 * solver/ to have no three.js import at all — which in turn is what lets that
 * code run inside a Web Worker, where there is no DOM and no renderer.
 */

import * as THREE from 'three';
import { IndexedMesh } from '../geom/mesh.js';

/** IndexedMesh -> BufferGeometry, with smooth normals computed on the way. */
export function toBufferGeometry(mesh) {
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
	geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
	geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.vertexNormals, 3));
	geometry.computeBoundingSphere();
	return geometry;
}

/** Raw arrays straight from the worker -> BufferGeometry. */
export function geometryFromArrays(positions, indices) {
	return toBufferGeometry(new IndexedMesh(positions, indices));
}

/**
 * Flatten an arbitrary three.js object into one IndexedMesh in world space.
 *
 * Imported files arrive as a hierarchy of meshes with their own transforms and
 * their own materials. The solvers have no concept of either — a shrinkwrap is
 * a single operation on a single surface — so everything is baked down here.
 *
 * Non-indexed geometry gets a trivial index buffer rather than being rejected:
 * STL has no index buffer at all, and it is one of the formats people most
 * often want to wrap.
 */
export function fromObject3D(root) {
	root.updateMatrixWorld(true);

	const positions = [];
	const indices = [];
	const vertex = new THREE.Vector3();
	let skipped = 0;

	// Collected on the way past, because this is the only moment the imported
	// hierarchy still exists — the solvers get a single anonymous surface, and
	// the right panel's Model and Textures sections would have nothing to report
	// if it were not gathered here.
	const parts = [];
	const materials = new Set();
	const attributes = new Set();

	root.traverse((object) => {
		if (!object.isMesh || !object.geometry) return;
		const geometry = object.geometry;
		const positionAttribute = geometry.getAttribute('position');
		if (!positionAttribute) { skipped++; return; }

		for (const name of Object.keys(geometry.attributes)) attributes.add(name);
		for (const material of (Array.isArray(object.material) ? object.material : [object.material])) {
			if (material) materials.add(material);
		}
		parts.push({
			name: object.name || '(unnamed)',
			triangles: (geometry.getIndex()?.count ?? positionAttribute.count) / 3,
		});

		const base = positions.length / 3;
		for (let i = 0; i < positionAttribute.count; i++) {
			/*
			 * `getVertexPosition`, NOT `fromBufferAttribute`.
			 *
			 * The position attribute holds the REST pose. For a rigged model that
			 * is not where the vertex is drawn: the GPU skins it from the bone
			 * matrices, and for a morphed model it blends the morph targets in as
			 * well. Reading the attribute directly gets the pose the artist
			 * modelled in, not the pose on screen — so the cage was built around a
			 * body that was not there, and the model sat outside its own wrap.
			 *
			 * Measured on the two reported files: the bounding-box centre moved by
			 * 53% of model size on a rigged cat, and 70% on a rigged figure whose
			 * height and depth were swapped outright (a Z-up USD whose up-axis
			 * correction lives in the skeleton, so the node matrix never sees it).
			 *
			 * Mesh.getVertexPosition applies morph targets; SkinnedMesh overrides
			 * it to apply bone transforms too. It returns MESH-LOCAL space, which
			 * is exactly what matrixWorld then expects — the same order the vertex
			 * shader uses. Do not reorder these two lines.
			 */
			object.getVertexPosition(i, vertex);
			vertex.applyMatrix4(object.matrixWorld);
			positions.push(vertex.x, vertex.y, vertex.z);
		}

		const index = geometry.getIndex();
		if (index) {
			for (let i = 0; i < index.count; i++) indices.push(base + index.getX(i));
		} else {
			for (let i = 0; i < positionAttribute.count; i++) indices.push(base + i);
		}
	});

	return {
		mesh: new IndexedMesh(new Float32Array(positions), new Uint32Array(indices)),
		skipped,
		source: {
			parts,
			attributes: [...attributes].sort(),
			materials: [...materials].map((m) => ({ name: m.name || '(unnamed)', type: m.type })),
			textures: collectTextures(materials),
		},
	};
}

/**
 * Which material slot each texture came from, in the order people care about.
 *
 * Keyed by the three.js property name so the labels stay honest — if a loader
 * fills a slot this list does not mention, the map simply is not reported,
 * which is better than reporting it under the wrong name.
 */
const TEXTURE_SLOTS = [
	['map', 'Base colour', true],
	['normalMap', 'Normal', false],
	['roughnessMap', 'Roughness', false],
	['metalnessMap', 'Metalness', false],
	['aoMap', 'Ambient occlusion', false],
	['emissiveMap', 'Emissive', true],
	['alphaMap', 'Alpha', false],
	['bumpMap', 'Bump', false],
	['displacementMap', 'Displacement', false],
	['clearcoatMap', 'Clearcoat', false],
	['specularMap', 'Specular', false],
];

function collectTextures(materials) {
	const found = [];
	const seen = new Set();

	for (const material of materials) {
		for (const [property, label, isColour] of TEXTURE_SLOTS) {
			const texture = material[property];
			if (!texture?.image) continue;

			// The same image is routinely bound to several slots and several
			// materials. Report it once, listing every slot it feeds.
			const image = texture.image;
			const key = texture.uuid;
			const existing = seen.has(key) ? found.find((t) => t.key === key) : null;
			if (existing) {
				if (!existing.slots.includes(label)) existing.slots.push(label);
				continue;
			}
			seen.add(key);

			const width = image.width ?? 0;
			const height = image.height ?? 0;
			found.push({
				key,
				slots: [label],
				name: texture.name || image.src?.split('/').pop() || '',
				width,
				height,
				// Colour maps are stored as sRGB, data maps (normals, roughness)
				// must be linear. Getting that wrong is a real and common bug in
				// exported assets, so it is worth showing.
				colorSpace: isColour ? 'sRGB' : 'linear',
				// Uncompressed RGBA, which is what it occupies on the GPU — not
				// what the file weighs on disk.
				bytes: width * height * 4,
				image,
			});
		}
	}

	return found;
}
