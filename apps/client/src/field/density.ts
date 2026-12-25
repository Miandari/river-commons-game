// How finely the field is drawn: device pixels per CSS pixel, from the screen and the renderer.
// Pure, so it is tested without Pixi.

/** Device pixels per CSS pixel at most: beyond this the field gets no sharper, only slower. */
export const MAX_DENSITY = 2.5;

/**
 * WebGL renderers that draw with the CPU (no usable GPU: SwiftShader in Chrome, llvmpipe and
 * softpipe in Mesa, WARP and the basic render driver on Windows). Pixi's failIfMajorPerformanceCaveat
 * does not catch them all: SwiftShader passes it.
 */
const SOFTWARE_GL = /SwiftShader|llvmpipe|softpipe|Software|WARP|Basic Render/i;

export interface RendererInfo {
  kind: 'webgl' | 'canvas' | 'other';
  /** The WebGL renderer's name (unmasked where the browser allows), or null. */
  name: string | null;
}

/** Whether the field is drawn without a GPU: Pixi's canvas renderer, or WebGL done in software. */
export function drawnBySoftware(renderer: RendererInfo): boolean {
  return renderer.kind === 'canvas' || (renderer.name !== null && SOFTWARE_GL.test(renderer.name));
}

/**
 * Device pixels per CSS pixel to draw at. Without a GPU every device pixel is the CPU's work, and
 * density 2 there drew 15 to 17 frames a second on a slow computer (59 at density 1), so it is 1.
 */
export function drawingDensity(renderer: RendererInfo, devicePixelRatio: number): number {
  if (drawnBySoftware(renderer)) return 1;
  return Math.min(MAX_DENSITY, Math.max(1, devicePixelRatio || 1));
}

/**
 * Plain renderer names that say which browser it is, not which GPU: Chromium and WebKit give
 * 'WebKit WebGL', Firefox 'Mozilla' when it hides the GPU.
 */
const MASKED_NAME = /^(?:WebKit WebGL|WebKit|Mozilla)?$/i;

/**
 * The GL renderer's name: the plain one where it names the GPU (Firefox), else the unmasked one
 * where the browser gives it (Chromium, WebKit), else the plain one. The debug extension is asked
 * for only when needed: Firefox warns in the console that it is deprecated.
 */
export function glRendererName(gl: Pick<WebGLRenderingContext, 'getExtension' | 'getParameter' | 'RENDERER'> | null | undefined): string | null {
  if (!gl) return null;
  try {
    const plain: unknown = gl.getParameter(gl.RENDERER);
    if (typeof plain === 'string' && !MASKED_NAME.test(plain.trim())) return plain;
    const debug = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
    const unmasked: unknown = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
    if (typeof unmasked === 'string' && unmasked !== '') return unmasked;
    return typeof plain === 'string' ? plain : null;
  } catch {
    return null;
  }
}
