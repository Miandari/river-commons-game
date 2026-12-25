// The browser stand-in for the client tests: Vitest's own jsdom setup, but with the jsdom this
// package depends on (26). Vitest would otherwise load the newer jsdom at the repository root,
// whose undici needs Node 22.15 or later and fails to start on Node 22.14.
import { JSDOM } from 'jsdom';
import { populateGlobal, type Environment } from 'vitest/runtime';

const environment: Environment = {
  name: 'jsdom',
  viteEnvironment: 'client',
  setup(global) {
    const dom = new JSDOM('<!DOCTYPE html>', { url: 'http://localhost:3000/', pretendToBeVisual: true });
    const { keys, originals } = populateGlobal(global, dom.window, { bindFunctions: true });
    return {
      teardown(target) {
        dom.window.close();
        for (const key of keys) delete target[key];
        originals.forEach((descriptor, key) => Object.defineProperty(target, key, descriptor));
      },
    };
  },
};

export default environment;
