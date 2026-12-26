// A play game's result (docs/PLAY.md section 1, "Result"): what the person ate, how the game
// ended, and one entry per player in seat order with what each did. A computer player's kind is
// told here for the first time. A list, not a table, so it reads well at 360 px and aloud.
import type { PlayResult, PublicPlayConfig } from '@river/shared';
import { Button, TextButton } from '../../ui/Button.js';
import { LiveText } from '../../ui/LiveText.js';
import { Page } from '../../ui/Page.js';
import { PlayerDot } from '../../ui/PlayerDot.js';
import type { PlayController, PlayState } from '../controller.js';
import { FirstPageButton, Heading } from '../ui.js';
import { aboutShownFor, growthLine, hasHealth, healthSummary, playerHealth, playerStats, playerTitle, resultSummary, resultTitle, ruleOf } from '../words.js';

/**
 * One entry per player: who, and what they did beside it (under it in a narrow window). A kind's
 * sentence shows once, quietly under its first player; with health, only who ran out says so on
 * their row, and one line under the list says it of the rest.
 */
export function ResultEntries({ result, config, short = false }: { result: PlayResult; config: PublicPlayConfig; short?: boolean }) {
  const health = !short && hasHealth(ruleOf(config, result.rules));
  const about = aboutShownFor(result);
  const rest = health ? healthSummary(result) : null;
  return (
    <>
      <ul className="play-players" aria-label="Players">
        {result.players.map((player) => {
          const title = playerTitle(result, player);
          const out = health ? playerHealth(player) : null;
          return (
            <li key={player.seat} className="play-player">
              <PlayerDot seat={player.seat} />
              <div className="play-player-words">
                <p className="play-player-title">
                  {title.before}
                  {title.name && <bdi>{title.name}</bdi>}
                </p>
                <p className="play-player-stats">{playerStats(player)}</p>
                {out && <p className="play-player-more">{out}</p>}
                {!short && player.computer && about.has(player.seat) && <p className="quiet play-player-more">{player.computer.about}</p>}
              </div>
            </li>
          );
        })}
      </ul>
      {rest && <p className="play-players-after">{rest}</p>}
    </>
  );
}

/** What the group did or how it ended, and how long the oranges could not grow. */
function Summary({ result, config }: { result: PlayResult; config: PublicPlayConfig }) {
  const growth = growthLine(result, ruleOf(config, result.rules));
  return (
    <div className="screen-body">
      <p className="lead">{resultSummary(result)}</p>
      {growth && <p>{growth}</p>}
    </div>
  );
}

/** The result of a game with computer players: Play again, or other computer players (on Ready). */
export function SoloResult({ result, state, controller }: { result: PlayResult; state: PlayState; controller: PlayController }) {
  const config = state.config!;
  return (
    <Page>
      <Heading>{resultTitle(result)}</Heading>
      <Summary result={result} config={config} />
      <ResultEntries result={result} config={config} />
      <div className="actions">
        <Button kind="primary" busy={state.busy === 'again'} onClick={() => void controller.again()}>
          Play again
        </Button>
        <Button onClick={() => controller.show({ name: 'ready' })}>Try other computer players</Button>
      </div>
      <div className="play-quiet-actions">
        <TextButton onClick={() => controller.show({ name: 'create' })}>Play with friends</TextButton>
        <FirstPageButton state={state} controller={controller} />
      </div>
    </Page>
  );
}

/** A friends' game just over: its result, then back to the group together. */
export function FriendsResult({ result, state, controller }: { result: PlayResult | null; state: PlayState; controller: PlayController }) {
  const config = state.config!;
  if (!result) {
    return (
      <Page>
        <Heading>The game is over</Heading>
        <div className="screen-body">
          <LiveText className="lead">Saving the results. This can take a moment.</LiveText>
        </div>
        <div className="actions">
          <Button onClick={() => controller.show({ name: 'main' })}>Back to the group</Button>
        </div>
      </Page>
    );
  }
  return (
    <Page>
      <Heading>{resultTitle(result)}</Heading>
      <Summary result={result} config={config} />
      <ResultEntries result={result} config={config} />
      <div className="actions">
        <Button kind="primary" busy={state.busy === 'again'} onClick={() => void controller.again()}>
          Play again together
        </Button>
        <Button busy={state.busy === 'leave'} onClick={() => void controller.leave()}>
          Leave the group
        </Button>
      </div>
    </Page>
  );
}
