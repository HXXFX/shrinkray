/**
 * The 3D viewport: renderer, camera, and the three objects that can be in the
 * scene (the model, the wrap sheet before shrinking, the finished wrap).
 *
 * Renders on demand rather than in a continuous loop. A shrinkwrap tool spends
 * most of its life sitting still while someone reads a slider label, and a
 * permanent requestAnimationFrame loop would keep a discrete GPU spun up the
 * whole time for no visible benefit. Anything that changes what is on screen
 * calls invalidate().
 *
 * Entry points:
 *   what is in the scene   -> setModel / setCage / setWrap
 *   how it is drawn        -> applyDisplay
 *   lighting and backdrop  -> applyEnvironment / applyBackground
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EnvironmentLibrary } from './environment.js';
import {
	buildWrapMaterial,
	buildCagePreviewMaterial,
	buildModelMaterial,
	buildWireframeMaterial,
} from './materials.js';
import { findEnvironment, findBackground, CUSTOM_ENVIRONMENT_ID } from '../config/environments.js';

/**
 * Cutoff used when a model's blended materials are pushed into the opaque queue
 * so they survive the transmission pass — see `_syncModelTransparency`.
 *
 * Mid-range on purpose. Lower keeps nearly every texel and lets faint alpha
 * read as solid; higher eats the soft edge of a decal. Half is the usual
 * choice for masked materials and is what glTF's alphaCutoff defaults to.
 */
const MODEL_CUTOUT_ALPHA = 0.5;

export class Viewport {
	/** @param {HTMLElement} container */
	constructor(container, { accentColor = '#ff2d95' } = {}) {
		this.container = container;
		this.accentColor = accentColor;
		this.needsRender = true;

		this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
		// Capped at 2: beyond that the transmission pass, which re-renders the
		// scene into an offscreen target, costs more than the extra sharpness is
		// worth on a 4K display.
		this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
		this.renderer.toneMapping = THREE.NeutralToneMapping;
		this.renderer.toneMappingExposure = 1;
		container.appendChild(this.renderer.domElement);

		this.scene = new THREE.Scene();
		this.camera = new THREE.PerspectiveCamera(38, 1, 0.01, 1000);
		this.camera.position.set(2.6, 1.8, 3.2);

		this.controls = new OrbitControls(this.camera, this.renderer.domElement);
		this.controls.enableDamping = true;
		this.controls.dampingFactor = 0.08;
		this.controls.addEventListener('change', () => this.invalidate());

		this.environments = new EnvironmentLibrary(this.renderer);

		this.modelMaterial = buildModelMaterial();
		this.cageMaterial = buildCagePreviewMaterial(accentColor);
		// Seeded so the first setModel can rebuild it at the real model scale,
		// whichever order the app happens to call setModel and applyWrapMaterial
		// in. modelDiameter is still 1 here — that is the whole problem this
		// pairing exists to fix, so the two must be written together.
		this._wrapSpec = { presetId: 'plastic', overrides: {} };
		this.wrapMaterial = buildWrapMaterial(this._wrapSpec.presetId);
		this.wireMaterial = buildWireframeMaterial(accentColor);
		// Lighter wire over the model so the wrap's own wireframe stays the one
		// being read when both are on screen.
		this.modelWireMaterial = buildWireframeMaterial('#e6e6ea', 0.28);

		this.model = null;                  // the imported Object3D, materials intact
		this.modelWire = null;              // Group of overlay meshes sharing its geometry
		this.modelOriginalMaterials = null; // so clay mode is reversible
		this.modelMaterialMode = 'original';
		// Separate from modelOriginalMaterials on purpose: that one swaps whole
		// materials for clay mode, this one flips two flags on the materials that
		// are there. They must not be merged — clay can be toggled while a wrap is
		// on screen, and each has to unwind independently.
		this._modelForcedOpaque = false;
		this._forcedOpaqueMaterials = null;
		this.cage = null;
		this.wrap = null;
		this.wrapWire = null;
		this.modelDiameter = 1;

		this._observeResize();
		this._loop();
	}

