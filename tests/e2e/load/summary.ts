// The load report in a few lines, for the terminal.
import type { analyze } from './analyze.js';

type Report = ReturnType<typeof analyze>;

export function summaryText(r: Report, out: string): string {
  const t = r.targets;
  const s = r.server.steady;
  const yes = (pass: boolean) => (pass ? 'PASS' : 'FAIL');
  const lines = [
    '',
    `Load: ${r.run.rooms} rooms, ${r.run.clients} clients, ${r.run.bundle} bundle (steady window ${s.seconds} s with ${s.gamesMin} to ${s.gamesMax} games)`,
    `  ${yes(t.tickP99.pass)} tick time p99 under ${t.tickP99.targetMs} ms: steady ${t.tickP99.steadyMs} ms, whole run ${t.tickP99.wholeRunMs} ms (p50 ${s.tick.p50Ms}, max ${s.tick.maxMs}; engine p99 ${s.step.p99Ms}, sending p99 ${s.send.p99Ms})`,
    `  ${yes(t.noMissedTicks.pass)} no missed ticks: ${t.noMissedTicks.lateTicks} ticks over a tick late (${t.noMissedTicks.lateTicksBusy} while the server was busy, ${t.noMissedTicks.lateTicks - t.noMissedTicks.lateTicksBusy} while the system did not run it), ${t.noMissedTicks.catchUpTicks} catch-up ticks, ${t.noMissedTicks.clientMissingTicks} ticks missing at clients, lateness p99 ${r.server.wholeRun.lateness.p99Ms} ms, max ${t.noMissedTicks.latenessMaxMs} ms`,
    `  ${yes(t.memoryFlat.pass)} memory flat: heap ${t.memoryFlat.heapSlopeMbPerMin} MB/min and RSS ${t.memoryFlat.rssSlopeMbPerMin} MB/min in the steady window; live heap after full GC ${r.server.memory.heapAfterFullGcMb.before} -> ${r.server.memory.heapAfterFullGcMb.after} MB`,
    `  ${yes(t.everyoneDone.pass)} every client done: ${t.everyoneDone.completed} of ${r.run.clients} completed (${JSON.stringify(r.clients.outcomes)})`,
    `  ${yes(t.fullLength.pass)} every game ran its full length: ${t.fullLength.byTime} of ${t.fullLength.games} games ended by time`,
    `  ${yes(t.serverLogClean.pass)} server log: ${t.serverLogClean.problems} problem lines, ${r.log.warningCount} warnings`,
    `  event loop: delay p99 ${s.loopDelayMs.p99Mean} ms (worst second ${s.loopDelayMs.p99Max}, max ${s.loopDelayMs.max}); use ${s.elu.mean} (max ${s.elu.max}); CPU ${s.cpuPercent.mean}% (max ${s.cpuPercent.max}%); GC ${s.gc.msPerSecond} ms/s, longest ${s.gc.maxPauseMs} ms`,
    `  outbound: ${s.outbound.bytesPerSocketPerSecond} B/s and ${s.outbound.framesPerSocketPerSecond} frames/s per client, ${s.outbound.mbitPerSecond} Mbit/s in all; writer flush ${s.flush.perSecondMsMean} ms/s (longest ${s.flush.maxMs} ms) for ${s.flush.rowsPerSecond} rows/s`,
    `  memory: RSS ${r.server.memory.rssMb.start} -> ${r.server.memory.rssMb.peak} peak -> ${r.server.memory.rssMb.end} MB; heap ${r.server.memory.heapUsedMb.steadyMean} MB steady mean`,
    `  clients: ${r.clients.statesPerSecond.mean} states/s (lowest ${r.clients.statesPerSecond.min}); gap p50 ${r.clients.stateGap.p50Ms} p99 ${r.clients.stateGap.p99Ms} max ${r.clients.stateGap.maxMs} ms; delivery p99 ${r.clients.delivery.p99Ms} ms; rtt p99 ${r.clients.rtt.p99Ms} ms; ${r.clients.pressesPerSecond} presses/s each; drivers' worst loop delay p99 ${r.clients.drivers.loopDelayP99MaxMs} ms`,
  ];
  lines.push(`  connections table: ${s.connectionRows.perSecond} rows/s, ${s.connectionRows.msPerSecond} ms/s, longest ${s.connectionRows.maxMs} ms`);
  if (r.backups) lines.push(`  database backups: seen in ${r.backups.secondsSeen} s; during them ${r.backups.during.lateTicks} late ticks in ${r.backups.during.seconds} s (loop delay max ${r.backups.during.loopDelayMaxMs} ms), outside ${r.backups.outside.lateTicks} in ${r.backups.outside.seconds} s (max ${r.backups.outside.loopDelayMaxMs} ms)`);
  if (r.db) lines.push(`  database: ${r.db.games} games ${JSON.stringify(r.db.statusAndReason)}, ${r.db.fileMb} MB, ${Math.round(r.db.bytesPerGame / 1024)} kB per game (${r.db.rowsPerGame.events} events, ${r.db.rowsPerGame.positions} positions), archive ${Math.round(r.db.archiveBytesPerGame / 1024)} kB per game; game wall time ${r.db.wallSeconds.min} to ${r.db.wallSeconds.max} s`);
  if (r.play) {
    const p = r.play;
    lines.push(
      `  ${yes(p.target.pass)} play site: ${p.target.withResult} of ${p.clients} visitors played a whole ${p.gameSeconds}-second game (${p.rules}, ${p.preset}) and got its result; most at once ${p.games.mostAtOnce} (the play file allows ${p.shipped.games} with people, ${p.shipped.allGames} in all); refused ${JSON.stringify(p.games.refused)}; ${p.log.problemCount} problem lines in its log`,
    );
    if (p.server) {
      lines.push(
        `  play site server: tick p99 ${p.server.tick.p99Ms} ms (max ${p.server.tick.maxMs}), ${p.server.lateTicks} late ticks (${p.server.lateTicksBusy} busy); event loop delay p99 ${p.server.loopDelayMs.p99Mean} ms (worst second ${p.server.loopDelayMs.p99Max}, max ${p.server.loopDelayMs.max}); over the ${p.shipped.loopDelayMs} ms guard in ${p.server.secondsOverLoopGuard} of ${p.server.seconds} s; CPU ${p.server.cpuPercent.mean}%, RSS peak ${p.server.rssPeakMb} MB`,
      );
    }
    lines.push(`  play clients: state gap p99 ${p.clientSide.stateGap.p99Ms} ms, max ${p.clientSide.stateGap.maxMs} ms; ${p.clientSide.missingTicks} ticks missing`);
  }
  lines.push(`  ${r.pass ? 'PASS' : 'FAIL'}: report in ${out}/report.json`);
  return lines.join('\n');
}
