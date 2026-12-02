import { Router, Request, Response } from 'express';
import z from 'zod';
import { prisma } from '../db/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { validateParams } from '../middleware/validate.js';
import { writeLimiter } from '../middleware/rateLimit.js';
import {
  MAX_OPEN_LISTINGS_PER_USER,
  isGenderPreference,
  isListingType,
  isPubliclyVisible,
  normalizeContact,
  normalizeTargetLevel,
  validateDescription,
  validateTitle,
} from '../services/partnerListingService.js';

export const partnerListingRoutes = Router();
const listingIdParam = z.object({ id: z.string().uuid() });

/**
 * Every route here is authenticated, the read ones included.
 *
 * The feed publishes a Telegram handle for each poster, which is exactly what a
 * scraper wants. Behind a token it is only reachable by people the bot already knows,
 * and the mini-app always holds one by the time this screen opens.
 */
partnerListingRoutes.use(authenticate);

/** Shape shown to other users — no admin note, and nothing the author has not published. */
const PUBLIC_AUTHOR = {
  select: {
    id: true,
    displayName: true,
    username: true,
    avatarUrl: true,
    level: true,
    gender: true,
    isPremium: true,
  },
} as const;

const PUBLIC_FIELDS = {
  id: true,
  userId: true,
  type: true,
  title: true,
  description: true,
  targetLevel: true,
  genderPreference: true,
  contactInfo: true,
  status: true,
  isActive: true,
  viewsCount: true,
  createdAt: true,
  updatedAt: true,
  user: PUBLIC_AUTHOR,
} as const;

/**
 * GET /listings
 * Public feed of approved & active listings.
 */
partnerListingRoutes.get('/', async (req: Request, res: Response) => {
  try {
    const { type, search, level, gender, page = '1', limit = '20' } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(50, Math.max(1, parseInt(limit as string, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const where: any = {
      status: 'approved',
      isActive: true,
    };

    if (type && type !== 'all' && typeof type === 'string') {
      where.type = type;
    }

    if (level && level !== 'all' && typeof level === 'string') {
      where.targetLevel = level;
    }

    if (gender && gender !== 'all' && typeof gender === 'string') {
      where.genderPreference = {
        in: [gender, 'any'],
      };
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const q = search.trim().slice(0, 100);
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { targetLevel: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [listings, total] = await Promise.all([
      (prisma as any).partnerListing.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limitNum,
        select: PUBLIC_FIELDS,
      }),
      (prisma as any).partnerListing.count({ where }),
    ]);

    return res.json({
      listings,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum),
    });
  } catch (err: any) {
    console.error('Error fetching partner listings:', err);
    return res.status(500).json({ error: 'Failed to fetch listings' });
  }
});

/**
 * GET /listings/my
 * User's own listings (including pending, approved, rejected)
 */
partnerListingRoutes.get('/my', async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const listings = await (prisma as any).partnerListing.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        userId: true,
        type: true,
        title: true,
        description: true,
        targetLevel: true,
        genderPreference: true,
        contactInfo: true,
        status: true,
        isActive: true,
        adminNote: true,
        viewsCount: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return res.json({ listings, maxOpen: MAX_OPEN_LISTINGS_PER_USER });
  } catch (err: any) {
    console.error('Error fetching my listings:', err);
    return res.status(500).json({ error: 'Failed to fetch your listings' });
  }
});

/**
 * POST /listings/views
 * Counts one view each for the listings the reader actually scrolled past.
 *
 * The client batches ids and drops repeats, so the number an author sees is people
 * who saw the card rather than page loads. Self-views are excluded — an author
 * refreshing their own post is not reach.
 */
partnerListingRoutes.post('/views', writeLimiter, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { ids } = req.body ?? {};

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.json({ counted: 0 });
    }

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const clean = Array.from(new Set(ids.filter((id: unknown) => typeof id === 'string' && uuid.test(id)))).slice(0, 50);

    if (clean.length === 0) {
      return res.json({ counted: 0 });
    }

    const result = await (prisma as any).partnerListing.updateMany({
      where: {
        id: { in: clean },
        status: 'approved',
        isActive: true,
        NOT: { userId },
      },
      data: { viewsCount: { increment: 1 } },
    });

    return res.json({ counted: result.count });
  } catch (err: any) {
    console.error('Error counting listing views:', err);
    return res.status(500).json({ error: 'Failed to count views' });
  }
});

/**
 * GET /listings/:id
 * Single listing detail. Only the author may read one that is not live.
 */
partnerListingRoutes.get('/:id', validateParams(listingIdParam), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = req.user?.userId;

    const listing = await (prisma as any).partnerListing.findUnique({
      where: { id },
      include: { user: PUBLIC_AUTHOR },
    });

    if (!listing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    // A listing still in moderation, rejected, or paused is the author's business
    // alone — an id guess must not expose it.
    if (!isPubliclyVisible(listing) && listing.userId !== userId) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    return res.json({ listing });
  } catch (err: any) {
    console.error('Error fetching listing:', err);
    return res.status(500).json({ error: 'Failed to fetch listing' });
  }
});

/**
 * POST /listings
 * Create new listing (defaults to status = 'pending')
 */
