import { expect, it } from 'vitest';
import { isVoicemail } from './voicemail';

it.each([
  "Hi, you've reached Rosa. Please leave a message.",
  'Your call has been forwarded to an automatic voice message system.',
  'The person you are trying to reach is not available. At the tone, please record your message.',
  'Sorry I can’t take your call right now',
  'The voice mailbox is full and cannot accept messages',
  "Leave your name and number and I'll call you back",
  'please leave. A message', // split between two clips
])('knows a voicemail: %s', (said) => expect(isVoicemail(said)).toBe(true));

it.each([
  '', 'Hello?', "She's not available right now, do you want to leave a message?", 'Can I take a message?', 'I got your voicemail yesterday',
  "Hi, if you record your name and reason for calling, I'll see if this person is available.",
])('leaves a person alone: %s', (said) => expect(isVoicemail(said)).toBe(false));
