// The field is drawn at the screen's density with a GPU, and at density 1 without one (Pixi's canvas
// renderer, or WebGL done in software), where every device pixel is the CPU's work.
import { describe, expect, it } from 'vitest';
import { drawingDensity, drawnBySoftware, glRendererName } from '../../src/field/density.js';

describe('the drawing density', () => {
  it('follows the screen with a GPU, up to 2.5', () => {
    const gpu = { kind: 'webgl', name: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)' } as const;
    expect(drawnBySoftware(gpu)).toBe(false);
    expect(drawingDensity(gpu, 2)).toBe(2);
    expect(drawingDensity(gpu, 3)).toBe(2.5);
    expect(drawingDensity(gpu, 0.5)).toBe(1);
  });

  it('is 1 with the canvas renderer', () => {
    expect(drawingDensity({ kind: 'canvas', name: null }, 2)).toBe(1);
  });

  it('is 1 with WebGL in software, whatever the screen', () => {
    for (const name of [
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      'llvmpipe (LLVM 15.0.7, 256 bits)',
      'Microsoft Basic Render Driver',
      'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11-WARP)',
    ]) {
      expect(drawingDensity({ kind: 'webgl', name }, 2)).toBe(1);
    }
  });

  const UNMASKED = 0x9246;
  const RENDERER = 0x1f01;
  /** A GL context with these names, counting the times the debug extension is asked for. */
  function context(plain: string, unmasked: string | null) {
    const values: Record<number, string> = { [RENDERER]: plain, [UNMASKED]: unmasked ?? '' };
    const gl = {
      RENDERER,
      asked: 0,
      getExtension(name: string) {
        if (name === 'WEBGL_debug_renderer_info') gl.asked++;
        return unmasked === null ? null : { UNMASKED_RENDERER_WEBGL: UNMASKED };
      },
      getParameter: (p: number) => values[p],
    };
    return gl;
  }

  it('reads the unmasked renderer name where the plain one only names the browser', () => {
    // Chromium and WebKit say 'WebKit WebGL' and give the GPU through the debug extension.
    const chromium = context('WebKit WebGL', 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)');
    expect(glRendererName(chromium as never)).toMatch(/SwiftShader/);
    expect(chromium.asked).toBe(1);
    // Without the extension (or when it gives nothing), the plain name.
    expect(glRendererName(context('WebKit WebGL', null) as never)).toBe('WebKit WebGL');
    expect(glRendererName(context('Mozilla', '') as never)).toBe('Mozilla');
    expect(glRendererName(null)).toBeNull();
  });

  it('does not ask for the debug extension where the plain name is the GPU (Firefox warns that it is deprecated)', () => {
    const firefox = context('ANGLE (Apple, ANGLE Metal Renderer: Apple M1), or similar', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1), or similar');
    expect(glRendererName(firefox as never)).toBe('ANGLE (Apple, ANGLE Metal Renderer: Apple M1), or similar');
    expect(firefox.asked).toBe(0);
    const llvmpipe = context('llvmpipe (LLVM 15.0.7, 256 bits)', 'llvmpipe (LLVM 15.0.7, 256 bits)');
    expect(drawnBySoftware({ kind: 'webgl', name: glRendererName(llvmpipe as never) })).toBe(true);
    expect(llvmpipe.asked).toBe(0);
  });

  it('gives no name when the context cannot say', () => {
    const lost = { RENDERER, getExtension: () => null, getParameter: () => { throw new Error('context lost'); } };
    expect(glRendererName(lost as never)).toBeNull();
  });
});
