// The waiting screen's picture of the field: water moving, oranges growing in, a little trash
// bobbing, at a low frame rate. With reduced motion it is a still picture.
import { useMemo } from 'react';
import { FieldCanvas } from './FieldCanvas.js';
import { height, NO_MARGINS, width } from './geometry.js';
import type { OrchardPictureProps } from './index.js';
import { useReducedMotion } from './motion.js';
import { OrchardScene } from './orchard-scene.js';
import { FieldStage } from './pixi/stage.js';
import './field.css';

const PICTURE_FPS = 20;

export function OrchardPicture({ map, settings }: OrchardPictureProps) {
  const reduced = useReducedMotion();
  const scene = useMemo(() => new OrchardScene(map), [map]);
  const view = FieldStage.viewOf(map, settings.sizes.playerRadius, NO_MARGINS);
  return (
    <div className="rc-picture" style={{ aspectRatio: `${width(view)} / ${height(view)}` }} role="img" aria-label="The orchard and the river, seen from above">
      <FieldCanvas map={map} settings={settings} source={scene} margins={NO_MARGINS} labels={false} maxFps={PICTURE_FPS} still={reduced} />
    </div>
  );
}