	invalidate() { this.needsRender = true; }

	_observeResize() {
		const resize = () => {
			const { clientWidth: w, clientHeight: h } = this.container;
			if (w === 0 || h === 0) return;
			this.renderer.setSize(w, h, false);
			this.camera.aspect = w / h;
			this.camera.updateProjectionMatrix();
			this.invalidate();
		};
		new ResizeObserver(resize).observe(this.container);
		resize();
	}

	_loop() {
		requestAnimationFrame(() => this._loop());
		// Damping keeps moving the camera for a few frames after the pointer
		// stops, so update() has to run every frame; it returns true while it is
		// still settling, which is exactly when another render is needed.
		if (this.controls.update()) this.needsRender = true;
		if (!this.needsRender) return;
		this.needsRender = false;
		this.renderer.render(this.scene, this.camera);
	}

	/* --- scene contents ------------------------------------------------ */

	_replace(current, geometry, material) {
		if (current) {
			this.scene.remove(current);
			current.geometry.dispose();
		}
		if (!geometry) return null;
		const mesh = new THREE.Mesh(geometry, material);
		this.scene.add(mesh);
		return mesh;
	}

	/**
	 * Show the imported model.
	 *
	 * Takes the loader's own Object3D — the hierarchy with its materials and
	 * textures intact — NOT the flattened surface handed to the solvers. Those
	 * are two different things on purpose; see the note at the end of
	 * io/load.js. Passing the solver's copy here is what made every imported
	 * model render as featureless grey.
	 */
	setModel(object) {
		this._disposeModel();
		if (!object) { this.invalidate(); return; }

		this.model = object;
		this.scene.add(object);

		// Remember each mesh's own material so the clay view can be switched on
		// and off without reloading the file.
		this.modelOriginalMaterials = new Map();
		this.modelWire = new THREE.Group();
		object.traverse((child) => {
			if (!child.isMesh) return;
			this.modelOriginalMaterials.set(child, child.material);
			/*
			 * The wireframe overlay shares the shaded mesh's geometry rather than
			 * building a WireframeGeometry of its own; on a dense model that is
			 * the difference between a few megabytes and a few hundred.
			 *
			 * CLONED, not constructed as a plain Mesh. A plain Mesh holding a
			 * SkinnedMesh's geometry draws the REST pose, because skinning lives
			 * in the object (skeleton, bindMatrix) and not in the geometry — so on
			 * a rigged model the wireframe detached from the body it was meant to
			 * overlay. Cloning carries the skeleton, the bind matrices and the
			 * morph influences across for free, and keeps plain meshes working
			 * exactly as before.
			 *
			 * `clone(false)` is deliberate: a recursive clone would also duplicate
			 * any bones parented under the mesh, giving the overlay its own
			 * skeleton that no longer tracks the model's.
			 */
			const wire = child.clone(false);
			wire.material = this.modelWireMaterial;
			// Copied rather than parented, so toggling the shaded model's
			// visibility cannot take the wireframe with it.
			child.updateWorldMatrix(true, false);
			wire.matrix.copy(child.matrixWorld);
			wire.matrixAutoUpdate = false;
			this.modelWire.add(wire);
		});
		this.scene.add(this.modelWire);

		// `precise` (the second argument) is required, not an optimisation knob.
		// Without it Box3 uses each geometry's cached bounding box, which for a
		// rigged mesh describes the REST pose; precise walks the vertices through
		// getVertexPosition and so sees the posed model. modelDiameter scales the
		// wrap material's thickness, so a rest-pose figure gives every rigged
		// import the wrong film thickness.
		const box = new THREE.Box3().setFromObject(object, true);
		this.modelDiameter = box.isEmpty() ? 1 : box.getSize(new THREE.Vector3()).length();

		/*
		 * THE WRAP MATERIAL HAS TO BE REBUILT HERE, because `thickness` and
		 * `attenuationDistance` are fractions of model size baked into the
		 * material at construction — they cannot follow modelDiameter on their
		 * own. Without this the wrap keeps whatever scale it was built at, which
		 * for the material made in the constructor is a modelDiameter of 1.
		 *
		 * That was wrong for every model, and invisible for years of them,
		 * because it failed in the safe direction: the old bundled sample was
		 * 11.9 across, so a film asked for 1.5% thickness got 0.015 world units
		 * — a twelfth of the intent — and a too-thin film still looks like a
		 * film. Swapping in a 0.094-wide sample flipped the sign of the error:
		 * the same 0.015 became 16% of the model's size, ten times the intent,
		 * and Transparent plastic started rendering as a slab of glass with
		 * refraction and absorption to match.
		 *
		 * The lesson worth keeping: a relative quantity resolved ONCE, at a
		 * moment when the thing it is relative to is not yet known, is a bug
		 * waiting for someone to change the scale.
		 */
		if (this._wrapSpec) {
			this.applyWrapMaterial(this._wrapSpec.presetId, this._wrapSpec.overrides);
		}

		this.applyModelMaterial(this.modelMaterialMode);
		this.invalidate();
	}

