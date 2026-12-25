// The field's own chunk (src/field/index.tsx): a placeholder while it loads, and the real component
// straight away once it is here (no blank on the first draw). Retries: load.test.ts and
// loading-fails.test.tsx.
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixtureConfig } from '../../dev/screens-fixtures.js';

vi.mock('../../src/field/live.js', () => ({
    GameScreen: () => <p>The live game</p>,
    PracticeScreen: () => <p>The practice round</p>,
    Demo: () => <p>A demo</p>,
    OrchardPicture: () => <p>The orchard</p>,
    SpectatorField: () => <p>The spectator view</p>,
}));

const config = fixtureConfig('pilot-prolific');

afterEach(() => {
  vi.resetModules();
});

describe('the field’s chunk', () => {
  it('shows a placeholder of the field’s size while it loads, then the field', async () => {
    const field = await import('../../src/field/index.js');
    const { container } = render(<field.OrchardPicture map={config.condition.map} settings={config.condition.settings} />);
    const placeholder = container.querySelector<HTMLElement>('.rc-placeholder');
    expect(placeholder?.style.aspectRatio).toMatch(/^[\d.]+ \/ [\d.]+$/);
    expect(await screen.findByText('The orchard')).toBeTruthy();
  });

  it('draws the field at once, with no placeholder, once it has been fetched', async () => {
    const field = await import('../../src/field/index.js');
    await field.prefetchField();
    render(<field.PracticeScreen config={config} onDone={() => {}} />);
    expect(screen.getByText('The practice round')).toBeTruthy();
    expect(screen.queryByText('Opening the practice round.')).toBeNull();
  });
});
