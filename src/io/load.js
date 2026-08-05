/**
 * Model loading. Dispatches on file extension, flattens whatever comes back
 * into a single IndexedMesh.
 *
 * Everything happens in the page: the file is read with FileReader and never
 * sent anywhere. That is a promise the UI makes to the user, so nothing in this
 * file may acquire a network call.
 *
 * Entry point for adding a format: LOADERS below, plus vendoring the loader
 * into app/vendor/three/addons/loaders/.
 */

import * as THREE from 'three';
import { fromObject3D } from '../viewport/convert.js';

/**
 * Each entry says how to read the bytes and how to turn the result into
 * something with a .traverse().
 *
 * `binary` decides between ArrayBuffer and text. STL is listed as binary
 * because its loader sniffs the header and handles both — reading it as text
 * would corrupt a binary STL beyond recovery.
 *
 * The loaders are pulled in with dynamic import rather than at the top of the
 * file, so opening the app downloads only the ones that get used. GLTFLoader
 * alone is 24 KB gzipped and drags in two utility modules; a session that never
 * opens a .glb should not pay for it. Dynamic import needs no build step — the
 * import map in index.html resolves these specifiers exactly as it does static
 * ones.
 */
/**
 * USD, in all four of its containers.
 *
 * ONE LOADER FOR ALL OF THEM. USDZLoader is deprecated as of three r179 — it is
 * a bare subclass of USDLoader that logs a deprecation warning to the console
 * and adds nothing else.
 *
 * IT MUST GO THROUGH onLoad, NOT THE RETURN VALUE, and this is the whole reason
 * the function exists. `parse` hands back the group synchronously, but the
 * textures in it are still decoding: the composer pushes each one onto
 * `texturePromises` and USDLoader fires onLoad only once they all resolve.
 * Taking the return value gives you a model whose maps are correctly assigned
 * and completely empty — measured at 53ms early on the bundled sample, which is
 * long enough to look exactly like "this file has no textures" and short enough
 * that nothing else goes wrong.
 */
const parseUSD = async (data) => {
	const { USDLoader } = await import('three/addons/loaders/USDLoader.js');
	return new Promise((resolve, reject) => {
		new USDLoader().parse(data, '', resolve, reject);
	});
};

const LOADERS = {
	obj: {
		binary: false,
		parse: async (data) => {
			const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
			return new OBJLoader().parse(data);
		},
	},
	stl: {
		binary: true,
		parse: async (data) => {
			const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
			return wrapGeometry(new STLLoader().parse(data));
		},
	},
	ply: {
		binary: true,
		parse: async (data) => {
			const { PLYLoader } = await import('three/addons/loaders/PLYLoader.js');
			return wrapGeometry(new PLYLoader().parse(data));
		},
	},
	glb: { binary: true, parse: (data) => parseGLTF(data) },
	gltf: { binary: true, parse: (data) => parseGLTF(data) },
	fbx: {
		binary: true,
		parse: async (data) => {
			// Pulls in fflate (for compressed binary FBX) and the NURBS curve
			// helpers, about 200 KB in total — which is exactly why it is a
			// dynamic import and not a static one.
			const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
			return new FBXLoader().parse(data, '');
		},
	},
	usdz: { binary: true, parse: parseUSD },
	usd: { binary: true, parse: parseUSD },
	usda: { binary: true, parse: parseUSD },
	usdc: { binary: true, parse: parseUSD },
};

export const SUPPORTED_EXTENSIONS = Object.keys(LOADERS);

/** For the file picker's accept attribute. */
export const SUPPORTED_ACCEPT = SUPPORTED_EXTENSIONS.map((e) => `.${e}`).join(',');

export const SUPPORTED_LABEL = 'OBJ · STL · PLY · GLB · glTF · FBX · USD · USDZ';

function wrapGeometry(geometry) {
	const group = new THREE.Group();
	group.add(new THREE.Mesh(geometry));
	return group;
}

/**
 * Shared Draco decoder.
 *
 * Built once and reused: DRACOLoader spins up its own Web Worker pool, and
 * creating a loader per file leaks a pool per file. The decoder itself is
 * ~245 KB of wasm that only loads when a Draco-compressed file actually turns
 * up, which is why it is fetched from a path rather than bundled in.
 */
let dracoLoader = null;