	_disposeModel() {
		if (this.modelWire) {
			this.scene.remove(this.modelWire);
			this.modelWire = null;
		}
		if (!this.model) return;
		// Before dispose: these materials are about to be destroyed, but the map
		// holding them must not outlive them and reach a new model's materials.
		this._releaseForcedOpaque();
		this.scene.remove(this.model);
		// Only geometries and materials that came with the file. The shared clay
		// and wireframe materials are owned by this class and must survive.
		this.model.traverse((child) => {
			if (!child.isMesh) return;
			child.geometry.dispose();
			const original = this.modelOriginalMaterials?.get(child);
			for (const material of [original].flat()) {
				if (!material) continue;
				for (const key of Object.keys(material)) {
					const value = material[key];
					if (value?.isTexture) value.dispose();
				}
				material.dispose();
			}
		});
		this.model = null;
		this.modelOriginalMaterials = null;
	}

	/**
	 * 'original' shows the file's own materials; 'clay' replaces them with a
	 * neutral one so the geometry can be judged without texture detail getting
	 * in the way.
	 */
	applyModelMaterial(mode) {
		this.modelMaterialMode = mode;
		if (!this.model || !this.modelOriginalMaterials) return;
		// Release BEFORE reassigning: the saved flags are keyed by material, and
		// swapping in clay would strand the file's own materials mid-edit.
		this._releaseForcedOpaque();
		for (const [mesh, original] of this.modelOriginalMaterials) {
			mesh.material = mode === 'clay' ? this.modelMaterial : original;
		}
		this._syncModelTransparency();
		this.invalidate();
	}

	setCage(geometry) {
		this.cage = this._replace(this.cage, geometry, this.cageMaterial);
		this.invalidate();
	}

	setWrap(geometry) {
		if (this.wrapWire) { this.scene.remove(this.wrapWire); this.wrapWire = null; }
		this.wrap = this._replace(this.wrap, geometry, this.wrapMaterial);
		if (this.wrap) {
			this.wrapWire = new THREE.Mesh(geometry, this.wireMaterial);
			this.scene.add(this.wrapWire);
		}
		// A wrap appearing or going away changes whether the model has to be in
		// the opaque queue.
		this._syncModelTransparency();
		this.invalidate();
	}

	/* --- appearance ----------------------------------------------------- */

	/**
	 * @param {object} view current values of the `scope: 'view'` parameters
	 */
	applyDisplay(view) {
		const shaded = view.display === 'shaded' || view.display === 'both';
		const wire = view.display === 'wireframe' || view.display === 'both';
		const showModel = view.show === 'model' || view.show === 'both';
		// "Wrap" means the finished wrap once there is one, and the un-shrunk
		// sheet before that — they occupy the same slot in the workflow, and
		// showing both at once means looking at the before and after shapes in
		// the same place, which is unreadable.
		const showWrap = view.show === 'wrap' || view.show === 'both';

		if (this.model) this.model.visible = showModel && shaded;
		if (this.modelWire) this.modelWire.visible = showModel && wire;
		if (view.modelMaterial && view.modelMaterial !== this.modelMaterialMode) {
			this.applyModelMaterial(view.modelMaterial);
		}

		if (this.cage) this.cage.visible = showWrap && !this.wrap;
		if (this.wrap) this.wrap.visible = showWrap && shaded;
		if (this.wrapWire) this.wrapWire.visible = showWrap && wire;

		this._syncModelTransparency();
		this.invalidate();
	}

