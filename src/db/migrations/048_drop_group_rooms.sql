-- Clean up Group Speaking Room tables/columns before `prisma db push` after reverting.
DROP INDEX IF EXISTS reports_reporter_reported_group_room_key;
ALTER TABLE reports DROP COLUMN IF EXISTS group_room_id;
DROP TABLE IF EXISTS group_room_messages;
DROP TABLE IF EXISTS group_room_participants;
DROP TABLE IF EXISTS group_rooms;
