// The instruction demo of the punish key: a faint circle shows how far it reaches, and when the
// condition's press changes points, both players' points are shown under it and change with it.
import { loadCondition } from '@river/engine/node';
import { buildInstructions, type DemoScene } from '@river/shared';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { emptyFrame, type FieldSource } from '../../src/field/frame.js';

// Pixi cannot draw in jsdom: the field keeps its source, and the test draws the frames.
let source: FieldSource | null = null;
vi.mock('../../src/field/FieldCanvas.js', () => ({
  FieldCanvas: (props: { source: FieldSource | null }) => {
    source = props.source;
    return <div data-testid="field" />;
  },
}));

const { Demo } = await import('../../src/field/Demo.js');

function punishScene(conditionId: string): { scene: DemoScene; settings: ReturnType<typeof loadCondition>['settings'] } {
  const condition = loadCondition(conditionId);
  const { pages } = buildInstructions({ settings: condition.settings, map: condition.map });
  const scene = pages.flatMap((page) => (page.demo?.shows === 'punish' ? [page.demo] : []))[0];
  if (!scene) throw new Error(`no punish demo for ${conditionId}`);
  return { scene, settings: condition.settings };
}

/** Draws frames for `ms` of the example, at 60 a second. */
function play(ms: number, from = 0) {
  const frame = emptyFrame();
  act(() => {
    for (let t = from; t <= from + ms; t += 1000 / 60) source!.fill(t, frame);
  });
  return frame;
}

const points = (name: RegExp) =>
  [...document.querySelectorAll('.rc-demo-score')].find((el) => name.test(el.textContent ?? ''))?.querySelector('.rc-demo-number')?.firstChild?.textContent;

describe('the punish key’s example', () => {
  it('shows both players’ points, which change with the press, with what it took floating beside them', () => {
    const { scene, settings } = punishScene('punishment-points');
    render(<Demo scene={scene} settings={settings} />);
    expect(screen.getByText('Points in this example')).toBeTruthy();
    expect(points(/You/)).toBe('0');
    expect(points(/^B/)).toBe('0');
    // The press comes within the scene; afterwards B has lost 3 and You 1.
    const pressedAt = scene.timeline.find((p) => p.key === 'punish')!.tick;
    play(((pressedAt + 3) / settings.tickRate) * 1000);
    expect(points(/^B/)).toBe('-3');
    expect(points(/You/)).toBe('-1');
    const floats = [...document.querySelectorAll('.rc-points-change')].map((el) => el.textContent);
    expect(floats.sort()).toEqual(['\u22121', '\u22123']);
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
      'An example: a player presses Space next to another player, and it reaches that player, who loses 3 points and the one who pressed loses 1.',
    );
  });

  it('draws how far the key reaches around the one who presses', () => {
    const { scene, settings } = punishScene('punishment-points');
    render(<Demo scene={scene} settings={settings} />);
    const frame = play(100);
    const presser = scene.timeline.find((p) => p.key === 'punish')!.seat;
    expect(frame.reach).toEqual({ seat: presser, radius: settings.punishment.range });
  });

  it('shows no points where the press only freezes', () => {
    const { scene, settings } = punishScene('punishment-freeze');
    render(<Demo scene={scene} settings={settings} />);
    expect(screen.queryByText('Points in this example')).toBeNull();
    expect(play(100).reach).not.toBeNull();
  });
});