	/**
	 * Put the model's materials in the OPAQUE queue while it is being viewed
	 * through a transmissive wrap, and hand them back the moment it is not.
	 *
	 * THE PROBLEM. three.js fills the buffer that a transmissive material samples
	 * from the opaque render list alone — `renderObjects(opaqueObjects, ...)` in
	 * WebGLRenderer's transmission pass. Anything with `transparent: true` is
	 * never drawn into it, so a model whose materials declare alpha blending is
	 * simply ABSENT when you look at it through the wrap. Reported as "the
	 * texture disappears"; it is the whole mesh, and it comes back when the
	 * camera ends up inside the shell, because then nothing is being sampled
	 * through transmission at all.
	 *
	 * Measured on a rigged GT3 car: 74 of its 106 materials are flagged
	 * transparent, and the body vanished while the wheels — the 32 that are not
	 * flagged — stayed visible.
	 *
	 * WHY NOT FIX IT AT IMPORT. The flag is correct. Those materials genuinely
	 * declare opacity from their texture's alpha (USDComposer only sets it when
	 * the USD material connects opacity), and the alpha is genuinely partial:
	 * 7.9% of texels at native resolution, so it is not a cutout misread as a
	 * blend. Forcing them opaque for good would change the model in Model view
	 * too, where nothing is wrong.
	 *
	 * WHAT THIS DOES. `alphaTest` keeps a material in the opaque queue while
	 * still discarding its clear texels, so glass and decal cutouts survive as
	 * hard-edged holes rather than turning into solid panels. The trade is real
	 * but confined: soft alpha edges harden, and only while a transmissive wrap
	 * is on screen, where the alternative is seeing no model whatsoever.
	 *
	 * Restoring is not optional. These are the file's own materials, `dispose`
	 * runs over them in clearModel, and a user switching back to Model view must
	 * get exactly what the artist authored.
	 */
	_syncModelTransparency() {
		const wrapIsTransmissive = !!(this.wrap?.visible && this.wrapMaterial?.transmission > 0);
		const wanted = wrapIsTransmissive && !!this.model?.visible;
		if (wanted === this._modelForcedOpaque) return;

		if (wanted) {
			// Keyed by material, not by mesh: one material is often shared by many
			// meshes, and restoring it once per mesh would overwrite the saved
			// values with the already-modified ones.
			this._forcedOpaqueMaterials = new Map();
			this.model.traverse((child) => {
				if (!child.isMesh) return;
				for (const material of [child.material].flat()) {
					// `transmission` matters as much as `transparent`, and catching
					// only the latter missed an entire second way in. three.js sorts
					// a material with transmission into its TRANSMISSIVE list, which
					// the transmission pass excludes just as it excludes transparent
					// ones — so a model with glass of its own disappears through the
					// wrap exactly like a blended one.
					//
					// It reads as corruption rather than absence, which is why it was
					// reported as "the texture is messed up": on a boot with 11 of 53
					// materials transmissive, the translucent red upper dropped out
					// and the green base layer beneath it showed through instead. The
					// model looked wrongly textured, not partly missing.
					if (!material) continue;
					const blended = material.transparent || material.transmission > 0;
					if (!blended) continue;
					if (this._forcedOpaqueMaterials.has(material)) continue;
					this._forcedOpaqueMaterials.set(material, {
						transparent: material.transparent,
						alphaTest: material.alphaTest,
						transmission: material.transmission,
					});
					// Zeroing transmission drops the see-through look of those parts
					// for as long as the wrap is up. They keep their own colour and
					// maps, so the model still reads as itself — measured on that
					// boot, the wrapped view became indistinguishable from the
					// unwrapped one.
					const wasTransparent = material.transparent;
					if (material.transmission > 0) material.transmission = 0;
					material.transparent = false;
					/*
					 * A cutout ONLY for materials that were actually blended. A
					 * purely transmissive one never used its alpha channel, so
					 * handing it a cutoff would punch holes that were never there.
					 *
					 * THE CUTOFF DEPENDS ON `opacity`, and getting this wrong makes
					 * the model vanish rather than merely look different.
					 *
					 * alphaTest discards a fragment when its FINAL alpha — the map's
					 * alpha multiplied by `opacity` — falls below the cutoff. On a
					 * surface faded to 0.45, a 0.5 cutoff is below every fragment it
					 * has, so the whole mesh is discarded: exactly the disappearance
					 * this method exists to prevent, reintroduced by the cure.
					 *
					 * A uniform fade cannot be expressed as a cutout at all, so it is
					 * shown solid instead. Losing the fade is a smaller lie than
					 * losing the model, and it lasts only while the wrap is on screen.
					 */
					if (wasTransparent) {
						material.alphaTest = material.opacity < 1 ? 0 : MODEL_CUTOUT_ALPHA;
					}
					material.needsUpdate = true;
				}
			});
			this._modelForcedOpaque = true;
		} else {
			this._releaseForcedOpaque();
		}
	}

