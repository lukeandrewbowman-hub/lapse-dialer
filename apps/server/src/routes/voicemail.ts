import type { FastifyInstance } from 'fastify';
import { heardIn } from '@npd/shared';
import { HttpError, type Guard } from '../http';
import type { Judge, Transcribe } from '../services/listener';

/** The dialer sends the first seconds of a call here to tell who picked up. Neither the sound nor the words are stored. */
export function voicemailRoutes(app: FastifyInstance, requireUser: Guard, transcribe: Transcribe | null, judge: Judge) {
  app.addContentTypeParser('audio/webm', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.get('/api/voicemail', async (req) => {
    await requireUser(req);
    return { on: !!transcribe };
  });

  app.post('/api/voicemail', async (req) => {
    await requireUser(req);
    if (!transcribe || !Buffer.isBuffer(req.body)) throw new HttpError(400, 'Nothing to listen to.');
    const said = await transcribe(new Blob([new Uint8Array(req.body)], { type: 'audio/webm' }));
    const who = await judge(said).catch((error: unknown) => {
      req.log.warn(error);
      return '' as const;
    });
    // Wording that leaves no doubt needn't be heard twice; Claude's judgment of the rest does.
    return { said, who, sure: !!who && heardIn(said) === who };
  });
}
