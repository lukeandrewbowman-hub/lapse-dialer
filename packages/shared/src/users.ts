import { z } from 'zod';
import { ROLES } from './roles';

export const MIN_PASSWORD = 10;
/** When the dialer hears a voicemail greeting: stay on the last try to leave a message, or always hang up. */
export const VOICEMAIL = ['last', 'never'] as const;

export const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  name: z.string().trim().min(1).max(100),
  role: z.enum(ROLES).default('agent'),
  ctmUserId: z.string().trim().max(40).nullish(),
});

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    role: z.enum(ROLES),
    active: z.boolean(),
    ctmUserId: z.string().trim().max(40).nullable(),
  })
  .partial()
  .strict();

/** What people choose for themselves. */
export const mySettingsSchema = z.object({
  maxTries: z.number().int().min(1).max(5).nullable(),
  outcomeAutoSaveSeconds: z.number().int().min(10).max(300).nullable(),
  voicemail: z.enum(VOICEMAIL),
}).partial().refine((s) => Object.keys(s).length > 0);

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.enum(ROLES),
  active: z.boolean(),
  ctmUserId: z.string().nullable(),
  maxTries: z.number().nullable(),
  outcomeAutoSaveSeconds: z.number().nullable(),
  voicemail: z.enum(VOICEMAIL),
  hasPassword: z.boolean().optional(),
});

export type CreateUser = z.input<typeof createUserSchema>;
export type UpdateUser = z.infer<typeof updateUserSchema>;
export type User = z.infer<typeof userSchema>;
