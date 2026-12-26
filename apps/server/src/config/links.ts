// The study link to give each platform, printed at start (SPEC: https://<host>/s/<studyId>?<ids>).
import { PROLIFIC_PARAMS, type Study } from '@river/shared';

export function studyLink(base: string, study: Study): string {
  const page = `${base}/s/${encodeURIComponent(study.id)}`;
  const platform = study.platform;
  switch (platform.kind) {
    case 'prolific':
      return `${page}?${PROLIFIC_PARAMS.map((p) => `${p}={{%${p}%}}`).join('&')}`;
    case 'sona':
      return `${page}?${platform.idParam}=%SURVEY_CODE%`;
    case 'generic':
      return `${page}?${platform.idParam}=<participant id>`;
    case 'lab':
      return `${page} (the researcher types the ${platform.idLabel.toLowerCase()})`;
    case 'play':
      // The play site's built-in study has no link: people start from the play site's own pages.
      return base;
  }
}
