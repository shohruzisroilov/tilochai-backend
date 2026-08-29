/**
 * Pure helpers behind /listings.
 *
 * The validation lives here rather than inline in the route so the rules are testable
 * without a database, and so the user-facing route and the admin route cannot drift
 * apart on what counts as a valid listing.
 */

export const LISTING_TYPES = ['partner', 'teacher', 'student'] as const;
export type ListingType = (typeof LISTING_TYPES)[number];

export const LISTING_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

export const GENDER_PREFERENCES = ['any', 'male', 'female'] as const;

export const TITLE_MIN = 3;
export const TITLE_MAX = 120;
export const DESCRIPTION_MIN = 10;
export const DESCRIPTION_MAX = 2000;

/**
 * How many listings one person may have waiting or live at once.
 *
 * Without a cap a single user can fill the whole feed, and the feed is the product:
 * a wall of one person's posts is what makes a board like this stop being useful.
 * Rejected ones are not counted — they are already invisible, and counting them would
 * punish someone for a moderator's decision.
 */
export const MAX_OPEN_LISTINGS_PER_USER = 3;

export function isListingType(value: unknown): value is ListingType {
  return typeof value === 'string' && (LISTING_TYPES as readonly string[]).includes(value);
}

export function isListingStatus(value: unknown): value is ListingStatus {
  return typeof value === 'string' && (LISTING_STATUSES as readonly string[]).includes(value);
}

export function isGenderPreference(value: unknown): boolean {
  return typeof value === 'string' && (GENDER_PREFERENCES as readonly string[]).includes(value);
}

export type Validated<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Telegram usernames are the only contact this field accepts.
 *
 * The app opens whatever is stored here as a link, so an unconstrained string was an
 * open redirect waiting for a moderator to nod through `http://…`. Every accepted form
 * — bare handle, @handle, or a t.me link — is stored in one shape, so the client never
 * has to guess how to open it.
 *
 * Telegram's own rule: 5-32 characters, letters/digits/underscore, must start with a
 * letter. Numeric-only and `+998…` phone links are refused, since a phone number is
 * personal data this board has no reason to publish.
 */
export function normalizeContact(input: unknown): Validated<string> {
  if (typeof input !== 'string' || input.trim() === '') {
    return { ok: false, error: 'Enter your Telegram username so people can reach you.' };
  }

  let handle = input.trim();

  // Strip a t.me / telegram.me link down to the handle it points at.
  const linkMatch = /^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/(?:@)?([^/?#]+)/i.exec(handle);
  if (linkMatch) {
    handle = linkMatch[1];
  }

  handle = handle.replace(/^@+/, '').trim();

  // A joinchat/invite hash is a group link, not a person — it cannot be messaged.
  if (/^(joinchat|\+)/i.test(handle)) {
    return { ok: false, error: 'Group invite links are not accepted — use your own @username.' };
  }

  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(handle)) {
    return {
      ok: false,
      error:
        'That does not look like a Telegram username. Use @username — 5-32 characters, letters, digits and underscores, starting with a letter.',
    };
  }

  return { ok: true, value: `@${handle}` };
}

export function validateTitle(input: unknown): Validated<string> {
  if (typeof input !== 'string') {
    return { ok: false, error: `Title must be between ${TITLE_MIN} and ${TITLE_MAX} characters.` };
  }
  const title = input.trim().replace(/\s+/g, ' ');
  if (title.length < TITLE_MIN || title.length > TITLE_MAX) {
    return { ok: false, error: `Title must be between ${TITLE_MIN} and ${TITLE_MAX} characters.` };
  }
  return { ok: true, value: title };
}

export function validateDescription(input: unknown): Validated<string> {
  if (typeof input !== 'string') {
    return {
      ok: false,
      error: `Description must be between ${DESCRIPTION_MIN} and ${DESCRIPTION_MAX} characters.`,
    };
  }
  const description = input.trim();
  if (description.length < DESCRIPTION_MIN || description.length > DESCRIPTION_MAX) {
    return {
      ok: false,
      error: `Description must be between ${DESCRIPTION_MIN} and ${DESCRIPTION_MAX} characters.`,
    };
  }
  return { ok: true, value: description };
}

/** Optional free-ish text; an empty value clears the column rather than storing "". */
export function normalizeTargetLevel(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  const level = String(input).trim().slice(0, 30);
  return level === '' ? null : level;
}

/**
 * Whether a listing is visible to someone other than its author.
 *
 * Both the feed and the single-listing route ask this, so a listing awaiting
 * moderation cannot be read by anyone who happens to hold its id.
 */
export function isPubliclyVisible(listing: { status: string; isActive: boolean }): boolean {
  return listing.status === 'approved' && listing.isActive;
}
