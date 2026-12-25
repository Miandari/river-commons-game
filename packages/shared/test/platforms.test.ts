import { describe, expect, it } from 'vitest';
import {
  CODE_OUTCOMES,
  PlatformSchema,
  platformDestination,
  platformWords,
  publicPlatform,
  readParticipantIds,
  type PlatformConfig,
} from '../src/index.js';
import { describeIssues } from '../src/problems.js';
import { PID, PROLIFIC_QUERY, SESSION, STUDY } from './helpers.js';

const platform = (input: unknown) => PlatformSchema.parse(input) as PlatformConfig;
const problemsOf = (input: unknown) => {
  const result = PlatformSchema.safeParse(input, { reportInput: true });
  return result.success ? [] : describeIssues(result.error.issues, PlatformSchema);
};

const codes = Object.fromEntries(CODE_OUTCOMES.map((o, i) => [o, { code: `CODE${i + 1}` }]));
const prolific = platform({ kind: 'prolific', completion: codes });
const sona = platform({
  kind: 'sona',
  creditUrl: 'https://uni.sona-systems.com/webstudy_credit.aspx?experiment_id=7&credit_token=abc&survey_code={id}',
  creditFor: ['completed', 'no_group'],
});
const generic = platform({ kind: 'generic', idParam: 'pid', redirect: 'https://example.org/done?pid={id}&outcome={outcome}', name: 'the panel' });
const lab = platform({ kind: 'lab' });

describe('Prolific', () => {
  it('reads PROLIFIC_PID, STUDY_ID and SESSION_ID from the link', () => {
    expect(readParticipantIds(prolific, PROLIFIC_QUERY)).toEqual({
      ok: true,
      ids: { participantId: PID, extra: { STUDY_ID: STUDY, SESSION_ID: SESSION } },
    });
    expect(readParticipantIds(prolific, new URLSearchParams(PROLIFIC_QUERY.slice(1)))).toMatchObject({ ok: true });
  });

  it('says clearly which id is missing, and never falls back to another', () => {
    expect(readParticipantIds(prolific, `?PROLIFIC_PID=${PID}&STUDY_ID=${STUDY}`)).toEqual({
      ok: false,
      errors: [
        {
          problem: 'missing',
          param: 'SESSION_ID',
          message: 'The Prolific session ID is missing. Please open the study again from Prolific.',
          detail: 'SESSION_ID is missing from the link',
        },
      ],
    });
    const none = readParticipantIds(prolific, '');
    expect(none.ok === false && none.errors.map((e) => e.param)).toEqual(['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID']);
  });

  it('rejects ids that do not look like Prolific ids', () => {
    const result = readParticipantIds(prolific, PROLIFIC_QUERY.replace(PID, 'abc'));
    expect(result).toMatchObject({
      ok: false,
      errors: [{ problem: 'malformed', param: 'PROLIFIC_PID', message: 'The Prolific ID does not look right. Please open the study again from Prolific.' }],
    });
  });

  it('recognises a link that was not opened from Prolific', () => {
    const preview = '?PROLIFIC_PID={{%PROLIFIC_PID%}}&STUDY_ID={{%STUDY_ID%}}&SESSION_ID={{%SESSION_ID%}}';
    const result = readParticipantIds(prolific, preview);
    expect(result.ok === false && result.errors.map((e) => e.problem)).toEqual(['placeholder', 'placeholder', 'placeholder']);
    expect(result.ok === false && result.errors[0]!.message).toBe(
      'The link holds a placeholder instead of your Prolific ID. Please open the study again from Prolific.',
    );
  });

  it('refuses a link that holds two different ids, but not the same id twice', () => {
    expect(readParticipantIds(prolific, `${PROLIFIC_QUERY}&PROLIFIC_PID=${'a'.repeat(24)}`)).toMatchObject({
      ok: false,
      errors: [{ problem: 'repeated', param: 'PROLIFIC_PID' }],
    });
    expect(readParticipantIds(prolific, `${PROLIFIC_QUERY}&PROLIFIC_PID=${PID}`)).toMatchObject({ ok: true });
  });

  it('sends each outcome back with its own completion code', () => {
    const ids = { participantId: PID, extra: {} };
    CODE_OUTCOMES.forEach((outcome, i) => {
      expect(platformDestination(prolific, outcome, ids)).toEqual({
        code: `CODE${i + 1}`,
        redirect: `https://app.prolific.com/submissions/complete?cc=CODE${i + 1}`,
      });
    });
    expect(platformWords(prolific, 'no_group', platformDestination(prolific, 'no_group', ids))).toEqual({
      lines: ['Your completion code is CODE2.', 'The button takes you back to Prolific and sends the code for you.'],
      button: 'Back to Prolific',
    });
  });

  it('needs a code for every outcome', () => {
    const { declined: _declined, ...four } = codes;
    expect(problemsOf({ kind: 'prolific', completion: four })).toEqual(['completion.declined: is missing; it must be a group of fields']);
    expect(problemsOf({ kind: 'prolific', completion: { ...codes, completed: { code: 'has space' } } })).toEqual([
      'completion.completed.code: must be a completion code: letters and digits only, but it is "has space"',
    ]);
  });
});

