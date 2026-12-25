// Instructions and quiz made from a condition (SPEC 8, "Auto instructions"). Pure: the same
// condition and options always give the same pages, demos and quiz.
import { makeDemo } from './demos.js';
import { PAGES } from './pages.js';
import { autoQuiz } from './quiz.js';
import type { ConditionRules, InstructionOptions, InstructionPage, Instructions } from './types.js';

export function buildInstructions(condition: ConditionRules, options: InstructionOptions = {}): Instructions {
  const ctx = { s: condition.settings, map: condition.map, options };
  const pages: InstructionPage[] = [];
  const warnings: string[] = [];
  for (const rule of PAGES) {
    const text = rule.write(ctx);
    if (!text) continue;
    const page: InstructionPage = { ...text, ...options.overrides?.[rule.id] };
    const demoId = options.demos === false ? null : rule.demo?.(condition.settings);
    if (demoId) {
      const demo = makeDemo(demoId, condition);
      if (demo.ok) page.demo = demo.scene;
      else warnings.push(`The "${rule.id}" page has no demo: ${demo.problem}.`);
    }
    pages.push(page);
  }
  return { pages, quiz: autoQuiz(condition), warnings };
}

export { AUTO_QUIZ_IDS, autoQuiz } from './quiz.js';
export { money } from './pages.js';
export { DEMO_COLUMNS } from './demos.js';
export {
  checkDemo,
  createDemoGame,
  demoInputs,
  demoSettings,
  playDemo,
  showTick,
  type DemoBody,
  type DemoCheck,
  type DemoFrame,
  type DemoRun,
} from './demo-player.js';
export * from './types.js';
