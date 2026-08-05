/**
 * Builds three.js materials from the declarations in src/config/materials.js,
 * plus the few fixed materials the viewport needs for itself.
 *
 * Entry point for changing how a preset looks: the config file. Entry point for
 * changing what a field *means*: here.
 */

import * as THREE from 'three';
import { findMaterialPreset } from '../config/materials.js';

/**
 * How opaque the un-shrunk wrap cage is drawn.
 *
 * The brief said "40% transparency". That phrase has two readings and this
 * takes the one that serves the purpose better: 0.4 opacity, so the model
 * inside is clearly visible through the cage. Set this to 0.6 for the other
 * reading — it is deliberately a single named constant so the choice is one
 * edit rather than a hunt.
 */
export const CAGE_PREVIEW_OPACITY = 0.4;

/**
 * Fields copied straight through when a preset declares them.
 *
 * Keeping this as a list rather than a spread means a typo in a preset is
 * ignored rather than assigned to a property three.js does not have — and it
 * documents exactly which properties a preset may use.
 */
const SCALAR_FIELDS = [
	'roughness', 'metalness', 'transmission', 'ior',
	'clearcoat', 'clearcoatRoughness', 'sheen', 'sheenRoughness',
	'iridescence', 'iridescenceIOR', 'specularIntensity', 'envMapIntensity',
];

const COLOUR_FIELDS = ['sheenColor', 'attenuationColor', 'specularColor'];

/**
 * Fields that are distances through the material, declared as fractions of
 * model size and scaled here.
 *
 * Same convention as the solver parameters, for the same reason: a thickness
 * of "0.015" has to mean the same thing on a 2 cm bolt and a 40 m building.
 * This is the only place that conversion happens.
 */
const RELATIVE_FIELDS = ['thickness', 'attenuationDistance'];

/**
 * @param {string} presetId
 * @param {object} overrides { tint?: string, opacity?: number }
 * @param {number} modelDiameter scales the volume distances above
 */
export function buildWrapMaterial(presetId, overrides = {}, modelDiameter = 1) {
	const preset = findMaterialPreset(presetId);
	const material = new THREE.MeshPhysicalMaterial();

	material.color = new THREE.Color().setStyle(overrides.tint || preset.color, THREE.SRGBColorSpace);

	for (const field of SCALAR_FIELDS) {
		if (preset[field] !== undefined) material[field] = preset[field];
	}
	for (const field of COLOUR_FIELDS) {
		if (preset[field] !== undefined) {
			material[field] = new THREE.Color().setStyle(preset[field], THREE.SRGBColorSpace);
		}
	}
	for (const field of RELATIVE_FIELDS) {
		if (preset[field] !== undefined) material[field] = preset[field] * modelDiameter;
	}
	if (preset.iridescenceThicknessRange) {
		material.iridescenceThicknessRange = preset.iridescenceThicknessRange.slice();
	}

	/*
	 * Opacity is the user's own fade, applied on top of whatever the preset
	 * does. It is NOT the same thing as the preset's transparency:
	 *
	 *   transmission — a physical property. Transparent plastic lets you see
	 *                  through it by refracting light, and does so at 100%
	 *                  opacity, because that is what plastic does.
	 *   opacity      — blending. It fades the whole material, refraction and
	 *                  highlights and all, towards invisible.
	 *
	 * Keeping them separate is why a preset no longer carries its own opacity
	 * default: the slider always means the same thing and always starts at 100%.
	 */
	const opacity = overrides.opacity ?? 1;

	switch (preset.mode) {
		case 'transmission':
			// Transmission is its own transparency mechanism and does not use the
			// blended path. Turning `transparent` on as well makes the wrap sort
			// against itself and flicker as the camera moves.
			material.transparent = opacity < 1;
			material.opacity = opacity;
			/*
			 * FRONT FACES ONLY. This was DoubleSide, on the reasoning that
			 * without back faces "the far wall of the wrap vanishes and it stops
			 * reading as an enclosed volume". That reasoning does not survive
			 * contact with transmission.
			 *
			 * Transmission already shows you what is behind the surface — it
			 * samples the scene and refracts it. Drawing the back faces as well
			 * means the far wall is ALSO transmissive, so the model behind it
			 * gets refracted twice with two different normals, and the two
			 * offset copies read as a doubled or ghosted image.
			 *
			 * Rendered side by side on the sample, DoubleSide produced heavy dark
			 * banding through the concave region that FrontSide does not.
			 */
			material.side = THREE.FrontSide;
			break;
		case 'alpha':
			material.transparent = true;
			material.opacity = opacity;
			material.depthWrite = false;
			material.side = THREE.DoubleSide;
			break;
		default:
			material.transparent = opacity < 1;
			material.opacity = opacity;
			material.side = THREE.FrontSide;
			break;
	}

	return material;
}

/**
 * The un-shrunk wrap cage, shown containing the model before a solve.
 *
 * depthWrite off and DoubleSide on so the model inside reads through it
 * cleanly: with depth writing on, the near hemisphere would occlude the model
 * regardless of its opacity.
 */
export function buildCagePreviewMaterial(accentColor = '#ff2d95') {
	return new THREE.MeshPhysicalMaterial({
		color: new THREE.Color().setStyle(accentColor, THREE.SRGBColorSpace),
		transparent: true,
		opacity: CAGE_PREVIEW_OPACITY,
		roughness: 0.25,
		metalness: 0,
		transmission: 0,
		side: THREE.DoubleSide,
		depthWrite: false,
	});
}

/**
 * Fallback shading for the imported model, used by the "Plain clay" option.
 * Deliberately plain and neutral — it is the reference the wrap is judged
 * against, so it should not compete with it.
 */
export function buildModelMaterial() {
	return new THREE.MeshStandardMaterial({
		color: new THREE.Color().setStyle('#8b8e95', THREE.SRGBColorSpace),
		roughness: 0.62,
		metalness: 0.05,
	});
}

/**
 * Wireframe overlay, drawn over a shaded mesh sharing the same geometry.
 *
 * polygonOffset pushes the shaded surface back a fraction so the lines are not
 * fighting it for the same depth values; without it the wireframe stipples in
 * and out as the camera moves, which looks like a rendering bug.
 */
export function buildWireframeMaterial(color = '#ff2d95', opacity = 0.55) {
	return new THREE.MeshBasicMaterial({
		color: new THREE.Color().setStyle(color, THREE.SRGBColorSpace),
		wireframe: true,
		transparent: opacity < 1,
		opacity,
		depthTest: true,
		polygonOffset: true,
		polygonOffsetFactor: -1,
		polygonOffsetUnits: -1,
	});
}
