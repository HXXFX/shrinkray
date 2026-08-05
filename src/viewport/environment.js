/**
 * Turns an environment declaration from src/config/environments.js into a
 * prefiltered cube map three.js can use for image-based lighting.
 *
 * The technique is the one three.js's own RoomEnvironment uses: build a small
 * scene of emissive planes, render it into a cube map, and run PMREM over that
 * to produce the roughness mip chain a physical material samples. The
 * difference here is that the arrangement of planes is data rather than code,
 * so a lighting setup can be retuned by editing numbers in a config file.
 *
 * Entry point for adding or retuning a lighting preset: that config file, not
 * this one. This file should not need to change to add an environment.
 */

import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { DEFAULT_ENV_BLUR } from '../config/environments.js';

/**
 * Emissive material for a light card.
 *
 * Intensity is baked into the colour rather than applied afterwards because a
 * MeshBasicMaterial has no intensity of its own — it emits exactly its colour.
 * THREE.Color holds unclamped floats, so values above 1 are genuinely brighter
 * light and survive into the half-float render target PMREM uses.
 */
function cardMaterial(hex, intensity) {
	const color = new THREE.Color().setStyle(hex, THREE.SRGBColorSpace);
	color.multiplyScalar(intensity);
	return new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide });
}

/**
 * Vertical gradient for the surround, drawn on a 2 x 256 canvas.
 *
 * The surround is what fills every direction no card points at. Without it a
 * model shows pure black in most of its reflections, which reads as broken
 * rather than as dramatic.
 */
function gradientTexture(top, bottom) {
	const canvas = document.createElement('canvas');
	canvas.width = 2;
	canvas.height = 256;
	const ctx = canvas.getContext('2d');
	const gradient = ctx.createLinearGradient(0, 0, 0, 256);
	gradient.addColorStop(0, top);
	gradient.addColorStop(1, bottom);
	ctx.fillStyle = gradient;
	ctx.fillRect(0, 0, 2, 256);

	const texture = new THREE.CanvasTexture(canvas);
	texture.colorSpace = THREE.SRGBColorSpace;
	return texture;
}

/** Build the throwaway scene that gets captured into the cube map. */
function buildLightScene(declaration) {
	const scene = new THREE.Scene();

	const surround = new THREE.Mesh(
		new THREE.SphereGeometry(12, 32, 24),
		new THREE.MeshBasicMaterial({
			map: gradientTexture(declaration.gradient.top, declaration.gradient.bottom),
			side: THREE.BackSide,
		}),
	);
	scene.add(surround);

	for (const card of declaration.cards) {
		const mesh = new THREE.Mesh(
			new THREE.PlaneGeometry(card.size[0], card.size[1]),
			cardMaterial(card.color, card.intensity),
		);
		// Positions in the declaration are on a unit-ish scale; spread them out
		// so the cards sit well clear of where the model will be. The model is
		// never actually in this scene — only its reflections care — but a card
		// too close to the origin produces a visibly distorted reflection.
		mesh.position.set(card.position[0] * 5, card.position[1] * 5, card.position[2] * 5);
		mesh.lookAt(0, 0, 0);
		scene.add(mesh);
	}

	return scene;
}

export class EnvironmentLibrary {
	/** @param {THREE.WebGLRenderer} renderer */
	constructor(renderer) {
		this.renderer = renderer;
		this.pmrem = new THREE.PMREMGenerator(renderer);
		// Compiling the equirectangular shader up front avoids a visible stall
		// the first time a user loads their own .hdr.
		this.pmrem.compileEquirectangularShader();
		this.cache = new Map();
		this.custom = null;
	}

	/**
	 * Prefiltered cube map for a declaration, built once and cached.
	 * @param {object} declaration entry from config/environments.js
	 */
	get(declaration) {
		const cached = this.cache.get(declaration.id);
		if (cached) return cached;

		const scene = buildLightScene(declaration);
		// Per-environment blur. A hard studio wants almost none; a softbox wants
		// a lot. One global value made the soft presets blotchy and the hard ones
		// mushy at the same time. See the tuning notes in config/environments.js.
		const target = this.pmrem.fromScene(scene, declaration.blur ?? DEFAULT_ENV_BLUR);

		// The source scene has done its job; its geometries and textures would
		// otherwise sit in GPU memory for the lifetime of the page.
		scene.traverse((object) => {
			if (!object.isMesh) return;
			object.geometry.dispose();
			object.material.map?.dispose();
			object.material.dispose();
		});

		this.cache.set(declaration.id, target.texture);
		return target.texture;
	}

	/**
	 * Load a user's own .hdr and prefilter it.
	 *
	 * The file is read from a blob URL created in the page — it is never
	 * uploaded anywhere, which is worth saying out loud in the UI too.
	 */
	async loadCustom(file) {
		const url = URL.createObjectURL(file);
		try {
			const loader = new RGBELoader();
			const texture = await loader.loadAsync(url);
			texture.mapping = THREE.EquirectangularReflectionMapping;
			const target = this.pmrem.fromEquirectangular(texture);
			texture.dispose();
			this.custom?.dispose();
			this.custom = target.texture;
			return this.custom;
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	dispose() {
		for (const texture of this.cache.values()) texture.dispose();
		this.cache.clear();
		this.custom?.dispose();
		this.pmrem.dispose();
	}
}
