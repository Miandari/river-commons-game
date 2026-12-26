// @river/shared: everything the server and the browser share that is not game rules. Browser-safe:
// no Node modules, no I/O. Loading study files from disk is in './node.ts'.

export {
  activeSteps,
  CODE_OUTCOMES,
  firstStep,
  isNoGroupReason,
  isOutcome,
  isStepName,
  nextStep,
  NO_GROUP_REASONS,
  OPTIONAL_STEPS,
  OUTCOMES,
  shownOutcome,
  STEP_NAMES,
  UNCOUNTED_FOR_BALANCE,
  type CodeOutcome,
  type NoGroupReason,
  type OptionalStep,
  type Outcome,
  type StepFlags,
  type StepName,
} from './steps.js';

export {
  checkStudy,
  parseStudy,
  StudySchema,
  AFTER_PLACEHOLDERS,
  type Checked,
  type Study,
  type StudyInput,
} from './study/schema.js';
export {
  checkStudyConditions,
  gradeStudyQuiz,
  instructionOptions,
  practiceProblems,
  practiceRules,
  practiceSeats,
  practiceSettings,
  studyInstructions,
  studyQuiz,
  type PracticeBlock,
  type StudyReport,
} from './study/conditions.js';
export { browserSettings, publicStudyConfig, type PublicConfigInput, type PublicStudyConfig } from './study/public.js';
export { EXAMPLE_CODES, exampleValueWarnings, isExampleHost } from './study/examples.js';

export {
  choiceValue,
  maxLength,
  publicQuestion,
  QUESTION_TYPES,
  QuestionSchema,
  type Choice,
  type PublicQuestion,
  type Question,
  type QuestionInput,
  type QuestionType,
} from './questions/schema.js';
export {
  attentionResults,
  checkAnswer,
  questionPages,
  validateAnswers,
  type AnswerProblem,
  type Answers,
  type AnswersResult,
  type AnswerValue,
  type AttentionResult,
  type ValidateOptions,
} from './questions/answers.js';

export {
  gradeQuiz,
  publicQuizQuestion,
  QuizQuestionSchema,
  type PublicQuizQuestion,
  type QuizMistake,
  type QuizQuestion,
  type QuizResult,
} from './quiz.js';

export {
  adapterFor,
  PLATFORM_KINDS,
  platformDestination,
  platformWords,
  PlatformSchema,
  PROLIFIC_COMPLETE_URL,
  PROLIFIC_PARAMS,
  publicPlatform,
  readParticipantIds,
  type Destination,
  type IdError,
  type IdProblem,
  type IdsResult,
  type ParticipantIds,
  type PlatformAdapter,
  type PlatformConfig,
  type PlatformKind,
  type PlatformWords,
  type PublicPlatform,
} from './platforms/index.js';

export { finishFor, waitedNote, type AfterContext, type Finish } from './finish.js';
export { fewestPeople, peopleSeats, seatsOfSmallestGame } from './seats.js';
export { deviceNeeds, deviceProblems, NEEDS_A_COMPUTER, needsAComputer, ZOOM_HINT, type DeviceInfo, type DeviceProblem, type DeviceRules } from './device.js';
export { chooseCondition, type AssignRule } from './assignment.js';
export { fillTemplate, placeholders, templateProblems } from './templates.js';
export { count, listAnd } from './text.js';

export * from './instructions/index.js';
export * from './protocol/rooms.js';
export * from './protocol/api.js';
export * from './protocol/admin.js';
export * from './protocol/play.js';
export * from './play/index.js';
