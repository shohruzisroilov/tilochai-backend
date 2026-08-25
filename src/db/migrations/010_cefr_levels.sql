-- Expand the user level range from a 3-step scale to the full CEFR scale.
-- 1 = A1 (Beginner), 2 = A2 (Elementary), 3 = B1 (Intermediate),
-- 4 = B2 (Upper-Intermediate), 5 = C1 (Advanced), 6 = C2 (Proficient).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_level_check;
ALTER TABLE users ADD CONSTRAINT users_level_check CHECK (level BETWEEN 1 AND 6);