async function getDracoLoader() {
	if (dracoLoader) return dracoLoader;
	const { DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js');
	dracoLoader = new DRACOLoader();
	// Trailing slash is required — the loader concatenates the filename onto it.
	dracoLoader.setDecoderPath('./vendor/three/addons/libs/draco/gltf/');
	return dracoLoader;
}

async function parseGLTF(data) {
	const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
	const loader = new GLTFLoader();

	// KHR_draco_mesh_compression is listed in extensionsRequired by a large
	// share of real-world GLB exports, and without a decoder registered
	// GLTFLoader rejects the whole file rather than degrading. Attaching it
	// unconditionally costs nothing until such a file appears.
	loader.setDRACOLoader(await getDracoLoader());

	return new Promise((resolve, reject) => {
		// parse() rather than load(): the bytes are already in hand, and load()
		// would want a URL. External .bin or texture references in a non-embedded
		// .gltf cannot resolve from a local file and will fail here — which is
		// correct, and the error says so.
		loader.parse(data, '', (gltf) => resolve(gltf.scene), reject);
	});
}

function extensionOf(name) {
	const dot = name.lastIndexOf('.');
	return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

function readFile(file, binary) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result);
		reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
		if (binary) reader.readAsArrayBuffer(file);
		else reader.readAsText(file);
	});
}

/**
 * @param {File|Blob} file
 * @param {string} [name] overrides file.name, for fetched samples
 * @returns {Promise<{mesh, name, skipped}>}
 */
export async function loadModelFile(file, name = file.name) {
	const extension = extensionOf(name);
	const loader = LOADERS[extension];
	if (!loader) {
		throw new Error(`Unsupported format ".${extension}". Supported: ${SUPPORTED_LABEL}`);
	}

	const data = await readFile(file, loader.binary);
	const object = await loader.parse(data);
	// `source` carries the parts, materials and texture maps the importer found.
	// The solvers never see any of it — they get one anonymous surface — but the
	// right panel's Model section is built from it.
	const { mesh, skipped, source } = fromObject3D(object);

	if (mesh.triangleCount === 0) {
		throw new Error(`${name} contains no triangles`);
	}

	// `object` is returned as well as `mesh`, and the difference matters:
	//
	//   mesh   — one flattened, welded, material-less surface. What the solvers
	//            need, and all they can use.
	//   object — the imported hierarchy exactly as it arrived, with its own
	//            materials and textures. What the VIEWPORT shows.
	//
	// Displaying the flattened version was the reason imported models rendered
	// as featureless grey however many textures they carried: the geometry the
	// solver wants deliberately throws all of that away, and the viewport was
	// being handed the same stripped copy.
	return { mesh, object, name, skipped, source };
}

/**
 * Load the bundled sample so the app opens on something rather than nothing.
 *
 * GLB, and the format is a privacy decision as much as a technical one.
 *
 * It carries base colour, roughness and metalness, so the app opens showing
 * that textures survive an import and the Imported textures panel has
 * something in it — an OBJ can carry none of that.
 *
 * IT WAS A USDZ FIRST, AND THAT LEAKED — twice over, in two different files,
 * which is why this is written down rather than left as a one-off.
 *
 * The USDZ named its textures after their absolute source path, and carried a
 * prim inside the binary .usdc named the same way. The GLB that replaced it,
 * authored in a different tool, did the same thing again: an absolute path in
 * meshes[0].name and another in nodes[1].name, plus the authoring
 * application in asset.generator.
 *
 * NONE OF THAT IS METADATA, so no metadata stripper touches it — Windows'
 * "Remove Properties and Personal Information" reads NTFS attributes and
 * formats it recognises, not names inside a container.
 *
 * The GLB was fixable where the USDZ was not: a GLB is a plain-text glTF JSON
 * header plus a binary blob, so the header was rewritten and the blob copied
 * through byte for byte. Textures render exactly as authored. USDC, by
 * contrast, LZ4-compresses its token table, so the equivalent strings could not
 * be edited safely at all.
 *
 * IF THIS SAMPLE IS EVER REPLACED, AUDIT THE NEW ONE. Two exporters out of two
 * baked a source path into it, and nothing about the file looks wrong until
 * somebody opens the container.
 *
 * It is also cheaper. USDZ pulled USDLoader, USDComposer, USDCParser,
 * USDAParser and fflate at boot — 266 KB — because the sample needed them
 * immediately. GLB needs GLTFLoader alone.
 */
export async function loadSample(url = './assets/sample.glb') {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`Could not fetch the sample model (${response.status})`);
	const blob = await response.blob();
	return loadModelFile(blob, url.split('/').pop());
}