partnerListingRoutes.post('/', writeLimiter, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { type, title, description, targetLevel, genderPreference, contactInfo } = req.body ?? {};

    if (!isListingType(type)) {
      return res.status(400).json({ error: 'Choose a listing type: partner, teacher or student.' });
    }

    const validTitle = validateTitle(title);
    if (!validTitle.ok) return res.status(400).json({ error: validTitle.error });

    const validDescription = validateDescription(description);
    if (!validDescription.ok) return res.status(400).json({ error: validDescription.error });

    const validContact = normalizeContact(contactInfo);
    if (!validContact.ok) return res.status(400).json({ error: validContact.error });

    const openCount = await (prisma as any).partnerListing.count({
      where: { userId, status: { in: ['pending', 'approved'] } },
    });

    if (openCount >= MAX_OPEN_LISTINGS_PER_USER) {
      return res.status(429).json({
        error: `You can have ${MAX_OPEN_LISTINGS_PER_USER} listings at a time. Delete or finish one before posting another.`,
      });
    }

    const listing = await (prisma as any).partnerListing.create({
      data: {
        userId,
        type,
        title: validTitle.value,
        description: validDescription.value,
        targetLevel: normalizeTargetLevel(targetLevel),
        genderPreference: isGenderPreference(genderPreference) ? genderPreference : 'any',
        contactInfo: validContact.value,
        status: 'pending',
        isActive: true,
      },
      include: { user: PUBLIC_AUTHOR },
    });

    return res.status(201).json({
      message: 'Listing submitted. It goes live once a moderator approves it.',
      listing,
    });
  } catch (err: any) {
    console.error('Error creating listing:', err);
    return res.status(500).json({ error: 'Could not create the listing' });
  }
});

/**
 * PATCH /listings/:id
 * Edit listing
 */
partnerListingRoutes.patch('/:id', writeLimiter, validateParams(listingIdParam), async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    if (existing.userId !== userId) {
      return res.status(403).json({ error: 'You cannot edit this listing' });
    }

    const { type, title, description, targetLevel, genderPreference, contactInfo, isActive } = req.body ?? {};

    const updates: any = {};

    // Only the fields a moderator reads send a listing back for re-approval. Pausing it
    // or narrowing who it is aimed at does not change what was approved.
    let contentChanged = false;

    if (type !== undefined) {
      if (!isListingType(type)) {
        return res.status(400).json({ error: 'Choose a listing type: partner, teacher or student.' });
      }
      if (type !== existing.type) {
        updates.type = type;
        contentChanged = true;
      }
    }

    if (title !== undefined) {
      const validTitle = validateTitle(title);
      if (!validTitle.ok) return res.status(400).json({ error: validTitle.error });
      if (validTitle.value !== existing.title) {
        updates.title = validTitle.value;
        contentChanged = true;
      }
    }

    if (description !== undefined) {
      const validDescription = validateDescription(description);
      if (!validDescription.ok) return res.status(400).json({ error: validDescription.error });
      if (validDescription.value !== existing.description) {
        updates.description = validDescription.value;
        contentChanged = true;
      }
    }

    if (targetLevel !== undefined) {
      updates.targetLevel = normalizeTargetLevel(targetLevel);
    }

    if (genderPreference !== undefined) {
      if (!isGenderPreference(genderPreference)) {
        return res.status(400).json({ error: 'Gender preference must be any, male or female.' });
      }
      updates.genderPreference = genderPreference;
    }

    if (contactInfo !== undefined) {
      const validContact = normalizeContact(contactInfo);
      if (!validContact.ok) return res.status(400).json({ error: validContact.error });
      if (validContact.value !== existing.contactInfo) {
        updates.contactInfo = validContact.value;
        contentChanged = true;
      }
    }

    if (typeof isActive === 'boolean') {
      updates.isActive = isActive;
    }

    if (contentChanged) {
      updates.status = 'pending';
      updates.adminNote = null;
    }

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: updates,
      include: { user: PUBLIC_AUTHOR },
    });

    return res.json({
      message: contentChanged
        ? 'Listing updated and sent back for approval.'
        : 'Listing updated.',
      listing: updated,
    });
  } catch (err: any) {
    console.error('Error updating listing:', err);
    return res.status(500).json({ error: 'Could not update the listing' });
  }
});

/**
 * PATCH /listings/:id/toggle-active
 * Toggle active state of listing
 */
partnerListingRoutes.patch('/:id/toggle-active', writeLimiter, validateParams(listingIdParam), async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    if (existing.userId !== userId) {
      return res.status(403).json({ error: 'You cannot change this listing' });
    }

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: { isActive: !existing.isActive },
    });

    return res.json({ listing: updated });
  } catch (err: any) {
    console.error('Error toggling active listing:', err);
    return res.status(500).json({ error: 'Could not change the listing status' });
  }
});

/**
 * DELETE /listings/:id
 * Delete user's own listing
 */
partnerListingRoutes.delete('/:id', writeLimiter, validateParams(listingIdParam), async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    if (existing.userId !== userId) {
      return res.status(403).json({ error: 'You cannot delete this listing' });
    }

    await (prisma as any).partnerListing.delete({ where: { id } });
    return res.json({ message: 'Listing deleted' });
  } catch (err: any) {
    console.error('Error deleting listing:', err);
    return res.status(500).json({ error: 'Could not delete the listing' });
  }
});
