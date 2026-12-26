// The waiting screen's picture of the field: water moving, oranges growing in, a little trash
// bobbing, at a low frame rate. With reduced motion it is a still picture. The play site's first
// page puts characters in it (`players`), labelled as in a game with computer players, and as many
// oranges as a game starts with (`oranges`).
import { useMemo } from 'react';
import { FieldCanvas } from './FieldCanvas.js';
import { height, NO_MARGINS, width } from './geometry.js';
import type { OrchardPictureProps } from './index.js';
import { useReducedMotion } from './motion.js';
import { OrchardScene } from './orchard-scene.js';
import { FieldStage } from './pixi/stage.js';
import './field.css';

const PICTURE_FPS = 20;

export function OrchardPicture({ map, settings, players = 0, oranges, trash, playLabels = false, labels = true }: OrchardPictureProps) {
  const reduced = useReducedMotion();
  const scene = useMemo(
    () => new OrchardScene(map, undefined, players, { ...(oranges !== undefined ? { oranges } : {}), ...(trash !== undefined ? { trash } : {}) }),
    [map, players, oranges, trash],
  );
  const view = FieldStage.viewOf(map, settings.sizes.playerRadius, NO_MARGINS);
  return (
    <div className="rc-picture" style={{ aspectRatio: `${width(view)} / ${height(view)}` }} role="img" aria-label={pictureLabel(players)}>
      <FieldCanvas map={map} settings={settings} source={scene} margins={NO_MARGINS} labels={labels && players > 0} playLabels={playLabels} maxFps={PICTURE_FPS} still={reduced} />
    </div>
  );
}

/** The picture's text alternative. */
export function pictureLabel(players: number): string {
  const place = 'The orchard and the river, seen from above';
  if (players <= 0) return place;
  if (players === 1) return `${place}, with your character in the orchard`;
  const others = players - 1;
  return `${place}, with your character and ${others === 1 ? 'a computer player' : `${others} computer players`}`;
}
