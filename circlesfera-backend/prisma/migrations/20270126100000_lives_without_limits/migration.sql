-- Lives and their recordings have no limit of how many run at once: the two
-- settings that held it go. They are settings of the app, not user data.
DELETE FROM "system_settings"
WHERE "key" IN ('max_concurrent_lives', 'max_concurrent_recordings');
