// The embedded map never loads 3D models (embed/BRIDGE.md §5); the build aliases three's GLTFLoader to this so
// the loader is not shipped in the bundle.
export class GLTFLoader {
  constructor() {
    throw new Error('3D models are not part of the embedded map');
  }
}