	/**
	 * Run `fn(model)` with the file's OWN materials in place, then put the
	 * viewport back exactly as it was.
	 *
	 * Export needs this. Two things in here quietly replace a model's materials
	 * for display reasons — clay mode, and the opaque-queue forcing that makes
	 * the model visible through a transmissive wrap — and neither belongs in a
	 * saved file. Without this, the same export would produce different
	 * materials depending on which view happened to be on screen: cut-out
	 * alpha if the wrap was showing, flat grey clay if that was toggled.
	 *
	 * This is the one deliberate exception to what-you-see-is-what-you-get.
	 * Clay is a way of looking at geometry, not a material anyone means to keep,
	 * and the alphaTest swap is an internal workaround for a renderer
	 * limitation. "Download the model" means the model as it was imported.
	 */
	async withAuthoredModel(fn) {
		const clay = this.modelMaterialMode === 'clay' && this.modelOriginalMaterials;
		this._releaseForcedOpaque();
		if (clay) {
			for (const [mesh, original] of this.modelOriginalMaterials) mesh.material = original;
		}
		try {
			return await fn(this.model);
		} finally {
			if (clay) {
				for (const [mesh] of this.modelOriginalMaterials) mesh.material = this.modelMaterial;
			}
			this._syncModelTransparency();
			this.invalidate();
		}
	}

	/**
	 * Hand back every material this class modified.
	 *
	 * Call before anything that reassigns `mesh.material` or disposes the model —
	 * clay mode, a new import, clearModel. The saved values are keyed by the
	 * material object, so once a mesh stops pointing at it there is no route back
	 * to it and the file's own material would be left permanently cut out.
	 */
	_releaseForcedOpaque() {
		if (this._forcedOpaqueMaterials) {
			for (const [material, saved] of this._forcedOpaqueMaterials) {
				material.transparent = saved.transparent;
				material.alphaTest = saved.alphaTest;
				material.transmission = saved.transmission;
				material.needsUpdate = true;
			}
			this._forcedOpaqueMaterials = null;
		}
		this._modelForcedOpaque = false;
	}

	/**
	 * Remembered so the material can be rebuilt when the MODEL changes, not only
	 * when the user picks a different one — see the note in setModel.
	 */
	applyWrapMaterial(presetId, overrides) {
		this._wrapSpec = { presetId, overrides };
		this.wrapMaterial.dispose();
		this.wrapMaterial = buildWrapMaterial(presetId, overrides, this.modelDiameter);
		if (this.wrap) this.wrap.material = this.wrapMaterial;
		// Switching between a transmission film and an opaque one (cloth, clay,
		// foil) changes whether the model needs forcing at all.
		this._syncModelTransparency();
		this.invalidate();
	}

