import { Router, Request, Response } from 'express';
import { prisma } from '../../db/prisma.js';
import { deliver, escapeHtml } from '../../services/notificationService.js';
import {
  isGenderPreference,
  isListingStatus,
  isListingType,
  normalizeContact,
  normalizeTargetLevel,
  validateDescription,
  validateTitle,
} from '../../services/partnerListingService.js';

export const adminListingRoutes = Router();

/**
 * Tells the author what a moderator decided.
 *
 * Without this the only way to learn a listing went live — or why it did not — was to
 * reopen the app and check, so approvals went unnoticed and rejections looked like the
 * post had vanished. Delivery is best-effort: a blocked bot must not fail the
 * moderation action itself, and `counts: false` keeps a decision the user asked for out
 * of the unanswered-ping fatigue counter.
 */
async function notifyAuthor(
  listing: { title: string; user?: { id?: string; telegramId?: number | bigint } | null },
  status: 'approved' | 'rejected',
  adminNote?: string | null
): Promise<void> {
  if (!listing.user) return;

  const title = escapeHtml(listing.title);
  const text =
    status === 'approved'
      ? `✅ <b>E'loningiz chop etildi</b>\n\n"${title}"\n\nEndi u E'lonlar bo'limida hammaga ko'rinadi.`
      : `❌ <b>E'loningiz tasdiqlanmadi</b>\n\n"${title}"` +
        (adminNote ? `\n\n<b>Sabab:</b> ${escapeHtml(adminNote)}` : '') +
        `\n\nUni tahrirlab, qayta tekshiruvga yuborishingiz mumkin.`;

  try {
    await deliver(listing.user, text, { buttonText: "E'lonlarni ochish", counts: false });
  } catch (err: any) {
    console.warn('[admin/listings] Could not notify author:', err?.message);
  }
}

/**
 * GET /admin/listings
 * Fetch listings with pagination, filter status & type, search keyword, and status counts.
 */
adminListingRoutes.get('/listings', async (req: Request, res: Response) => {
  try {
    const { status = 'all', type = 'all', search, page = '1', limit = '15' } = req.query;

    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 15));
    const skip = (pageNum - 1) * limitNum;

    const where: any = {};

    if (status && status !== 'all' && ['pending', 'approved', 'rejected'].includes(status as string)) {
      where.status = status;
    }

    if (type && type !== 'all' && ['partner', 'teacher', 'student'].includes(type as string)) {
      where.type = type;
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const q = search.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { contactInfo: { contains: q, mode: 'insensitive' } },
        { targetLevel: { contains: q, mode: 'insensitive' } },
        { user: { displayName: { contains: q, mode: 'insensitive' } } },
        { user: { username: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [listings, total, pendingCount, approvedCount, rejectedCount] = await Promise.all([
      (prisma as any).partnerListing.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limitNum,
        include: {
          user: {
            select: {
              id: true,
              displayName: true,
              username: true,
              avatarUrl: true,
              level: true,
              gender: true,
              isPremium: true,
              telegramId: true,
            },
          },
        },
      }),
      (prisma as any).partnerListing.count({ where }),
      (prisma as any).partnerListing.count({ where: { status: 'pending' } }),
      (prisma as any).partnerListing.count({ where: { status: 'approved' } }),
      (prisma as any).partnerListing.count({ where: { status: 'rejected' } }),
    ]);

    return res.json({
      listings,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum),
      counts: {
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
        total: pendingCount + approvedCount + rejectedCount,
      },
    });
  } catch (err: any) {
    console.error('Error in admin GET /listings:', err);
    return res.status(500).json({ error: 'Failed to fetch admin listings' });
  }
});

/**
 * PATCH /admin/listings/:id/status
 * Approve or Reject a listing with optional adminNote
 */
