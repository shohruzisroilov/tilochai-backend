import { Router, Request, Response } from 'express';
import { prisma } from '../db/prisma.js';
import { authenticate } from '../middleware/auth.js';

export const partnerListingRoutes = Router();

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
      const q = search.trim();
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
          viewsCount: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: {
              id: true,
              displayName: true,
              username: true,
              avatarUrl: true,
              level: true,
              gender: true,
              isPremium: true,
            },
          },
        },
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
partnerListingRoutes.get('/my', authenticate, async (req: Request, res: Response) => {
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

    return res.json({ listings });
  } catch (err: any) {
    console.error('Error fetching my listings:', err);
    return res.status(500).json({ error: 'Failed to fetch your listings' });
  }
});

/**
 * GET /listings/:id
 * Single listing detail + increment views count
 */
partnerListingRoutes.get('/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const listing = await (prisma as any).partnerListing.findUnique({
      where: { id },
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
          },
        },
      },
    });

    if (!listing) {
      return res.status(404).json({ error: 'Listing not found' });
    }

    // Increment view count if approved and active
    if (listing.status === 'approved' && listing.isActive) {
      (prisma as any).partnerListing.update({
        where: { id },
        data: { viewsCount: { increment: 1 } },
      }).catch(() => {});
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
partnerListingRoutes.post('/', authenticate, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { type, title, description, targetLevel, genderPreference, contactInfo } = req.body;

    if (!type || !['partner', 'teacher', 'student'].includes(type)) {
      return res.status(400).json({ error: 'E\'lon turi noto\'g\'ri (partner, teacher yoki student bo\'lishi kerak)' });
    }

    if (!title || typeof title !== 'string' || title.trim().length < 3 || title.trim().length > 120) {
      return res.status(400).json({ error: 'Sarlavha 3 va 120 belgi orasida bo\'lishi kerak' });
    }

    if (!description || typeof description !== 'string' || description.trim().length < 10 || description.trim().length > 2000) {
      return res.status(400).json({ error: 'Batafsil ma\'lumot 10 va 2000 belgi orasida bo\'lishi kerak' });
    }

    if (!contactInfo || typeof contactInfo !== 'string' || contactInfo.trim().length < 2) {
      return res.status(400).json({ error: 'Bog\'lanish uchun Telegram login yoki manzilni kiriting' });
    }

    // Sanitize contactInfo: ensure @ prefix if single word without URL
    let cleanContact = contactInfo.trim();
    if (!cleanContact.startsWith('@') && !cleanContact.startsWith('http') && !cleanContact.includes(' ')) {
      cleanContact = `@${cleanContact}`;
    }

    const listing = await (prisma as any).partnerListing.create({
      data: {
        userId,
        type,
        title: title.trim(),
        description: description.trim(),
        targetLevel: targetLevel ? String(targetLevel).trim() : null,
        genderPreference: genderPreference && ['any', 'male', 'female'].includes(genderPreference) ? genderPreference : 'any',
        contactInfo: cleanContact,
        status: 'pending',
        isActive: true,
      },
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
          },
        },
      },
    });

    return res.status(201).json({
      message: 'E\'loningiz muvaffaqiyatli yarartildi! Moderator (admin) tasdiqlagach hammaga ko\'rinadi.',
      listing,
    });
  } catch (err: any) {
    console.error('Error creating listing:', err);
    return res.status(500).json({ error: 'E\'lon yarartishda xatolik yuz berdi' });
  }
});

/**
 * PATCH /listings/:id
 * Edit listing
 */
partnerListingRoutes.patch('/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'E\'lon topilmadi' });
    }

    if (existing.userId !== userId) {
      return res.status(403).json({ error: 'Ushbu e\'lonni tahrirlashga ruxsatingiz yo\'q' });
    }

    const { type, title, description, targetLevel, genderPreference, contactInfo, isActive } = req.body;

    const updates: any = {};

    let contentChanged = false;

    if (type && ['partner', 'teacher', 'student'].includes(type) && type !== existing.type) {
      updates.type = type;
      contentChanged = true;
    }

    if (title && typeof title === 'string' && title.trim().length >= 3 && title.trim() !== existing.title) {
      updates.title = title.trim();
      contentChanged = true;
    }

    if (description && typeof description === 'string' && description.trim().length >= 10 && description.trim() !== existing.description) {
      updates.description = description.trim();
      contentChanged = true;
    }

    if (targetLevel !== undefined) {
      updates.targetLevel = targetLevel ? String(targetLevel).trim() : null;
    }

    if (genderPreference && ['any', 'male', 'female'].includes(genderPreference)) {
      updates.genderPreference = genderPreference;
    }

    if (contactInfo && typeof contactInfo === 'string' && contactInfo.trim().length >= 2) {
      let cleanContact = contactInfo.trim();
      if (!cleanContact.startsWith('@') && !cleanContact.startsWith('http') && !cleanContact.includes(' ')) {
        cleanContact = `@${cleanContact}`;
      }
      updates.contactInfo = cleanContact;
    }

    if (typeof isActive === 'boolean') {
      updates.isActive = isActive;
    }

    // If core content changed, reset status to pending for admin re-approval
    if (contentChanged) {
      updates.status = 'pending';
      updates.adminNote = null;
    }

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: updates,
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
          },
        },
      },
    });

    return res.json({
      message: contentChanged
        ? 'E\'lon tahrirlandi va admin tasdiqlashi uchun qayta yuborildi.'
        : 'E\'lon muvaffaqiyatli yangilandi.',
      listing: updated,
    });
  } catch (err: any) {
    console.error('Error updating listing:', err);
    return res.status(500).json({ error: 'E\'lonni yangilashda xatolik' });
  }
});

/**
 * PATCH /listings/:id/toggle-active
 * Toggle active state of listing
 */
partnerListingRoutes.patch('/:id/toggle-active', authenticate, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'E\'lon topilmadi' });
    }

    if (existing.userId !== userId) {
      return res.status(403).json({ error: 'Ruxsat berilmagan' });
    }

    const updated = await (prisma as any).partnerListing.update({
      where: { id },
      data: { isActive: !existing.isActive },
    });

    return res.json({ listing: updated });
  } catch (err: any) {
    console.error('Error toggling active listing:', err);
    return res.status(500).json({ error: 'Statusni o\'zgartirishda xatolik' });
  }
});

/**
 * DELETE /listings/:id
 * Delete user's own listing
 */
partnerListingRoutes.delete('/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    const { id } = req.params;

    const existing = await (prisma as any).partnerListing.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: 'E\'lon topilmadi' });
    }

    if (existing.userId !== userId) {
      return res.status(403).json({ error: 'O\'chirishga ruxsat yo\'q' });
    }

    await (prisma as any).partnerListing.delete({ where: { id } });
    return res.json({ message: 'E\'lon muvaffaqiyatli o\'chirildi' });
  } catch (err: any) {
    console.error('Error deleting listing:', err);
    return res.status(500).json({ error: 'E\'lonni o\'chirishda xatolik' });
  }
});
