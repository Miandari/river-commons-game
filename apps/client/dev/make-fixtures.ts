// Writes the data the screen gallery (dev/screens.html) and the client tests show: for every study
// in config/studies, the browser's config per condition, the done screen for every outcome, and a
// quiz try with two wrong answers with the feedback it gets. All of it comes from the real study files.
//
//   npx tsx apps/client/dev/make-fixtures.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  finishFor,
  NO_GROUP_REASONS,
  gradeStudyQuiz,
  OUTCOMES,
  publicQuestion,
  publicStudyConfig,
  QuestionSchema,
  studyQuiz,
  type Finish,
  type NoGroupReason,
  type Outcome,
  type ParticipantIds,
  type PublicQuestion,
  type PublicStudyConfig,
  type QuestionInput,
  type QuizFeedback,
} from '@river/shared';
import { listStudies, loadStudy } from '@river/shared/node';
import type { StudyFixture } from './screens-fixtures.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

/** Ids that look like what each platform sends. */
const SAMPLE_IDS: Record<string, ParticipantIds> = {
  prolific: { participantId: '5f8a1c2e9b3d4a6f7e8c9d0a', extra: { STUDY_ID: '6a1b2c3d4e5f6a7b8c9d0e1f', SESSION_ID: '7b2c3d4e5f6a7b8c9d0e1f2a' } },
  sona: { participantId: '48213', extra: {} },
  generic: { participantId: 'p-0042', extra: {} },
  lab: { participantId: 'P012', extra: {} },
};

/** One of every question type and option, for the gallery and the tests. No shipped study uses them all. */
const SHOWCASE: QuestionInput[] = [
  { id: 'colour', type: 'single', text: 'Which colour was your character?', choices: ['Blue', 'Yellow', 'Purple', 'Teal'] },
  { id: 'keys', type: 'multi', text: 'Which keys did you use?', help: 'Think of the whole game.', choices: ['Arrow keys', 'W, A, S and D', 'The space bar'], minPicks: 1, maxPicks: 2 },
  { id: 'agree', type: 'likert', text: 'The rules were clear.', scale: 5, labels: ['Strongly disagree', 'Strongly agree'], middle: 'Neither' },
  { id: 'calm', type: 'likert', text: 'How calm did you feel while playing?', scale: 11, labels: ['Not at all calm', 'Completely calm'], middle: 'Halfway' },
  { id: 'yes_no', type: 'likert', text: 'I would play again.', scale: 2, labels: ['No', 'Yes'], required: false },
  { id: 'share', type: 'slider', text: 'About how much of your time did you spend removing trash?', unit: '%', labels: ['None of it', 'All of it'] },
  { id: 'age', type: 'number', text: 'How old are you?', min: 18, max: 100, unit: 'years' },
  { id: 'nickname', type: 'text', text: 'What should we call you in the results?', help: 'A first name or a nickname.', required: false },
  { id: 'decided', type: 'text', long: true, text: 'How did you decide what to do in the game?', page: 2 },
];

mkdirSync(OUT, { recursive: true });

const showcase: PublicQuestion[] = SHOWCASE.map((q) => publicQuestion(QuestionSchema.parse(q)));
writeFileSync(join(OUT, 'question-showcase.json'), `${JSON.stringify(showcase, null, 1)}\n`);
console.log(`wrote ${join(OUT, 'question-showcase.json')} (${showcase.length} questions)`);

for (const id of listStudies()) {
  const loaded = loadStudy(id);
  const { study, consent } = loaded;
  const ids = SAMPLE_IDS[study.platform.kind]!;

  const configs: Record<string, PublicStudyConfig> = {};
  const quizTry: Record<string, Record<string, string>> = {};
  const quizFeedback: Record<string, QuizFeedback> = {};
  for (const [conditionId, condition] of loaded.conditions) {
    configs[conditionId] = publicStudyConfig({ study, condition, consent });
    // Right answers on every question but the first two, so the feedback holds real explanations.
    const answers = Object.fromEntries(studyQuiz(study, condition).map((q, i) => [q.id, i < 2 ? wrongChoice(q.choices, q.answer) : q.answer]));
    const { passed, wrong } = gradeStudyQuiz(study, condition, answers);
    quizTry[conditionId] = answers;
    quizFeedback[conditionId] = { passed, wrong };
  }

  const firstCondition = study.conditions.list[0]!;
  const after = { participant_id: ids.participantId, player_id: 'pilot-01-0007-p2', game_id: 'pilot-01-0007', condition: firstCondition, session_id: 's-3f9c' };
  const finishes = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, finishFor(study, outcome, ids, after)])) as Record<Outcome, Finish>;
  const noGroup = Object.fromEntries(NO_GROUP_REASONS.map((reason) => [reason, finishFor(study, 'no_group', ids, after, reason)])) as Record<NoGroupReason, Finish>;

  const fixture: StudyFixture = { studyId: id, platform: study.platform.kind, conditions: configs, quizTry, quizFeedback, finishes, noGroup };
  const file = join(OUT, `${id}.json`);
  writeFileSync(file, `${JSON.stringify(fixture, null, 1)}\n`);
  console.log(`wrote ${file} (${Object.keys(configs).length} conditions)`);
}

function wrongChoice(choices: readonly { value: string }[], answer: string): string {
  return choices.find((c) => c.value !== answer)!.value;
}
