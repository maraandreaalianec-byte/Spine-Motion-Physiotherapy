SET search_path TO spine_motion;

-- Use one normalization rule for registration, search deduplication, and historical options.
CREATE OR REPLACE FUNCTION spine_motion.exercise_option_key(value TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE STRICT
SET search_path TO pg_catalog
AS 'SELECT lower(btrim(regexp_replace(value, ''[[:space:]]+'', '' '', ''g'')))';

-- Additive columns for exercise library reference details
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS purpose TEXT;
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS suggested_sets VARCHAR(50);
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS suggested_repetitions VARCHAR(100);
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS suggested_duration VARCHAR(255);
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS suggested_frequency VARCHAR(255);
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS video_url TEXT;
ALTER TABLE exercises ADD COLUMN IF NOT EXISTS name_key TEXT;

-- Additive columns for home exercise programs
ALTER TABLE programs ADD COLUMN IF NOT EXISTS custom_exercise_name VARCHAR(255);
ALTER TABLE programs ADD COLUMN IF NOT EXISTS video_url TEXT;

-- Keep old inline-only assignments readable while requiring a library ID on new assignments.
ALTER TABLE programs ADD COLUMN IF NOT EXISTS repetitions_text VARCHAR(100);
ALTER TABLE programs ALTER COLUMN repetitions DROP NOT NULL;

CREATE TABLE IF NOT EXISTS exercise_program_names (
  name_key TEXT PRIMARY KEY,
  name VARCHAR(255) NOT NULL
);

INSERT INTO exercise_program_names (name_key, name)
SELECT exercise_option_key(name), name FROM (VALUES
  ('Scoliosis Home Exercise Program'),
  ('Lower Back Rehabilitation Program'),
  ('Postural Correction Program'),
  ('Neck Mobility Program'),
  ('Shoulder Rehabilitation Program'),
  ('Core Strengthening Program'),
  ('Balance and Stability Program'),
  ('Knee Rehabilitation Program'),
  ('Full Body Mobility Program'),
  ('Post-Treatment Home Exercise Program')
) AS predefined(name)
ON CONFLICT (name_key) DO NOTHING;

INSERT INTO exercise_program_names (name_key, name)
SELECT DISTINCT ON (exercise_option_key(name)) exercise_option_key(name), name
FROM programs
WHERE exercise_option_key(name) <> ''
ORDER BY exercise_option_key(name), id
ON CONFLICT (name_key) DO NOTHING;

ALTER TABLE programs ALTER COLUMN exercise_id DROP NOT NULL;

-- Standardize the 10 physiotherapy exercises in the shared Exercise Library
-- Exercise 1: Neck Side Stretch
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Neck Side Stretch', 'Neck',
       'Slowly tilt the head toward one shoulder while keeping the opposite shoulder relaxed.',
       'Slowly tilt the head toward one shoulder while keeping the opposite shoulder relaxed.',
       'Improve neck flexibility and reduce stiffness.',
       '2', '10 seconds per side'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Neck Side Stretch'));

-- Exercise 2: Shoulder Pendulum
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Shoulder Pendulum', 'Shoulder',
       'Lean forward and let one arm hang freely. Gently swing the arm forward, backward, and in circles.',
       'Lean forward and let one arm hang freely. Gently swing the arm forward, backward, and in circles.',
       'Improve shoulder mobility and reduce stiffness.',
       '2', '10'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Shoulder Pendulum'));

-- Exercise 3: Wall Slides
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Wall Slides', 'Shoulder',
       'Stand facing a wall and slowly slide both hands upward, then return to the starting position.',
       'Stand facing a wall and slowly slide both hands upward, then return to the starting position.',
       'Improve shoulder movement and flexibility.',
       '2', '10'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Wall Slides'));

-- Exercise 4: Cat-Cow Stretch
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Cat-Cow Stretch', 'Back',
       'Get on your hands and knees. Slowly arch your back upward, then gently lower your stomach while lifting your head.',
       'Get on your hands and knees. Slowly arch your back upward, then gently lower your stomach while lifting your head.',
       'Improve spinal flexibility and mobility.',
       '2', '10'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Cat-Cow Stretch'));

-- Exercise 5: Pelvic Tilts
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Pelvic Tilts', 'Back',
       'Lie on your back with knees bent. Tighten your abdominal muscles and gently flatten your lower back against the floor.',
       'Lie on your back with knees bent. Tighten your abdominal muscles and gently flatten your lower back against the floor.',
       'Strengthen core muscles and improve pelvic control.',
       '2', '10'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Pelvic Tilts'));

-- Exercise 6: Glute Bridges
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Glute Bridges', 'Back and Hips',
       'Lie on your back with knees bent. Lift your hips slowly, hold briefly, and lower them gently.',
       'Lie on your back with knees bent. Lift your hips slowly, hold briefly, and lower them gently.',
       'Strengthen the gluteal muscles and support hip stability.',
       '2', '10'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Glute Bridges'));

-- Exercise 7: Seated Knee Extensions
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Seated Knee Extensions', 'Knee',
       'Sit on a chair and slowly straighten one knee. Hold briefly, then lower your leg.',
       'Sit on a chair and slowly straighten one knee. Hold briefly, then lower your leg.',
       'Strengthen the quadriceps muscles.',
       '2', '10 per leg'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Seated Knee Extensions'));

-- Exercise 8: Standing Heel Raises
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Standing Heel Raises', 'Legs and Ankles',
       'Stand upright while holding a stable support. Slowly raise your heels, stand on your toes, and lower them.',
       'Stand upright while holding a stable support. Slowly raise your heels, stand on your toes, and lower them.',
       'Strengthen calf muscles and improve ankle stability.',
       '2', '10'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Standing Heel Raises'));

-- Exercise 9: Sit-to-Stand Exercise
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Sit-to-Stand Exercise', 'Legs and Knees',
       'Sit on a sturdy chair. Slowly stand up, then carefully sit back down.',
       'Sit on a sturdy chair. Slowly stand up, then carefully sit back down.',
       'Improve leg strength and functional mobility.',
       '2', '8'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Sit-to-Stand Exercise'));

-- Exercise 10: Ankle Pumps
INSERT INTO exercises ("name", "category", "instructions", "description", "purpose", "suggested_sets", "suggested_repetitions")
SELECT 'Ankle Pumps', 'Ankle',
       'Sit or lie down with your legs extended. Point your toes downward, then pull them toward your body.',
       'Sit or lie down with your legs extended. Point your toes downward, then pull them toward your body.',
       'Maintain ankle flexibility and improve ankle movement.',
       '2', '15'
WHERE NOT EXISTS (SELECT 1 FROM exercises WHERE exercise_option_key(name) = exercise_option_key('Ankle Pumps'));

-- Give one row per normalized name a key, preserving legacy duplicates and their IDs.
CREATE UNIQUE INDEX IF NOT EXISTS exercise_library_name_key_unique ON exercises (name_key);

WITH canonical AS (
  SELECT DISTINCT ON (exercise_option_key(name)) id, exercise_option_key(name) AS key
  FROM exercises
  WHERE exercise_option_key(name) <> ''
  ORDER BY exercise_option_key(name), id
)
UPDATE exercises e
SET name_key = c.key
FROM canonical c
WHERE e.id = c.id AND e.name_key IS NULL
  AND NOT EXISTS (SELECT 1 FROM exercises existing WHERE existing.name_key = c.key);