	applyEnvironment(id, intensity, rotationDegrees) {
		if (id === CUSTOM_ENVIRONMENT_ID) {
			if (this.environments.custom) this.scene.environment = this.environments.custom;
		} else {
			this.scene.environment = this.environments.get(findEnvironment(id));
		}
		this.scene.environmentIntensity = intensity;
		const radians = THREE.MathUtils.degToRad(rotationDegrees);
		this.scene.environmentRotation = new THREE.Euler(0, radians, 0);
		this.scene.backgroundRotation = new THREE.Euler(0, radians, 0);
		this.invalidate();
	}

	async loadCustomEnvironment(file) {
		const texture = await this.environments.loadCustom(file);
		this.scene.environment = texture;
		this.invalidate();
		return texture;
	}

	/**
	 * Backdrop. Independent of the lighting on purpose — see the note in
	 * config/environments.js.
	 */
	applyBackground(id) {
		const background = findBackground(id);
		if (background.color === null) {
			this.scene.background = this.scene.environment;
			this.scene.backgroundBlurriness = 0.25;
		} else {
			this.scene.background = new THREE.Color().setStyle(background.color, THREE.SRGBColorSpace);
			this.scene.backgroundBlurriness = 0;
		}
		this.invalidate();
	}

	/* --- camera --------------------------------------------------------- */

	/** Frame everything currently in the scene. */
	frameContents({ animate = false } = {}) {
		const box = new THREE.Box3();
		for (const object of [this.model, this.cage, this.wrap]) {
			// precise, for the same reason as in setModel: a rigged model's
			// cached bounding box is its rest pose, and framing the camera on
			// that puts the actual model off-centre or out of shot.
			if (object?.visible !== false && object) box.expandByObject(object, true);
		}
		if (box.isEmpty()) return;

		const sphere = box.getBoundingSphere(new THREE.Sphere());
		const fov = THREE.MathUtils.degToRad(this.camera.fov);
		// Account for a narrow viewport: with a portrait aspect ratio the
		// horizontal field of view is the limiting one, and fitting to the
		// vertical alone crops the sides.
		const horizontalFov = 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect);
		const distance = sphere.radius / Math.sin(Math.min(fov, horizontalFov) / 2);

		const direction = new THREE.Vector3()
			.subVectors(this.camera.position, this.controls.target)
			.normalize();
		if (direction.lengthSq() < 1e-6) direction.set(0.6, 0.42, 0.75).normalize();

		const target = sphere.center.clone();
		const position = target.clone().addScaledVector(direction, distance * 1.15);

		this.camera.near = Math.max(distance / 1000, 1e-4);
		this.camera.far = distance * 100;
		this.camera.updateProjectionMatrix();

		if (animate) {
			this._animateCamera(position, target);
		} else {
			this.camera.position.copy(position);
			this.controls.target.copy(target);
			this.controls.update();
		}
		this.invalidate();
	}

	_animateCamera(position, target, durationMs = 420) {
		const startPosition = this.camera.position.clone();
		const startTarget = this.controls.target.clone();
		const startTime = performance.now();

		const step = () => {
			const t = Math.min(1, (performance.now() - startTime) / durationMs);
			// Smoothstep; a linear move reads as mechanical on a camera.
			const eased = t * t * (3 - 2 * t);
			this.camera.position.lerpVectors(startPosition, position, eased);
			this.controls.target.lerpVectors(startTarget, target, eased);
			this.controls.update();
			this.invalidate();
			if (t < 1) requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	}

	/** Move the camera to a named axis view, keeping the current framing. */
	setView(axis) {
		const target = this.controls.target.clone();
		const distance = this.camera.position.distanceTo(target);
		const directions = {
			front: [0, 0, 1], back: [0, 0, -1],
			left: [-1, 0, 0], right: [1, 0, 0],
			top: [0, 1, 0], bottom: [0, -1, 0],
			iso: [0.6, 0.42, 0.75],
		};
		const d = directions[axis] ?? directions.iso;
		const direction = new THREE.Vector3(d[0], d[1], d[2]).normalize();
		this._animateCamera(target.clone().addScaledVector(direction, distance), target);
	}
}
