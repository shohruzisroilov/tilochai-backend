import { prisma } from '../db/prisma.js';
import { invalidateBanCache } from './banCache.js';

export const REPORT_REASONS = ['inappropriate', 'harassment', 'spam', 'fake', 'other'];

const AUTO_BAN_DISTINCT_REPORTERS = 3;
const CREDIBLE_REPORTER_MIN_AGE_HOURS = 48;
const CREDIBLE_REPORTER_MIN_SESSIONS = 1;

/**
 * Records a user report + block and triggers automatic suspension if enough
 * distinct credible reporters flag the target within 24 hours.
 */
export async function submitCredibleReport({
  reporterId,
  reportedId,
  reason,
  sessionId,
  groupRoomId,
  onAutoBan,
}: {
  reporterId: string;
  reportedId: string;
  reason: string;
  sessionId?: string;
  groupRoomId?: string;
  onAutoBan?: (reportedId: string) => void;
}): Promise<{ autoBanned: boolean }> {
  const safeReason = REPORT_REASONS.includes(reason) ? reason : 'other';

  await prisma.report
    .create({
      data: {
        reporterId,
        reportedId,
        sessionId: sessionId || null,
        groupRoomId: groupRoomId || null,
        reason: safeReason,
      },
    })
    .catch((err: any) => {
      if (err?.code === 'P2002') return null;
      throw err;
    });

  await prisma.block.upsert({
    where: {
      blockerId_blockedId: { blockerId: reporterId, blockedId: reportedId },
    },
    create: { blockerId: reporterId, blockedId: reportedId },
    update: {},
  });

  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await prisma.$queryRaw<Array<{ reporters: number }>>`
    SELECT COUNT(DISTINCT r.reporter_id)::int AS reporters
      FROM reports r
      JOIN users ru ON ru.id = r.reporter_id
     WHERE r.reported_id = ${reportedId}::uuid
       AND r.reporter_id IS NOT NULL
       AND r.created_at >= ${dayAgo}
       AND ru.is_banned = false
       AND ru.created_at <= now() - (${CREDIBLE_REPORTER_MIN_AGE_HOURS}::int * interval '1 hour')
       AND (
         (
           SELECT COUNT(*) FROM sessions s
            WHERE (s.user_a_id = ru.id OR s.user_b_id = ru.id)
              AND s.status = 'ended'
         )
         +
         (
           SELECT COUNT(*) FROM group_room_participants gp
            WHERE gp.user_id = ru.id
              AND gp.status IN ('left', 'kicked')
              AND gp.billing_started_at IS NOT NULL
         )
       ) >= ${CREDIBLE_REPORTER_MIN_SESSIONS}
  `;
  const distinctReporters = rows[0]?.reporters ?? 0;

  if (distinctReporters >= AUTO_BAN_DISTINCT_REPORTERS) {
    await prisma.user.update({
      where: { id: reportedId },
      data: { isBanned: true, isOnline: false },
    });
    invalidateBanCache(reportedId);
    onAutoBan?.(reportedId);
    console.warn(
      `[Auto-Ban] User ${reportedId} suspended after ${distinctReporters} credible reporters in 24h — pending review`
    );
    return { autoBanned: true };
  }

  return { autoBanned: false };
}