adminListingRoutes.patch('/listings/:id/status', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, adminNote } = req.body;

    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({ error: 'Status must be "approved" or "rejected"' });
    }

    const listing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!listing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    const nextNote = adminNote !== undefined ? adminNote : listing.adminNote;

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: {
        status,
        adminNote: nextNote,
        updatedAt: new Date(),
      },
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            username: true,
            avatarUrl: true,
            level: true,
            telegramId: true,
          },
        },
      },
    });

    // The decision is already saved; telling the author is a side effect that must not
    // be able to undo it, so it is awaited only to log its own failure.
    await notifyAuthor(updated, status, nextNote);

    return res.json({
      message: status === 'approved' ? 'Listing approved successfully.' : 'Listing rejected.',
      listing: updated,
    });
  } catch (err: any) {
    console.error('Error updating listing status:', err);
    return res.status(500).json({ error: 'Failed to update listing status' });
  }
});

/**
 * PATCH /admin/listings/:id/toggle-active
 * Toggle active state of listing
 */
adminListingRoutes.patch('/listings/:id/toggle-active', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: { isActive: !existing.isActive, updatedAt: new Date() },
    });

    return res.json({ listing: updated });
  } catch (err: any) {
    console.error('Error toggling active:', err);
    return res.status(500).json({ error: 'Failed to toggle active state' });
  }
});

/**
 * PUT /admin/listings/:id
 * Admin edit listing details
 */
adminListingRoutes.put('/listings/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { type, title, description, targetLevel, genderPreference, contactInfo, status, isActive, adminNote } = req.body;

    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    // The same validators the user-facing route runs, so a moderator's edit cannot
    // write a title, description or contact the app itself would have refused.
    const data: any = { updatedAt: new Date() };

    if (type !== undefined) {
      if (!isListingType(type)) return res.status(400).json({ error: 'Invalid listing type' });
      data.type = type;
    }

    if (title !== undefined) {
      const validTitle = validateTitle(title);
      if (!validTitle.ok) return res.status(400).json({ error: validTitle.error });
      data.title = validTitle.value;
    }

    if (description !== undefined) {
      const validDescription = validateDescription(description);
      if (!validDescription.ok) return res.status(400).json({ error: validDescription.error });
      data.description = validDescription.value;
    }

    if (targetLevel !== undefined) data.targetLevel = normalizeTargetLevel(targetLevel);

    if (genderPreference !== undefined) {
      if (!isGenderPreference(genderPreference)) {
        return res.status(400).json({ error: 'Invalid gender preference' });
      }
      data.genderPreference = genderPreference;
    }

    if (contactInfo !== undefined) {
      const validContact = normalizeContact(contactInfo);
      if (!validContact.ok) return res.status(400).json({ error: validContact.error });
      data.contactInfo = validContact.value;
    }

    if (status !== undefined) {
      if (!isListingStatus(status)) return res.status(400).json({ error: 'Invalid status' });
      data.status = status;
    }

    if (typeof isActive === 'boolean') data.isActive = isActive;
    if (adminNote !== undefined) data.adminNote = adminNote;

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data,
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            username: true,
            avatarUrl: true,
            level: true,
            telegramId: true,
          },
        },
      },
    });

    // An edit that also decides the listing's fate notifies the author, exactly as the
    // approve/reject buttons do.
    if (data.status && data.status !== existing.status && data.status !== 'pending') {
      await notifyAuthor(updated, data.status, data.adminNote ?? existing.adminNote);
    }

    return res.json({ message: 'Listing updated successfully', listing: updated });
  } catch (err: any) {
    console.error('Error admin editing listing:', err);
    return res.status(500).json({ error: 'Failed to edit listing' });
  }
});

/**
 * DELETE /admin/listings/:id
 * Admin delete listing
 */
adminListingRoutes.delete('/listings/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    await (prisma as any).partnerListing.delete({ where: { id } });
    return res.json({ message: 'Listing deleted successfully' });
  } catch (err: any) {
    console.error('Error admin deleting listing:', err);
    return res.status(500).json({ error: 'Failed to delete listing' });
  }
});
