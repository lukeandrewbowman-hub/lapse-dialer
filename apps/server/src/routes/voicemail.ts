import type { FastifyInstance } from 'fastify';
import { HttpError, type Guard } from '../http';
import type { Transcribe } from '../services/listener';

/** The dialer sends the first seconds of a call here to recognize a voicemail greeting. Neither the sound nor the words are stored. */
export function voicemailRoutes(app: FastifyInstance, requireUser: Guard, transcribe: Transcribe | null) {
  app.addContentTypeParser('audio/webm', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.get('/api/voicemail', async (req) => {
    await requireUser(req);
    return { on: !!transcribe };
  });

  app.post('/api/voicemail', async (req) => {
    await requireUser(req);
    if (!transcribe || !Buffer.isBuffer(req.body)) throw new HttpError(400, 'Nothing to listen to.');
    return { said: await transcribe(new Blob([new Uint8Array(req.body)], { type: 'audio/webm' })) };
  });
}