describe('SONA', () => {
  it('reads the survey code from the configured parameter', () => {
    expect(readParticipantIds(sona, '?id=12345')).toEqual({ ok: true, ids: { participantId: '12345', extra: {} } });
    expect(readParticipantIds(sona, '?id=%SURVEY_CODE%')).toMatchObject({ ok: false, errors: [{ problem: 'placeholder' }] });
    expect(readParticipantIds(sona, '?code=12345')).toMatchObject({
      ok: false,
      errors: [{ problem: 'missing', message: 'The SONA ID is missing. Please open the study again from SONA.' }],
    });
  });

  it('grants credit through the credit link for the outcomes listed, and says so plainly', () => {
    const ids = { participantId: '12345', extra: {} };
    const granted = platformDestination(sona, 'completed', ids);
    expect(granted).toEqual({ code: null, redirect: 'https://uni.sona-systems.com/webstudy_credit.aspx?experiment_id=7&credit_token=abc&survey_code=12345' });
    expect(platformWords(sona, 'completed', granted)).toEqual({ lines: ['The button takes you back to SONA, where your credit is recorded.'], button: 'Back to SONA' });
    const refused = platformDestination(sona, 'declined', ids);
    expect(refused).toEqual({ code: null, redirect: null });
    expect(platformWords(sona, 'declined', refused).button).toBeNull();
  });

  it('grants every outcome by default', () => {
    const all = platform({ kind: 'sona', creditUrl: 'https://x.sona-systems.com/c?survey_code={id}' });
    expect(all.kind === 'sona' && all.creditFor).toEqual([...CODE_OUTCOMES]);
    expect(all.kind === 'sona' && all.idParam).toBe('id');
  });

  it('needs {id} in the credit link and a web address', () => {
    expect(problemsOf({ kind: 'sona', creditUrl: 'https://x.sona-systems.com/c?survey_code=XXXX' })).toEqual(['creditUrl: must include {id}']);
    expect(problemsOf({ kind: 'sona', creditUrl: 'x.sona-systems.com/c?survey_code={id}' })).toEqual([
      'creditUrl: must be a full web address that starts with https://',
    ]);
    expect(problemsOf({ kind: 'sona', creditUrl: 'https://x/c?a={id}&b={pid}' })).toEqual([
      'creditUrl: uses {pid}, which is not known here; it may use {id}',
    ]);
  });
});

describe('a generic platform', () => {
  it('reads the configured parameter and fills the redirect with the id and outcome', () => {
    const read = readParticipantIds(generic, '?pid=p-42');
    expect(read).toEqual({ ok: true, ids: { participantId: 'p-42', extra: {} } });
    expect(platformDestination(generic, 'no_group', { participantId: 'a b&c', extra: {} })).toEqual({
      code: null,
      redirect: 'https://example.org/done?pid=a%20b%26c&outcome=no_group',
    });
    expect(platformWords(generic, 'completed', { code: null, redirect: 'x' }).button).toBe('Back to the panel');
  });

  it('rejects malformed ids', () => {
    expect(readParticipantIds(generic, '?pid=<script>')).toMatchObject({
      ok: false,
      errors: [{ problem: 'malformed', message: 'The participant ID does not look right. Please open the study again from the panel.' }],
    });
  });

  it('needs an id parameter and a redirect', () => {
    expect(problemsOf({ kind: 'generic' })).toEqual(['idParam: is missing; it must be text', 'redirect: is missing; it must be text']);
  });
});

describe('a lab', () => {
  it('reads the id the researcher typed and sends nobody anywhere', () => {
    expect(readParticipantIds(lab, '?participant=L-07')).toEqual({ ok: true, ids: { participantId: 'L-07', extra: {} } });
    expect(readParticipantIds(lab, '?participant=two%20words')).toMatchObject({
      ok: false,
      errors: [{ message: 'The participant id does not look right. Please ask the researcher to type it again. It may use letters, digits, - and _.' }],
    });
    expect(platformDestination(lab, 'completed', { participantId: 'L-07', extra: {} })).toEqual({ code: null, redirect: null });
    expect(platformWords(lab, 'completed', { code: null, redirect: null })).toEqual({
      lines: ['Please let the researcher know that you have finished.'],
      button: null,
    });
  });
});

describe('the platform as the browser sees it', () => {
  it('has no codes, links or patterns', () => {
    expect(publicPlatform(prolific)).toEqual({ kind: 'prolific', name: 'Prolific', idSource: 'link', idParams: ['PROLIFIC_PID', 'STUDY_ID', 'SESSION_ID'], idLabel: null });
    expect(publicPlatform(sona)).toEqual({ kind: 'sona', name: 'SONA', idSource: 'link', idParams: ['id'], idLabel: null });
    expect(publicPlatform(lab)).toEqual({ kind: 'lab', name: null, idSource: 'typed', idParams: ['participant'], idLabel: 'Participant ID' });
    expect(JSON.stringify(publicPlatform(prolific))).not.toContain('CODE');
  });

  it('names the platforms it knows when the kind is wrong', () => {
    expect(problemsOf({ kind: 'mturk' })).toEqual(['kind: must be one of prolific, sona, generic or lab, but it is "mturk"']);
  });
});

it('a custom id pattern must be a valid regular expression', () => {
  expect(problemsOf({ kind: 'lab', idPattern: '[a-' })).toEqual(['idPattern: must be a valid regular expression']);
  const digits = platform({ kind: 'lab', idPattern: '[0-9]{3}' });
  expect(readParticipantIds(digits, '?participant=123')).toMatchObject({ ok: true });
  expect(readParticipantIds(digits, '?participant=1234')).toMatchObject({ ok: false });
});
