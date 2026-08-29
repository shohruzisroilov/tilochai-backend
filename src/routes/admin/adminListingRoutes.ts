import { Router, Request, Response } from 'express';
import { prisma } from '../../db/prisma.js';

export const adminListingRoutes = Router();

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
      return res.status(400).json({ error: 'Status "approved" yoki "rejected" bo\'lishi kerak' });
    }

    const listing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!listing) {
      return res.status(404).json({ error: 'E\'lon topilmadi' });
    }

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: {
        status,
        adminNote: adminNote !== undefined ? adminNote : listing.adminNote,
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
          },
        },
      },
    });

    return res.json({
      message: status === 'approved' ? 'E\'lon muvaffaqiyatli tasdiqlandi!' : 'E\'lon rad etildi.',
      listing: updated,
    });
  } catch (err: any) {
    console.error('Error updating listing status:', err);
    return res.status(500).json({ error: 'Statusni yangilashda xatolik' });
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
      return res.status(404).json({ error: 'E\'lon topilmadi' });
    }

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: { isActive: !existing.isActive, updatedAt: new Date() },
    });

    return res.json({ listing: updated });
  } catch (err: any) {
    console.error('Error toggling active:', err);
    return res.status(500).json({ error: 'Faollik holatini o\'zgartirishda xatolik' });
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
      return res.status(404).json({ error: 'E\'lon topilmadi' });
    }

    const data: any = { updatedAt: new Date() };
    if (type && ['partner', 'teacher', 'student'].includes(type)) data.type = type;
    if (title) data.title = title.trim();
    if (description) data.description = description.trim();
    if (targetLevel !== undefined) data.targetLevel = targetLevel ? targetLevel.trim() : null;
    if (genderPreference) data.genderPreference = genderPreference;
    if (contactInfo) data.contactInfo = contactInfo.trim();
    if (status && ['pending', 'approved', 'rejected'].includes(status)) data.status = status;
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
          },
        },
      },
    });

    return res.json({ message: 'E\'lon yangilandi', listing: updated });
  } catch (err: any) {
    console.error('Error admin editing listing:', err);
    return res.status(500).json({ error: 'E\'lonni tahrirlashda xatolik' });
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
      return res.status(404).json({ error: 'E\'lon topilmadi' });
    }

    await (prisma as any).partnerListing.delete({ where: { id } });
    return res.json({ message: 'E\'lon o\'chirib tashlandi' });
  } catch (err: any) {
    console.error('Error admin deleting listing:', err);
    return res.status(500).json({ error: 'E\'lonni o\'chirishda xatolik' });
  }
});
