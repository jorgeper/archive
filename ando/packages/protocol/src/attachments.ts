import { z } from 'zod';

/** The image types every harness Ando targets accepts (and the Anthropic Messages API's list). */
export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];
export const ImageMediaTypeSchema = z.enum(IMAGE_MEDIA_TYPES);

/** The most attachments one turn takes. */
export const MAX_ATTACHMENTS_PER_TURN = 10;
/** The largest attachment, decoded. The Anthropic per-image limit; a sane bound for any provider. */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** Base64 grows bytes by 4/3 (plus padding). */
const MAX_BASE64_CHARS = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4;

/** The decoded size of a base64 string, without decoding it. */
export function base64Bytes(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

/** The file extension for an image media type. */
export function imageExtension(mediaType: ImageMediaType): string {
  return mediaType === 'image/jpeg' ? 'jpg' : mediaType.slice('image/'.length);
}

/**
 * One attachment on the wire (`session.send`): the image bytes as base64. `name` is what the sender called it
 * (a pasted screenshot gets one from the client).
 */
export const TurnAttachmentSchema = z.strictObject({
  kind: z.literal('image'),
  media_type: ImageMediaTypeSchema,
  name: z.string().min(1).max(255),
  data: z
    .string()
    .min(1)
    .max(MAX_BASE64_CHARS, { message: `an attachment may be at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB` })
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, { message: 'attachment data must be base64' }),
});
export type TurnAttachment = z.infer<typeof TurnAttachmentSchema>;
export const TurnAttachmentsSchema = z.array(TurnAttachmentSchema).max(MAX_ATTACHMENTS_PER_TURN, {
  message: `a turn may carry at most ${MAX_ATTACHMENTS_PER_TURN} attachments`,
});

/** An attachment as stored with its turn: the file sits at `path` (relative to the session directory). */
export type AttachmentRecord = {
  kind: 'image';
  name: string;
  media_type: ImageMediaType;
  bytes: number;
  path: string;
};
